/* server/tally.js — weekly owner tally (data layer, job, endpoints)
 *
 * One row per (week_start, rentable_uid) in owner_tally_weekly. Weeks run
 * Monday–Sunday in America/Los_Angeles. See DEFINITIONS below for exactly what
 * every column means; the same text is returned by the API.
 *
 * Sources
 *   ShowMojo  detailed_prospect_data   inquiries   (created_at, unique people)
 *             listing_and_showing_metrics SHOWING_CREATE events   showings scheduled
 *             prospect_showing_data    showings held (windowed by showtime)
 *             detailed_listing_data    DOM + market status (frozen at run time)
 *             /listings                listing_uid -> external_id (= rentable_uid)
 *   AppFolio  rental_applications (daily_snapshots)  applications
 *             unit_vacancy (daily_snapshots)         available date
 *             unit_directory / property_directory    unit, property, owner
 *
 * Unknown values are NULL (never 0) and the row is flagged partial with reasons.
 */

const crypto = require('node:crypto');
const sm = require('./showmojo');
const { buildPropertyIndex, matchShowMojoRow, isOffboardedProperty, buildExclusionsList } = require('./showmojoMatch');
const { loadPropertyDirectories } = require('./propertyIndex');

/* ── Policy constants (each one is justified in the feasibility/build report) ── */
const APPS_RELIABLE_FROM = '2026-06-29';   // AppFolio-only applications era (business left Aptly Jul 2026; weekly volume jumps here)
const APPS_LOOKBACK_DAYS = 28;             // rental_applications returns ~30 days of `received`; 28 leaves a margin
const AVAIL_TOLERANCE_DAYS = 3;            // unit_vacancy snapshot may be this far from the week's end
const APPROVED_RE = /^(approved|converting|converted)$/i;
const OPEN_RE = /^(new|info needed|in review|in screening|decision pending)$/i;
const DENIED_RE = /^denied$/i;
const CANCELED_RE = /^cancell?ed$/i;

const DEFINITIONS = {
  week: 'Monday–Sunday, America/Los_Angeles dates.',
  inquiries: 'Unique people who created a ShowMojo prospect record on a listing of the property during the week (dedupe: lowercased email, else phone digits, else name). Per property; owner total is the SUM across the owner\'s properties.',
  showings_scheduled: 'ShowMojo SHOWING_CREATE events (showing booked) timestamped inside the week, regardless of when the showing is/was.',
  showings_held: 'Showings whose showtime fell in the week, status STATUS_CONFIRMED, not flagged no_show, and showtime already past. ShowMojo has no explicit "completed" status; this is "confirmed and not marked no-show". Different cohort than scheduled.',
  showings_no_show: 'Showings with showtime in the week, STATUS_CONFIRMED and no_show = true (not part of held).',
  showings_cancelled: 'Showings with showtime in the week and STATUS_CANCELLED (not part of held).',
  applications: 'AppFolio rental_applications. One APPLICATION = one rental_application_group_id (co-applicants count once); applicants with no group id count as one application each. Cohort = applications whose earliest applicant `received` falls in the week; outcomes are their CURRENT status as of apps_as_of, so recent weeks change until applications are decided.',
  apps_outcome_rule: 'Per applicant, `status` is the source of truth (canceled_at is ignored unless status is Canceled). Per application: approved (any applicant Approved/Converting/Converted) > pending (any applicant still open) > declined (any Denied) > cancelled.',
  available_date: 'AppFolio unit_vacancy.available_on from the snapshot nearest the end of the week (within 3 days). NULL when the unit was not on the vacancy list or no snapshot was near.',
  dom: 'ShowMojo days_on_market frozen when the weekly job ran (not reconstructable for backfilled weeks → NULL). NOT AppFolio days_vacant.',
  nulls: 'NULL means unknown, never zero. Rows with unknown values are partial; partial_reasons says why.',
};

/* ── Date helpers (YYYY-MM-DD strings, no timezone surprises) ─────────── */
const addDays = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = (s) => new Date(`${s}T00:00:00Z`).getUTCDay();            // 0 = Sunday
const mondayOf = (s) => addDays(s, -((dow(s) + 6) % 7));
const weekEnd = (w) => addDays(w, 6);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const laFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });
const laDate = (ms) => laFmt.format(new Date(ms));
const lastFullWeek = (todayLA) => addDays(mondayOf(todayLA), -7);

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** "6 Nov 2026, 12:19AM  PST" | "26 Oct 2026" -> { date, wallMs } (wall clock read as UTC). */
function parseSm(s) {
  const m = String(s || '').match(/^\s*(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})(?:,\s*(\d{1,2}):(\d{2})\s*([AaPp][Mm]))?/);
  if (!m) return null;
  const mon = MONTHS.indexOf(m[2].toLowerCase());
  if (mon < 0) return null;
  let h = m[4] ? Number(m[4]) : 0;
  const ap = m[6] ? m[6].toLowerCase() : '';
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  const wallMs = Date.UTC(Number(m[3]), mon, Number(m[1]), h, m[5] ? Number(m[5]) : 0);
  return { date: new Date(wallMs).toISOString().slice(0, 10), wallMs };
}
const laOffsetMin = (t) => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(t));
  const g = (k) => Number(p.find((x) => x.type === k).value);
  return (Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')) - t) / 60000;
};
/** LA wall-clock (as UTC ms) -> real instant. Used for lsm/psd timestamps, whose labels are correct LA time. */
function laWallToInstant(wallMs) {
  let t = wallMs - laOffsetMin(wallMs) * 60000;
  t = wallMs - laOffsetMin(t) * 60000;
  return t;
}
/** detailed_prospect_data.created_at is labelled "PST" year-round and is fixed UTC-8 (verified: the window for
 *  start_date 2026-10-26 begins at "25 Oct 11:00PM PST" = 26 Oct 00:00 PDT). */
const prospectCreatedInstant = (wallMs) => wallMs + 8 * 3600 * 1000;

