/* server/newaccounts.js — New Accounts: time to market and time to rent
 *
 * One row per AppFolio property whose management started on/after `since`.
 *
 *   start    AppFolio property_directory.management_start_date
 *   listing  ShowMojo GET /listings .created_at (earliest listing of any unit in the property), as a Pacific date
 *   move-in  AppFolio tenant_directory.move_in (earliest qualifying tenant in the property)
 *
 * Property match: AppFolio unit_directory.rentable_uid == ShowMojo listing.external_id (same key the owner tally
 * uses), then unit_directory.property_id groups units into a property. Address matching is never used.
 *
 * Property manager: AppFolio property_group_directory (same property_id → group-name map Team Performance uses).
 * Group names are the manager labels. If a property has no group, fall back to property_directory.portfolio,
 * then "Unassigned".
 *
 * Read-only. Unknown stays null (never 0). LeadSimple is not used.
 */

const sm = require('./showmojo');
const { isOffboardedProperty } = require('./showmojoMatch');

const laFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });
const laDate = (iso) => { const t = Date.parse(iso); return Number.isNaN(t) ? null : laFmt.format(new Date(t)); };
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const todayIso = () => laFmt.format(new Date());
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const addDays = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const median = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pidKey = (v) => (v == null || v === '' ? '' : String(v));
const nameKey = (v) => String(v || '').trim().toLowerCase();
const UNASSIGNED = 'Unassigned';

const DEFINITIONS = {
  management_start: 'AppFolio property_directory.management_start_date (latest daily snapshot).',
  listing_date: 'Earliest ShowMojo listing created_at (Pacific date) among the listings whose external_id equals the rentable_uid of a unit in the property. This is when the listing record was created in ShowMojo (AppFolio import), which may be earlier than the day it was first publicly marketed.',
  move_in: 'AppFolio tenant_directory.move_in. Earliest move_in on or after the listing date (or on or after management start when there is no listing), across every stored tenant_directory snapshot, so tenants who have since moved out still count. Tenants who moved in before management started are "tenant in place", not a lease-up.',
  days_to_list: 'listing_date minus management_start, in days. Negative means the ShowMojo listing existed before management start (flagged).',
  days_to_rent: 'move_in minus listing_date, in days.',
  status: 'rented = has listing and move-in; on_market = listing but no move-in yet; not_listed = no listing and no move-in; tenant_in_place = tenant already living there at management start and no listing; moved_in_no_listing = move-in after start but no ShowMojo listing found.',
  property_manager: 'Current AppFolio property_group_directory group name(s) for the property, joined on property_id (property name if a group row has no id). Falls back to property_directory.portfolio, then Unassigned.',
  nulls: 'null means the date does not exist in the data, not zero.',
};

function groupLabel(r) {
  return String(r.property_group_name || r.property_group || r.name || '').trim();
}

/** property_id → Set(group names); name → Set(group names) for rows that have no property_id. */
function buildManagerIndex(groups) {
  const byId = new Map();
  const byName = new Map();
  for (const r of groups || []) {
    const label = groupLabel(r);
    if (!label) continue;
    const pid = pidKey(r.property_id);
    if (pid) {
      if (!byId.has(pid)) byId.set(pid, new Set());
      byId.get(pid).add(label);
      continue;
    }
    const nk = nameKey(r.property_name || r.property);
    if (!nk) continue;
    if (!byName.has(nk)) byName.set(nk, new Set());
    byName.get(nk).add(label);
  }
  return { byId, byName };
}

function resolveManagers(prop, idx) {
  const pid = pidKey(prop.property_id);
  let names = pid ? idx.byId.get(pid) : null;
  if (!names || !names.size) {
    const nk = nameKey(prop.property_name || prop.property);
    names = nk ? idx.byName.get(nk) : null;
  }
  if (names && names.size) return [...names].sort((a, b) => a.localeCompare(b));
  const portfolio = String(prop.portfolio || '').trim();
  if (portfolio) return [portfolio];
  return [UNASSIGNED];
}