/* ── Identity (unique people) ─────────────────────────────────────────── */
function personKey(row) {
  const email = String(row.email || '').trim().toLowerCase();
  if (email) return `e:${email}`;
  const phone = String(row.phone || '').replace(/\D/g, '');
  if (phone.length >= 7) return `p:${phone}`;
  const name = String(row.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (name) return `n:${name}`;
  return null;
}
const hashKey = (k) => crypto.createHmac('sha256', process.env.SESSION_SECRET || 'tally').update(k).digest('hex').slice(0, 16);

/* ── ShowMojo aggregation (pure) ──────────────────────────────────────── */
/**
 * Returns Map(listing_uid -> counts) plus stats. Inputs are the raw report rows
 * for exactly this week's Monday..Sunday window.
 */
function aggregateShowMojo(weekStart, { dpd, lsm, psd }, nowMs) {
  const end = weekEnd(weekStart);
  const inWeek = (d) => d && d >= weekStart && d <= end;
  const byListing = new Map();
  const get = (uid, label) => {
    if (!byListing.has(uid)) byListing.set(uid, { inquiryKeys: new Set(), scheduled: 0, held: 0, noShow: 0, cancelled: 0, label: label || null });
    const r = byListing.get(uid);
    if (!r.label && label) r.label = label;
    return r;
  };
  const stats = { prospectRows: 0, prospectOutOfWeek: 0, noIdentity: 0, showingCreateEvents: 0, psdRows: 0, psdOutOfWeek: 0, unknownStatuses: {}, futureConfirmed: 0 };
  const seenShowing = new Set();

  for (const r of dpd) {
    if (!r.listing_uid) continue;
    const c = parseSm(r.created_at);
    if (!c || !inWeek(laDate(prospectCreatedInstant(c.wallMs)))) { stats.prospectOutOfWeek++; continue; }
    if (r.showing_uid) { if (seenShowing.has(r.showing_uid)) continue; seenShowing.add(r.showing_uid); }
    stats.prospectRows++;
    const k = personKey(r);
    const rec = get(r.listing_uid, [r.address, r.unit].filter(Boolean).join(' ').trim());
    if (k) rec.inquiryKeys.add(hashKey(k));
    else { stats.noIdentity++; rec.inquiryKeys.add(hashKey(`row:${r.showing_uid || Math.random()}`)); }
  }
  for (const r of lsm) {
    if (r.entry_type !== 'SHOWING_CREATE' || !r.listing_uid) continue;
    const t = parseSm(r.timestamp);
    if (!t || !inWeek(t.date)) continue;
    stats.showingCreateEvents++;
    get(r.listing_uid, r.listing_address_and_unit).scheduled++;
  }
  const seenPsd = new Set();
  for (const r of psd) {
    if (!r.listing_uid) continue;
    const t = parseSm(r.showtime);
    if (!t || !inWeek(t.date)) { stats.psdOutOfWeek++; continue; }
    const dedupe = [r.listing_uid, r.showtime, r.email, r.phone, r.name].map((x) => String(x || '').trim().toLowerCase()).join('|');   // only exact duplicate rows collapse
    if (seenPsd.has(dedupe)) continue;
    seenPsd.add(dedupe);
    stats.psdRows++;
    const rec = get(r.listing_uid, r.showing_address_and_unit);
    const status = String(r.status || '');
    if (status === 'STATUS_CANCELLED') rec.cancelled++;
    else if (status === 'STATUS_CONFIRMED') {
      if (r.no_show === true) rec.noShow++;
      else if (laWallToInstant(t.wallMs) < nowMs) rec.held++;
      else stats.futureConfirmed++;           // confirmed but not yet happened: neither held nor no-show
    } else stats.unknownStatuses[status] = (stats.unknownStatuses[status] || 0) + 1;
  }
  return { byListing, stats };
}

/* ── Applications (pure) ──────────────────────────────────────────────── */
/** applicants: Map(rental_application_id -> {id,g,st,rec,ca,unit,prop}) holding each applicant's LATEST state. */
function buildApplications(applicants) {
  const groups = new Map();
  for (const a of applicants.values()) {
    const key = a.g != null && a.g !== '' ? `g:${a.g}` : `a:${a.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(a);
  }
  const apps = [];
  const stats = { applicants: applicants.size, applications: 0, mixedStatusApplications: 0, unknownStatuses: {}, multiUnitApplications: 0 };
  for (const [key, list] of groups) {
    list.sort((x, y) => new Date(x.rec) - new Date(y.rec));
    const first = list[0];
    const recMs = Date.parse(first.rec);
    if (Number.isNaN(recMs)) continue;
    const sts = list.map((a) => String(a.st || '').trim());
    for (const s of sts) if (!APPROVED_RE.test(s) && !OPEN_RE.test(s) && !DENIED_RE.test(s) && !CANCELED_RE.test(s)) stats.unknownStatuses[s] = (stats.unknownStatuses[s] || 0) + 1;
    let outcome;
    if (sts.some((s) => APPROVED_RE.test(s))) outcome = 'approved';
    else if (sts.some((s) => !DENIED_RE.test(s) && !CANCELED_RE.test(s))) outcome = 'pending'; // open or unrecognised
    else if (sts.some((s) => DENIED_RE.test(s))) outcome = 'declined';
    else outcome = 'cancelled';
    if (new Set(sts.map((s) => s.toLowerCase())).size > 1) stats.mixedStatusApplications++;
    if (new Set(list.map((a) => a.unit)).size > 1) stats.multiUnitApplications++;
    // canceled_at set while status says something else (status wins).
    const conflict = list.some((a) => a.ca && !CANCELED_RE.test(String(a.st || '').trim()));
    apps.push({ key, recDate: laDate(recMs), unit: first.unit, prop: first.prop, outcome, conflict });
    stats.applications++;
  }
  return { apps, stats };
}

/** Is every day of the week covered by some snapshot taken at least a day after it, within the report's lookback? */
function appsWeekKnown(weekStart, snapshotDates) {
  if (weekStart < APPS_RELIABLE_FROM) return { known: false, reason: 'apps_before_reliable_start' };
  for (let i = 0; i < 7; i++) {
    const x = addDays(weekStart, i);
    const lo = addDays(x, 1), hi = addDays(x, APPS_LOOKBACK_DAYS);
    if (!snapshotDates.some((d) => d >= lo && d <= hi)) return { known: false, reason: 'apps_snapshot_gap' };
  }
  return { known: true };
}

function isHiddenPropertyId(propertyId, ctx) {
  if (propertyId == null || !ctx || !ctx.matchIndex) return false;
  return ctx.matchIndex.hiddenById.has(String(propertyId));
}

function offboardedListingMatch(uid, label, ctx) {
  if (!ctx || !ctx.matchIndex) return null;
  const l = (ctx.listings && ctx.listings.get(uid)) || {};
  const match = matchShowMojoRow({
    listing_uid: uid, uid, external_id: l.external_id || null,
    address: l.address || label || null, unit: l.unit || null,
  }, ctx.matchIndex);
  return match.status === 'offboarded' ? match : null;
}

function noteExclusion(ctx, uid, label, match) {
  if (!ctx) return;
  if (!ctx.exclusions) ctx.exclusions = [];
  const l = (uid && ctx.listings && ctx.listings.get(uid)) || {};
  const p = (match && match.property) || {};
  ctx.exclusions.push({
    listing_uid: uid || null,
    external_id: l.external_id || null,
    property_id: p.property_id || null,
    property: p.property_name || l.address || label || '—',
    address: p.address || l.address || label || '—',
    status: p.visibility || 'Hidden',
    offboarded: p.management_end_date || null,
    via: match && match.via,
  });
}

function storedRowOffboarded(r, ctx) {
  if (!ctx || !ctx.matchIndex) return false;
  if (isHiddenPropertyId(r.property_id, ctx)) return true;
  const ext = r.matched && r.rentable_uid && !String(r.rentable_uid).startsWith('UNMATCHED:') ? r.rentable_uid : null;
  const match = matchShowMojoRow({ listing_uid: r.listing_uid, external_id: ext, address: r.address }, ctx.matchIndex);
  return match.status === 'offboarded';
}

/* ── Row assembly (pure) ──────────────────────────────────────────────── */
/**
 * ctx: { listings: Map(uid->{external_id,address,unit}), unitByRentable: Map, unitById: Map, propById: Map,
 *        apps (buildApplications().apps), snapshotDates, appsAsOf }
 * wk:  { sm: aggregateShowMojo result, vacancy: {date, byUnit:Map}|null, dom: Map(uid->{dom,market_status})|null (freeze only),
 *        onMarketUids: [uid] (freeze only) }
 */
function assembleWeek(weekStart, ctx, wk, nowMs) {
  const rows = new Map();
  const ownerOf = (propId) => {
    const p = ctx.propById.get(propId);
    return p ? { owner_id: p.owner_id, owner_name: p.owner_name, property_name: p.property_name, visibility: p.visibility, management_end_date: p.management_end_date } : { owner_id: null, owner_name: null, property_name: null };
  };
  const ensureUnit = (rentableUid, init) => {
    if (!rows.has(rentableUid)) rows.set(rentableUid, { week_start: weekStart, rentable_uid: rentableUid, matched: true, listing_uid: null, unit_id: null, property_id: null, address: null,
      inquiries: 0, inquiry_hashes: [], showings_scheduled: 0, showings_held: 0, showings_no_show: 0, showings_cancelled: 0,
      apps_received: null, apps_approved: null, apps_cancelled: null, apps_declined: null, apps_pending: null, apps_status_conflicts: null, apps_as_of: null,
      available_date: null, available_as_of: null, dom: null, market_status: null, dom_frozen_at: null, reasons: new Set(), ...init });
    return rows.get(rentableUid);
  };
  const keyForListing = (uid, label) => {
    const l = ctx.listings.get(uid);
    const unit = l && l.external_id ? ctx.unitByRentable.get(l.external_id) : null;
    if (unit) return { key: l.external_id, init: { matched: true, listing_uid: uid, unit_id: unit.unit_id, property_id: unit.property_id, address: unit.address || label } };
    return { key: `UNMATCHED:SM:${uid}`, init: { matched: false, listing_uid: uid, address: (l && [l.address, l.unit].filter(Boolean).join(' ').trim()) || label || null } };
  };

  for (const [uid, c] of wk.sm.byListing) {
    const skipped = offboardedListingMatch(uid, c.label, ctx);
    if (skipped) { noteExclusion(ctx, uid, c.label, skipped); continue; }
    const { key, init } = keyForListing(uid, c.label);
    const r = ensureUnit(key, init);
    r.inquiry_hashes = [...c.inquiryKeys];
    r.inquiries = c.inquiryKeys.size;
    r.showings_scheduled = c.scheduled; r.showings_held = c.held; r.showings_no_show = c.noShow; r.showings_cancelled = c.cancelled;
  }
  if (wk.onMarketUids) for (const uid of wk.onMarketUids) {
    const skipped = offboardedListingMatch(uid, null, ctx);
    if (skipped) { noteExclusion(ctx, uid, null, skipped); continue; }
    const { key, init } = keyForListing(uid, null); ensureUnit(key, init);
  }

  // Applications (cohort = received in this week)
  const known = appsWeekKnown(weekStart, ctx.snapshotDates);
  if (known.known) {
    const mine = ctx.apps.filter((a) => a.recDate >= weekStart && a.recDate <= weekEnd(weekStart));
    const perUnit = new Map();
    for (const a of mine) {
      if (isHiddenPropertyId(a.prop, ctx)) continue;
      const u = ctx.unitById.get(a.unit);
      if (u && isHiddenPropertyId(u.property_id, ctx)) continue;
      const key = u ? u.rentable_uid : `UNMATCHED:AF:${a.unit}`;
      if (!perUnit.has(key)) perUnit.set(key, { unit: a.unit, prop: a.prop, n: { received: 0, approved: 0, cancelled: 0, declined: 0, pending: 0, conflicts: 0 } });
      const e = perUnit.get(key);
      e.n.received++; e.n[a.outcome]++; if (a.conflict) e.n.conflicts++;
    }
    for (const [key, e] of perUnit) {
      const u = ctx.unitById.get(e.unit);
      const r = ensureUnit(key, u ? { unit_id: u.unit_id, property_id: u.property_id, address: u.address } : { matched: false, unit_id: e.unit, property_id: e.prop, address: null });
      r.apps_received = e.n.received; r.apps_approved = e.n.approved; r.apps_cancelled = e.n.cancelled; r.apps_declined = e.n.declined; r.apps_pending = e.n.pending; r.apps_status_conflicts = e.n.conflicts;
    }
  }

  for (const r of rows.values()) {
    const unit = r.unit_id != null ? ctx.unitById.get(r.unit_id) : null;
    const prop = ownerOf(r.property_id != null ? r.property_id : unit && unit.property_id);
    r.owner_id = prop.owner_id; r.owner_name = prop.owner_name; r.property_name = prop.property_name;
    if (isHiddenPropertyId(r.property_id, ctx) || (prop && isOffboardedProperty(prop, ctx.today))) {
      rows.delete(r.rentable_uid);
      noteExclusion(ctx, r.listing_uid, r.address, { property: { property_id: r.property_id, property_name: r.property_name, address: r.address, visibility: prop.visibility, management_end_date: prop.management_end_date } });
      continue;
    }
    if (r.matched && !prop.owner_id) { r.matched = false; r.reasons.add('owner_not_found'); }
    // applications
    if (known.known) { if (r.apps_received == null) { r.apps_received = 0; r.apps_approved = 0; r.apps_cancelled = 0; r.apps_declined = 0; r.apps_pending = 0; r.apps_status_conflicts = 0; } r.apps_as_of = ctx.appsAsOf; }
    else r.reasons.add(known.reason);
    // available date
    if (wk.vacancy) { const v = r.unit_id != null ? wk.vacancy.byUnit.get(r.unit_id) : null; r.available_date = v || null; r.available_as_of = wk.vacancy.date; }
    else r.reasons.add('available_snapshot_missing');
    // DOM (only meaningful for rows that have a ShowMojo listing)
    if (r.listing_uid) {
      if (wk.dom) {
        const d = wk.dom.get(r.listing_uid);
        if (d) { r.dom = d.dom; r.market_status = d.market_status; r.dom_frozen_at = new Date(nowMs).toISOString(); }
        else r.reasons.add('dom_listing_not_found');
      } else r.reasons.add('dom_not_recorded');
    }
  }
  return [...rows.values()];
}

/* ── I/O: ShowMojo + AppFolio snapshot readers ────────────────────────── */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function retrying(fn, label) {
  let last;
  for (let i = 0; i < 5; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      if (e.status && e.status < 500 && e.status !== 429) break;
      await sleep((e.status === 429 ? 20000 : 1500) * (i + 1));   // ShowMojo rate limit: back off hard
    }
  }
  throw Object.assign(new Error(`${label}: ${last.message}`), { status: last.status });
}

async function fetchAllListings() {
  const out = [];
  for (let page = 1; page <= 60; page++) {
    const rows = await retrying(() => sm.showmojoListings({ page, per_page: 100 }, { noCache: true }), `showmojo listings p${page}`);
    for (const r of rows) out.push({ uid: r.uid, external_id: r.external_id || null, address: r.address, unit: r.unit });
    if (rows.length < 100) break;
  }
  return out;
}

async function loadSharedContext(pool, { listings } = {}) {
  const q = async (sql, params) => (await pool.query(sql, params)).rows;
  const latest = async (report) => (await q('SELECT max(snapshot_date)::text d FROM daily_snapshots WHERE report = $1', [report]))[0].d;

  const ls = listings || (await fetchAllListings());
  let matchIndex = null;
  try { matchIndex = buildPropertyIndex({ ...(await loadPropertyDirectories(pool)), today: laDate(Date.now()) }); }
  catch (e) { console.warn('[tally] hidden property index unavailable:', e.message); }
  const listingsMap = new Map(ls.map((l) => [l.uid, l]));

  // Units and owners come from the UNION of all daily snapshots, newest snapshot winning, so units that were
  // later offboarded from AppFolio still resolve to the owner they had (verified: 6 such listings in the backfill).
  const udDate = await latest('unit_directory');
  const unitRows = await q(`SELECT DISTINCT ON (e->>'unit_id') e->>'rentable_uid' AS rentable_uid, (e->>'unit_id')::int AS unit_id, (e->>'property_id')::int AS property_id,
      e->>'unit_address' AS address, s.snapshot_date::text AS seen
      FROM daily_snapshots s, jsonb_array_elements(s.data->'results') e WHERE s.report = 'unit_directory'
      ORDER BY e->>'unit_id', s.snapshot_date DESC`);
  const unitByRentable = new Map(), unitById = new Map();
  for (const u of unitRows) { if (u.rentable_uid) unitByRentable.set(u.rentable_uid, u); unitById.set(u.unit_id, u); }

  const pdDate = await latest('property_directory');
  const propRows = await q(`SELECT DISTINCT ON (e->>'property_id') (e->>'property_id')::int AS property_id, e->>'owners' AS owner_name, e->>'owner_i_ds' AS owner_ids, e->>'property_name' AS property_name,
        e->>'visibility' AS visibility, e->>'management_end_date' AS management_end_date, e->>'property_address' AS property_address
      FROM daily_snapshots s, jsonb_array_elements(s.data->'results') e WHERE s.report = 'property_directory'
      ORDER BY e->>'property_id', s.snapshot_date DESC`);
  const propById = new Map();
  for (const p of propRows) {
    const ids = String(p.owner_ids || '').split(',').map((x) => x.trim()).filter(Boolean).sort().join(',');
    propById.set(p.property_id, { owner_id: ids || null, owner_name: p.owner_name || null, property_name: p.property_name,
      visibility: p.visibility || null, management_end_date: p.management_end_date || null, property_address: p.property_address || null });
  }
  if (matchIndex) {
    for (const p of matchIndex.hidden) {
      if (!propById.has(p.property_id)) propById.set(p.property_id, { owner_id: null, owner_name: p.owners || null, property_name: p.property_name,
        visibility: p.visibility || 'Hidden', management_end_date: p.management_end_date || null, property_address: p.address || null });
    }
    for (const [id, p] of propById) {
      if (!isOffboardedProperty(p)) continue;
      const rec = matchIndex.hiddenById.get(String(id)) || {
        property_id: id, property_name: p.property_name, address: p.property_address || null,
        owners: p.owner_name || null, visibility: p.visibility || 'Hidden',
        management_end_date: p.management_end_date ? String(p.management_end_date).slice(0, 10) : null, status: 'offboarded',
      };
      matchIndex.hiddenById.set(String(id), rec);
      matchIndex.activeById.delete(String(id));
    }
    for (const u of unitById.values()) {
      if (!matchIndex.hiddenById.has(String(u.property_id))) continue;
      const rec = matchIndex.hiddenById.get(String(u.property_id));
      if (u.rentable_uid) {
        matchIndex.uidHidden.set(String(u.rentable_uid), rec);
        matchIndex.uidActive.delete(String(u.rentable_uid));
      }
    }
  }

  // Applicants: latest state per rental_application_id across ALL snapshots, read one snapshot at a time.
  const snapDates = (await q(`SELECT snapshot_date::text d FROM daily_snapshots WHERE report = 'rental_applications' ORDER BY snapshot_date`)).map((r) => r.d);
  const applicants = new Map();
  for (const d of snapDates) {
    const rows = await q(`SELECT e->>'rental_application_id' AS id, e->>'rental_application_group_id' AS g, e->>'status' AS st, e->>'received' AS rec,
        e->>'canceled_at' AS ca, (e->>'unit_id')::int AS unit, (e->>'property_id')::int AS prop
        FROM daily_snapshots s, jsonb_array_elements(s.data->'results') e WHERE s.report = 'rental_applications' AND s.snapshot_date = $1::date`, [d]);
    for (const r of rows) applicants.set(r.id, r);
  }
  const built = buildApplications(applicants);
  return { listings: listingsMap, unitByRentable, unitById, propById, apps: built.apps, appStats: built.stats, snapshotDates: snapDates,
    appsAsOf: snapDates[snapDates.length - 1] || null, sources: { unit_directory: udDate, property_directory: pdDate },
    matchIndex, today: laDate(Date.now()), exclusions: [] };
}

async function loadVacancy(pool, weekStart) {
  const end = weekEnd(weekStart);
  const lo = addDays(end, 1 - AVAIL_TOLERANCE_DAYS), hi = addDays(end, 1);
  const r = await pool.query(`SELECT max(snapshot_date)::text d FROM daily_snapshots WHERE report = 'unit_vacancy' AND snapshot_date BETWEEN $1::date AND $2::date`, [lo, hi]);
  const d = r.rows[0].d;
  if (!d) return null;
  const rows = await pool.query(`SELECT (e->>'unit_id')::int AS unit_id, e->>'available_on' AS available_on
      FROM daily_snapshots s, jsonb_array_elements(s.data->'results') e WHERE s.report = 'unit_vacancy' AND s.snapshot_date = $1::date`, [d]);
  const byUnit = new Map();
  for (const x of rows.rows) if (x.available_on) byUnit.set(x.unit_id, x.available_on.slice(0, 10));
  return { date: d, byUnit };
}

async function loadDom() {
  const rows = await retrying(() => sm.showmojoReport('detailed_listing_data', {}, { noCache: true }), 'showmojo detailed_listing_data');
  const dom = new Map(), onMarket = [];
  for (const r of rows) {
    const n = Number(r.days_on_market);
    dom.set(r.listing_uid, { dom: Number.isFinite(n) ? n : null, market_status: r.market_status || null });
    if (/^on market$/i.test(String(r.market_status || ''))) onMarket.push(r.listing_uid);
  }
  return { dom, onMarket, rows };
}

async function loadDomFiltered(ctx) {
  const loaded = await loadDom();
  if (!ctx || !ctx.matchIndex) return loaded;
  const onMarket = loaded.onMarket.filter((uid) => !offboardedListingMatch(uid, null, ctx));
  return { dom: loaded.dom, onMarket };
}

async function fetchShowMojoWeek(weekStart) {
  const params = { start_date: weekStart, end_date: weekEnd(weekStart) };
  const call = (name) => retrying(() => sm.showmojoReport(name, params, { noCache: true }), `showmojo ${name} ${weekStart}`);
  const dpd = await call('detailed_prospect_data'); await sleep(400);
  const lsm = await call('listing_and_showing_metrics'); await sleep(400);
  const psd = await call('prospect_showing_data');
  return { dpd, lsm, psd };
}

/* ── Storage ──────────────────────────────────────────────────────────── */
async function ensureTallyTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS owner_tally_weekly (
      week_start            DATE NOT NULL,
      rentable_uid          TEXT NOT NULL,
      matched               BOOLEAN NOT NULL,
      listing_uid           TEXT,
      unit_id               INT,
      property_id           INT,
      property_name         TEXT,
      address               TEXT,
      owner_id              TEXT,
      owner_name            TEXT,
      inquiries             INT,
      inquiry_hashes        TEXT[] NOT NULL DEFAULT '{}',
      showings_scheduled    INT,
      showings_held         INT,
      showings_no_show      INT,
      showings_cancelled    INT,
      apps_received         INT,
      apps_approved         INT,
      apps_cancelled        INT,
      apps_declined         INT,
      apps_pending          INT,
      apps_status_conflicts INT,
      apps_as_of            DATE,
      available_date        DATE,
      available_as_of       DATE,
      dom                   INT,
      market_status         TEXT,
      dom_frozen_at         TIMESTAMPTZ,
      partial               BOOLEAN NOT NULL DEFAULT FALSE,
      partial_reasons       TEXT[] NOT NULL DEFAULT '{}',
      updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (week_start, rentable_uid)
    )`);
  await pool.query('CREATE INDEX IF NOT EXISTS owner_tally_weekly_owner_idx ON owner_tally_weekly (owner_id, week_start)');
}

const COLS = ['week_start', 'rentable_uid', 'matched', 'listing_uid', 'unit_id', 'property_id', 'property_name', 'address', 'owner_id', 'owner_name',
  'inquiries', 'inquiry_hashes', 'showings_scheduled', 'showings_held', 'showings_no_show', 'showings_cancelled',
  'apps_received', 'apps_approved', 'apps_cancelled', 'apps_declined', 'apps_pending', 'apps_status_conflicts', 'apps_as_of',
  'available_date', 'available_as_of', 'dom', 'market_status', 'dom_frozen_at', 'partial', 'partial_reasons'];

/** Idempotent: one transaction, delete-then-upsert, DOM once frozen is never overwritten. */
async function saveWeek(pool, weekStart, rows) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = new Map((await client.query(
      'SELECT rentable_uid, dom, market_status, dom_frozen_at FROM owner_tally_weekly WHERE week_start = $1 AND dom_frozen_at IS NOT NULL', [weekStart])).rows.map((r) => [r.rentable_uid, r]));
    for (const r of rows) {
      const ex = existing.get(r.rentable_uid);
      if (ex) { r.dom = ex.dom; r.market_status = ex.market_status; r.dom_frozen_at = ex.dom_frozen_at; r.reasons.delete('dom_not_recorded'); r.reasons.delete('dom_listing_not_found'); }
    }
    const keep = rows.map((r) => r.rentable_uid);
    // Rows that no longer qualify are removed unless they hold a frozen DOM (that observation can't be recreated).
    await client.query('DELETE FROM owner_tally_weekly WHERE week_start = $1 AND dom_frozen_at IS NULL AND NOT (rentable_uid = ANY($2::text[]))', [weekStart, keep]);
    const sql = `INSERT INTO owner_tally_weekly (${COLS.join(',')}, updated_at) VALUES (${COLS.map((_, i) => `$${i + 1}`).join(',')}, NOW())
      ON CONFLICT (week_start, rentable_uid) DO UPDATE SET ${COLS.slice(2).map((c) => `${c} = EXCLUDED.${c}`).join(', ')}, updated_at = NOW()`;
    for (const r of rows) {
      const reasons = [...r.reasons].sort();
      const v = { ...r, partial: reasons.length > 0, partial_reasons: reasons, inquiry_hashes: r.inquiry_hashes };
      await client.query(sql, COLS.map((c) => v[c] ?? null));
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/* ── Jobs ─────────────────────────────────────────────────────────────── */
const LOCK_KEY = 74510221;  // arbitrary app-wide advisory lock id for the tally job
async function withLock(pool, fn) {
  const client = await pool.connect();
  try {
    const got = (await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY])).rows[0].ok;
    if (!got) throw Object.assign(new Error('A tally run is already in progress.'), { status: 409 });
    try { return await fn(); } finally { await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]); }
  } finally { client.release(); }
}

/** Compute (and optionally persist) a single week. ctx from loadSharedContext. */
async function computeWeek(pool, weekStart, ctx, { freeze, domCtx, nowMs = Date.now() }) {
  const raw = await fetchShowMojoWeek(weekStart);
  const sm1 = aggregateShowMojo(weekStart, raw, nowMs);
  const vacancy = await loadVacancy(pool, weekStart);
  const rows = assembleWeek(weekStart, ctx, { sm: sm1, vacancy, dom: freeze ? domCtx.dom : null, onMarketUids: freeze ? domCtx.onMarket : null }, nowMs);
  return { rows, stats: sm1.stats, raw };
}

async function runWeeks(pool, weeks, { freezeWeek = null, dryRun = false, keepRows = false, log = console.log } = {}) {
  return withLock(pool, async () => {
    await ensureTallyTable(pool);
    const ctx = await loadSharedContext(pool);
    log(`[tally] context: ${ctx.listings.size} ShowMojo listings, ${ctx.unitByRentable.size} units, ${ctx.apps.length} applications (${ctx.appStats.applicants} applicants), apps as of ${ctx.appsAsOf}`);
    const domCtx = freezeWeek && weeks.includes(freezeWeek) ? await loadDomFiltered(ctx) : null;
    const results = [];
    for (const w of weeks) {
      const freeze = w === freezeWeek;
      if (results.length) await sleep(3000);
      const { rows, stats } = await computeWeek(pool, w, ctx, { freeze, domCtx });
      if (!dryRun) await saveWeek(pool, w, rows);
      const partial = rows.some((r) => r.reasons.size > 0);
      const reasons = [...new Set(rows.flatMap((r) => [...r.reasons]))].sort();
      results.push({ week: w, ...(keepRows ? { data: rows.map((r) => ({ ...r, reasons: [...r.reasons], inquiry_hashes: undefined })) } : {}), rows: rows.length, unmatched: rows.filter((r) => !r.matched).length, partial, reasons, frozen: freeze, stats });
      log(`[tally] ${w}: ${rows.length} rows (${rows.filter((r) => !r.matched).length} unmatched)${partial ? ' PARTIAL: ' + reasons.join(',') : ''}${dryRun ? ' [dry run]' : ''}`);
    }
    return { weeks: results, appStats: ctx.appStats, sources: ctx.sources };
  });
}