function summarizeRows(rows) {
  const dl = rows.map((r) => r.days_to_list).filter((x) => x != null && x >= 0);
  const dr = rows.map((r) => r.days_to_rent).filter((x) => x != null && x >= 0);
  const count = (s) => rows.filter((r) => r.status === s).length;
  const manager_counts = {};
  for (const r of rows) {
    for (const m of (r.property_managers || [r.property_manager || UNASSIGNED])) {
      manager_counts[m] = (manager_counts[m] || 0) + 1;
    }
  }
  return {
    properties: rows.length, rented: count('rented'), on_market: count('on_market'), not_listed: count('not_listed'),
    tenant_in_place: count('tenant_in_place'), moved_in_no_listing: count('moved_in_no_listing'),
    median_days_to_list: median(dl), median_days_to_rent: median(dr), n_days_to_list: dl.length, n_days_to_rent: dr.length,
    manager_counts,
  };
}

function filterRowsByManager(rows, manager) {
  const want = String(manager || '').trim();
  if (!want || want === 'all' || want === 'All Managers') return rows.slice();
  return rows.filter((r) => (r.property_managers || [r.property_manager]).includes(want));
}

function managerOptions(rows) {
  const counts = summarizeRows(rows).manager_counts;
  const names = Object.keys(counts).filter((n) => n !== UNASSIGNED).sort((a, b) => a.localeCompare(b));
  if (counts[UNASSIGNED]) names.push(UNASSIGNED);
  return names;
}

async function latestResults(pool, report) {
  const r = await pool.query(
    `SELECT snapshot_date::text AS d, data->'results' AS results FROM daily_snapshots
     WHERE report = $1 AND NOT (params ? 'property_group_id') ORDER BY snapshot_date DESC LIMIT 1`, [report]);
  return r.rows[0] ? { date: r.rows[0].d, rows: r.rows[0].results || [] } : { date: null, rows: [] };
}

function rowsFromCacheData(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.results)) return data.results;
  return [];
}

async function latestGroups(pool) {
  const snap = await latestResults(pool, 'property_group_directory');
  if (snap.date) return snap;
  try {
    const r = await pool.query(
      `SELECT fetched_at::text AS d, data FROM api_cache
       WHERE report = 'property_group_directory' AND status = 200
       ORDER BY fetched_at DESC LIMIT 1`);
    if (!r.rows[0]) return { date: null, rows: [] };
    return { date: r.rows[0].d, rows: rowsFromCacheData(r.rows[0].data) };
  } catch {
    return { date: null, rows: [] };
  }
}

async function fetchAllListings() {
  const out = [];
  for (let page = 1; page <= 60; page++) {
    const rows = await sm.showmojoListings({ page, per_page: 100 });
    for (const r of rows) out.push({ uid: r.uid, external_id: r.external_id || null, created_at: r.created_at, status: r.status });
    if (rows.length < 100) break;
  }
  return out;
}