const weeksBetween = (from, to) => { const out = []; for (let w = mondayOf(from); w <= to; w = addDays(w, 7)) out.push(w); return out; };

/** Weekly cron target: the last full Mon–Sun week (freezes DOM/market status) plus a re-derive of the 5 weeks before it,
 *  because application outcomes keep changing. Past weeks never overwrite a frozen DOM (see saveWeek). */
const TRAILING_WEEKS = 5;
async function runLastFullWeek(pool, { todayLA, dryRun = false, log = console.log } = {}) {
  const target = lastFullWeek(todayLA);
  const weeks = [];
  for (let i = TRAILING_WEEKS; i >= 0; i--) weeks.push(addDays(target, -7 * i));
  return runWeeks(pool, weeks, { freezeWeek: target, dryRun, log });
}

/* ── Read side ────────────────────────────────────────────────────────── */
const SUM_FIELDS = ['inquiries', 'showings_scheduled', 'showings_held', 'showings_no_show', 'showings_cancelled', 'apps_received', 'apps_approved', 'apps_cancelled', 'apps_declined', 'apps_pending', 'apps_status_conflicts'];
const sumNullable = (rows, f) => { let s = 0; for (const r of rows) { if (r[f] == null) return null; s += Number(r[f]); } return s; };
const dstr = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : (v ? String(v).slice(0, 10) : null));

function presentRow(r) {
  return { rentable_uid: r.rentable_uid, listing_uid: r.listing_uid, unit_id: r.unit_id, address: r.address,
    inquiries: r.inquiries, showings_scheduled: r.showings_scheduled, showings_held: r.showings_held, showings_no_show: r.showings_no_show, showings_cancelled: r.showings_cancelled,
    apps_received: r.apps_received, apps_approved: r.apps_approved, apps_cancelled: r.apps_cancelled, apps_declined: r.apps_declined, apps_pending: r.apps_pending, apps_status_conflicts: r.apps_status_conflicts,
    apps_as_of: dstr(r.apps_as_of), available_date: dstr(r.available_date), available_as_of: dstr(r.available_as_of),
    dom: r.dom, market_status: r.market_status, dom_frozen_at: r.dom_frozen_at ? new Date(r.dom_frozen_at).toISOString() : null,
    partial: r.partial, partial_reasons: r.partial_reasons,
    ...(r.matched ? {} : { unmatched_reason: String(r.rentable_uid).startsWith('UNMATCHED:SM:') ? 'ShowMojo listing has no matching unit in the current AppFolio unit_directory (unit may be offboarded)'
      : String(r.rentable_uid).startsWith('UNMATCHED:AF:') ? 'AppFolio application unit is not in the current unit_directory (unit may be offboarded)'
      : 'Unit matched but its property has no owner in AppFolio' }) };
}