/** Pure: build rows from already-loaded inputs. */
function buildRows({ props, units, listings, moveIns, since, groups }) {
  const listingsByExt = new Map();
  for (const l of listings) if (l.external_id) { if (!listingsByExt.has(l.external_id)) listingsByExt.set(l.external_id, []); listingsByExt.get(l.external_id).push(l); }
  const unitsByProp = new Map();
  for (const u of units) { if (!unitsByProp.has(u.property_id)) unitsByProp.set(u.property_id, []); unitsByProp.get(u.property_id).push(u); }
  const managerIdx = buildManagerIndex(groups);

  const rows = [];
  for (const p of props) {
    if (isOffboardedProperty(p, todayIso())) continue;
    const start = p.management_start_date;
    if (!isDate(start) || start < since) continue;
    const us = unitsByProp.get(p.property_id) || [];
    const ls = us.flatMap((u) => listingsByExt.get(u.rentable_uid) || []);
    const listingDates = ls.map((l) => laDate(l.created_at)).filter(Boolean).sort();
    const listing = listingDates[0] || null;
    const mis = (moveIns.get(p.property_id) || []).slice().sort();
    const floor = listing || start;
    const moveIn = mis.find((d) => d >= floor) || null;
    const earlierTenant = mis.some((d) => d < start);
    const flags = [];
    let status;
    if (listing && moveIn) status = 'rented';
    else if (listing) status = 'on_market';
    else if (moveIn) status = 'moved_in_no_listing';
    else if (earlierTenant) status = 'tenant_in_place';
    else status = 'not_listed';
    if (!us.length) flags.push('no_units_found');
    if (listing && listing < start) flags.push('listing_before_start');
    if (p.management_end_date) flags.push('management_ended');
    const daysToList = listing ? dayDiff(start, listing) : null;
    const daysToRent = listing && moveIn ? dayDiff(listing, moveIn) : null;
    const managers = resolveManagers(p, managerIdx);
    rows.push({
      property_id: p.property_id, property_name: p.property_name, address: p.property_address || null, units: us.length,
      owner: p.owners || null,
      property_managers: managers, property_manager: managers.join(', '),
      management_start_date: start, listing_date: listing, move_in_date: moveIn,
      days_to_list: daysToList, days_to_rent: daysToRent,
      days_start_to_move_in: moveIn && status === 'rented' ? dayDiff(start, moveIn) : null,
      status, flags,
    });
  }
  rows.sort((a, b) => b.management_start_date.localeCompare(a.management_start_date) || String(a.property_name).localeCompare(String(b.property_name)));
  return { rows, summary: summarizeRows(rows) };
}

const cache = new Map();
async function getNewAccounts(pool, since) {
  const hit = cache.get(since);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.body;

  const [pd, ud, listings, mi, gd] = await Promise.all([
    latestResults(pool, 'property_directory'),
    latestResults(pool, 'unit_directory'),
    fetchAllListings(),
    pool.query(`SELECT DISTINCT (e->>'property_id')::int AS pid, e->>'move_in' AS mi
      FROM daily_snapshots s, jsonb_array_elements(s.data->'results') e
      WHERE s.report = 'tenant_directory' AND NOT (s.params ? 'property_group_id')
        AND e->>'move_in' ~ '^\\d{4}-\\d{2}-\\d{2}$'`),
    latestGroups(pool),
  ]);
  const moveIns = new Map();
  for (const r of mi.rows) { if (!moveIns.has(r.pid)) moveIns.set(r.pid, []); moveIns.get(r.pid).push(r.mi); }
  const units = ud.rows.filter((u) => u.rentable_uid).map((u) => ({ property_id: u.property_id, rentable_uid: u.rentable_uid }));

  const built = buildRows({ props: pd.rows, units, listings, moveIns, since, groups: gd.rows });
  const body = {
    since, as_of: { property_directory: pd.date, unit_directory: ud.date, property_group_directory: gd.date },
    shown_listings: listings.length, ...built, managers: managerOptions(built.rows), definitions: DEFINITIONS,
  };
  cache.set(since, { at: Date.now(), body });
  return body;
}

function mountNewAccounts(app, { pool, todayInLA }) {
  // Registered after app.use(requireAuth).
  app.get('/api/new-accounts', async (req, res) => {
    try {
      let since = String(req.query.since || '');
      if (!since) since = addDays(todayInLA(), -180);
      if (!isDate(since)) return res.status(400).json({ error: 'since must be YYYY-MM-DD.' });
      res.json(await getNewAccounts(pool, since));
    } catch (e) {
      console.error('[new-accounts] failed:', e.message);
      res.status(e.status && e.status < 600 ? e.status : 500).json({ error: 'Could not load new accounts.' });
    }
  });
}

module.exports = {
  mountNewAccounts, buildRows, summarizeRows, filterRowsByManager, managerOptions,
  buildManagerIndex, resolveManagers,
  _t: { laDate, dayDiff },
};