/** Group DB rows (one week) into owners -> properties -> units. Property-level inquiry dedupe uses the stored person hashes. */
function groupWeek(dbRows) {
  const matched = dbRows.filter((r) => r.matched);
  const unmatched = dbRows.filter((r) => !r.matched);
  const owners = new Map();
  for (const r of matched) {
    if (!owners.has(r.owner_id)) owners.set(r.owner_id, { owner_id: r.owner_id, owner_name: r.owner_name, props: new Map() });
    const o = owners.get(r.owner_id);
    const pk = r.property_id != null ? String(r.property_id) : r.rentable_uid;
    if (!o.props.has(pk)) o.props.set(pk, { property_id: r.property_id, property_name: r.property_name, rows: [] });
    o.props.get(pk).rows.push(r);
  }
  const out = [];
  for (const o of owners.values()) {
    const properties = [...o.props.values()].map((p) => {
      const prop = { property_id: p.property_id, property_name: p.property_name, address: p.rows[0].address, units: p.rows.map(presentRow) };
      for (const f of SUM_FIELDS) prop[f] = sumNullable(p.rows, f);
      prop.inquiries = new Set(p.rows.flatMap((r) => r.inquiry_hashes || [])).size;      // unique people across the property's units
      const avail = p.rows.map((r) => dstr(r.available_date)).filter(Boolean).sort();
      prop.available_date = avail[0] || null;
      const doms = p.rows.map((r) => r.dom).filter((d) => d != null);
      prop.dom = doms.length ? Math.max(...doms) : null;
      prop.market_status = p.rows.map((r) => r.market_status).find(Boolean) || null;
      prop.partial = p.rows.some((r) => r.partial);
      prop.partial_reasons = [...new Set(p.rows.flatMap((r) => r.partial_reasons || []))].sort();
      return prop;
    }).sort((a, b) => String(a.property_name || a.address || '').localeCompare(String(b.property_name || b.address || '')));
    const totals = { properties: properties.length };
    for (const f of SUM_FIELDS) totals[f] = sumNullable(properties, f);                  // owner total = SUM across properties
    const doms = properties.map((p) => p.dom).filter((d) => d != null);
    totals.dom_avg = doms.length ? Math.round((doms.reduce((a, b) => a + b, 0) / doms.length) * 10) / 10 : null;
    totals.dom_known_properties = doms.length;
    out.push({ owner_id: o.owner_id, owner_name: o.owner_name, totals, partial: properties.some((p) => p.partial), partial_reasons: [...new Set(properties.flatMap((p) => p.partial_reasons))].sort(), properties });
  }
  out.sort((a, b) => String(a.owner_name || '').localeCompare(String(b.owner_name || '')));
  return { owners: out, unmatched: unmatched.map((r) => ({ ...presentRow(r), property_name: r.property_name, owner_id: r.owner_id, owner_name: r.owner_name })) };
}

const csvCell = (v) => {
  if (v == null) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;                       // neutralise spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function toCsv(payload) {
  const head = ['week_start', 'owner_id', 'owner_name', 'property_id', 'property_name', 'address', 'inquiries', 'showings_scheduled', 'showings_held', 'showings_no_show', 'showings_cancelled',
    'apps_received', 'apps_approved', 'apps_cancelled', 'apps_declined', 'apps_pending', 'available_date', 'dom', 'market_status', 'partial', 'partial_reasons'];
  const lines = [head.join(',')];
  const push = (o, p) => lines.push([payload.week_start, o.owner_id, o.owner_name, p.property_id, p.property_name, p.address, p.inquiries, p.showings_scheduled, p.showings_held, p.showings_no_show, p.showings_cancelled,
    p.apps_received, p.apps_approved, p.apps_cancelled, p.apps_declined, p.apps_pending, p.available_date, p.dom, p.market_status, p.partial, (p.partial_reasons || []).join('|')].map(csvCell).join(','));
  for (const o of payload.owners) for (const p of o.properties) push(o, p);
  for (const u of payload.unmatched) push({ owner_id: u.owner_id || 'UNMATCHED', owner_name: u.owner_name || 'UNMATCHED' }, { ...u, property_id: u.property_id });
  return lines.join('\n') + '\n';
}

async function getWeek(pool, weekStart, ownerId) {
  const params = [weekStart];
  let sql = 'SELECT * FROM owner_tally_weekly WHERE week_start = $1';
  if (ownerId) { params.push(ownerId); sql += ' AND (owner_id = $2 OR owner_id IS NULL)'; }   // unmatched rows have no owner; shown for context
  const rows = (await pool.query(sql + ' ORDER BY property_name NULLS LAST, address', params)).rows;
  const ctx = await loadReadContext(pool);
  const kept = [];
  const excluded = [];
  for (const r of rows) {
    if (storedRowOffboarded(r, ctx)) {
      excluded.push({
        listing_uid: r.listing_uid, external_id: r.matched ? r.rentable_uid : null, property_id: r.property_id,
        property: r.property_name || r.address || '—', address: r.address || '—',
        status: (ctx.matchIndex && r.property_id != null && ctx.matchIndex.hiddenById.get(String(r.property_id)) || {}).visibility || 'Hidden',
        offboarded: (ctx.matchIndex && r.property_id != null && ctx.matchIndex.hiddenById.get(String(r.property_id)) || {}).management_end_date || null,
        count: 1,
      });
    } else kept.push(r);
  }
  const g = groupWeek(kept);
  const reasons = [...new Set(kept.flatMap((r) => r.partial_reasons || []))].sort();
  return {
    week_start: weekStart, week_end: weekEnd(weekStart),
    partial: kept.some((r) => r.partial), partial_reasons: reasons,
    generated_from: 'owner_tally_weekly', row_count: kept.length,
    owners: g.owners, unmatched: g.unmatched, definitions: DEFINITIONS,
    exclusions: buildExclusionsList(excluded),
  };
}

async function loadReadContext(pool) {
  let matchIndex = null;
  try { matchIndex = buildPropertyIndex({ ...(await loadPropertyDirectories(pool)), today: laDate(Date.now()) }); }
  catch (e) { console.warn('[tally] hidden property index unavailable:', e.message); }
  return { matchIndex, listings: new Map() };
}

async function listWeeks(pool) {
  const r = await pool.query(`SELECT week_start::text AS week_start, count(*)::int AS rows, count(*) FILTER (WHERE NOT matched)::int AS unmatched,
      bool_or(partial) AS partial, max(updated_at) AS updated_at FROM owner_tally_weekly GROUP BY week_start ORDER BY week_start DESC`);
  const ctx = await loadReadContext(pool);
  if (!ctx.matchIndex) return r.rows;
  const out = [];
  for (const w of r.rows) {
    const rows = (await pool.query('SELECT * FROM owner_tally_weekly WHERE week_start = $1', [w.week_start])).rows;
    const kept = rows.filter((row) => !storedRowOffboarded(row, ctx));
    out.push({
      ...w,
      rows: kept.length,
      unmatched: kept.filter((row) => !row.matched).length,
      partial: kept.some((row) => row.partial),
    });
  }
  return out;
}

/* ── Express mount ────────────────────────────────────────────────────── */
function mountTally(app, { pool, requireAdminUser, todayInLA }) {
  const express = require('express');
  // Registered AFTER app.use(requireAuth): every route here needs a valid dashboard session.
  app.get('/api/tally/weeks', async (_req, res) => {
    try { res.json({ weeks: await listWeeks(pool) }); } catch (e) { console.error('[tally] weeks:', e.message); res.status(500).json({ error: 'Could not load weeks.' }); }
  });
  app.get('/api/tally/weekly', async (req, res) => {
    try {
      let week = String(req.query.week || '');
      if (!week) { const w = await listWeeks(pool); week = w.length ? w[0].week_start : ''; if (!week) return res.status(404).json({ error: 'No tally data yet.' }); }
      if (!isDate(week) || mondayOf(week) !== week) return res.status(400).json({ error: 'week must be a Monday, formatted YYYY-MM-DD.' });
      const owner = req.query.owner ? String(req.query.owner).slice(0, 100) : null;
      const payload = await getWeek(pool, week, owner);
      if (owner && !payload.owners.length) return res.status(404).json({ error: 'No data for that owner in that week.', week_start: week });
      if (String(req.query.format || '').toLowerCase() === 'csv') {
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="owner-tally-${week}${owner ? '-owner-' + owner.replace(/[^0-9A-Za-z,_-]/g, '') : ''}.csv"`);
        return res.send(toCsv(payload));
      }
      res.json(payload);
    } catch (e) { console.error('[tally] weekly:', e.message); res.status(500).json({ error: 'Could not load the tally.' }); }
  });
  // Admin only (session role = admin, same guard as the other admin routes). Backfill is CLI-only (server/tally-cli.js).
  app.post('/api/tally/run', requireAdminUser, express.json(), async (req, res) => {
    try {
      const today = todayInLA();
      const target = lastFullWeek(today);
      const week = req.body && req.body.week ? String(req.body.week) : target;
      if (!isDate(week) || mondayOf(week) !== week || week > target) return res.status(400).json({ error: `week must be a past Monday (latest allowed ${target}).` });
      const result = week === target ? await runLastFullWeek(pool, { todayLA: today }) : await runWeeks(pool, [week], {});
      res.json(result);
    } catch (e) { console.error('[tally] run:', e.message); res.status(e.status || 500).json({ error: e.message }); }
  });
}

module.exports = { mountTally, ensureTallyTable, runLastFullWeek, runWeeks, weeksBetween, lastFullWeek, mondayOf, addDays, laDate,
  // exported for tests
  _t: { saveWeek, parseSm, personKey, aggregateShowMojo, buildApplications, appsWeekKnown, assembleWeek, groupWeek, toCsv, csvCell, prospectCreatedInstant, laWallToInstant, APPS_RELIABLE_FROM } };
