/* Tiner Dashboard — AppFolio API layer
 *
 * Everything that talks to AppFolio lives here. The rest of the app reads
 * a normalized envelope produced by `loadDashboard(portfolioId, rangeKey)`.
 *
 * ── Architecture ─────────────────────────────────────────────────────────
 *
 *   ┌─────────────┐    fetch       ┌──────────────┐   Basic auth   ┌──────────┐
 *   │  Dashboard  │  ───────────▶  │  Your proxy  │  ──────────▶   │ AppFolio │
 *   │  (browser)  │  ◀───────────  │ (Node/Rails/ │  ◀──────────   │ Reports  │
 *   │             │     JSON       │  Lambda/etc) │     JSON       │   API    │
 *   └─────────────┘                └──────────────┘                └──────────┘
 *
 * The proxy is required because AppFolio uses HTTP Basic auth with a
 * client_id:client_secret pair that cannot ship to the browser.
 *
 * ── Endpoint contract ────────────────────────────────────────────────────
 *
 *   GET  {TINER_CONFIG.apiBase}/<report_name>?<query>
 *        → JSON exactly as returned by AppFolio
 *             { results: [...], next_page_url: null }
 *
 * The proxy forwards the request to
 *   https://<subdomain>.appfolio.com/api/v0/reports/<report_name>.json?<query>
 * with the Authorization: Basic <...> header attached server-side.
 *
 * See README.md for a 30-line reference proxy in Node.
 */

/* eslint-disable */

const ENDPOINTS = {
  // Property / portfolio metadata
  property_groups:    'property_directory',     // portfolios & their units
  property_directory: 'property_directory',

  // Delinquency
  delinquency:        'delinquency',            // current balances + aging buckets

  // Vacancy
  unit_vacancy:       'unit_vacancy',           // ready / unrented / posted
  unit_directory:     'unit_directory',         // total units per property

  // Lease renewals & expirations
  lease_expirations:  'lease_expirations',      // expiring leases (next 30d / range)
  renewal_offers:     'renewal_offers',         // sent / accepted / outstanding
  tenant_tickler:     'tenant_tickler',         // tenant events (Notice / Move-in / Move-out)

  // Unit turns — use unit_turn_detail (total_days_to_complete field)
  unit_turn_detail:   'unit_turn_detail',
  work_orders:        'work_orders',            // legacy — kept for trend backfill

  // Move-ins (workflow task timings)
  move_in_workflow:   'tenant_directory',       // move-in task start/complete timestamps
                                                // — AppFolio exposes these on the tenant
                                                // record; adjust if your tenant maps differently

  // Applications
  rental_applications:'rental_applications',

  // Tenants (used as a join target for some lookups)
  tenant_directory:   'tenant_directory',
};

/* ── HTTP helper ────────────────────────────────────────────────────── */

/** Fetch one report from the AppFolio proxy. */
async function fetchReport(endpoint, params = {}, options = {}) {
  const cfg = window.TINER_CONFIG;
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 45000);
  const externalSignal = options.signal;
  const abortFromCaller = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) abortFromCaller();
    else externalSignal.addEventListener('abort', abortFromCaller, { once: true });
  }
  const qs = new URLSearchParams({
    paginate_results: 'false',
    ...params,
  });
  const url = `${cfg.apiBase}/${endpoint}?${qs.toString()}`;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { 'Accept': 'application/json' },
      credentials: 'include',
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`AppFolio ${endpoint} → ${res.status} ${res.statusText}${text ? ': ' + text.slice(0, 200) : ''}`);
    }
    return await res.json();
  } catch (err) {
    if (err && err.name === 'AbortError' && timedOut) {
      throw new Error(`AppFolio ${endpoint} timed out. Please try again.`);
    }
    throw err;
  } finally {
    clearTimeout(timeout);
    if (externalSignal) externalSignal.removeEventListener('abort', abortFromCaller);
  }
}

/** Parallel fetch helper. Returns `{[key]: result | Error}`. */
async function fetchMany(jobs) {
  const entries = Object.entries(jobs);
  const settled = await Promise.allSettled(entries.map(([, p]) => p));
  const out = {};
  entries.forEach(([k], i) => {
    const r = settled[i];
    out[k] = r.status === 'fulfilled' ? r.value : r.reason;
  });
  return out;
}

/* ── Range helpers ─────────────────────────────────────────────────── */

/** Convert a UI range key (`'current_month'`, `'last_quarter'`, etc.) to {from, to} ISO dates.
 *  "Current"/"this" periods run from the period start through today.
 *  "Last" periods span the full previous calendar period. */
function resolveRange(rangeKey) {
  const today = new Date();
  const iso = (d) => d.toISOString().slice(0, 10);
  const y = today.getFullYear();
  const m = today.getMonth();
  const q = Math.floor(m / 3);
  switch (rangeKey) {
    case 'current_month':
      return { from: iso(new Date(y, m, 1)), to: iso(today) };
    case 'last_month':
      return { from: iso(new Date(y, m - 1, 1)), to: iso(new Date(y, m, 0)) };
    case 'current_quarter':
      return { from: iso(new Date(y, q * 3, 1)), to: iso(today) };
    case 'last_quarter':
      return { from: iso(new Date(y, q * 3 - 3, 1)), to: iso(new Date(y, q * 3, 0)) };
    case 'this_year':
      return { from: iso(new Date(y, 0, 1)), to: iso(today) };
    case 'last_year':
      return { from: iso(new Date(y - 1, 0, 1)), to: iso(new Date(y - 1, 11, 31)) };
    default:
      return { from: iso(new Date(y, m, 1)), to: iso(today) };
  }
}

/** Rolling N-month labels ending with the current month. */
function rollingMonths(n) {
  const NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const out = [];
  const now = new Date();
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    out.push(NAMES[d.getMonth()]);
  }
  return out;
}

/* ── Transforms ────────────────────────────────────────────────────────
 *
 * Each transform takes the raw AppFolio response and returns the shape the
 * dashboard components expect (see data.jsx for the shape contracts).
 *
 * AppFolio column names vary by company configuration; the field names
 * used here are the most common defaults. Update the right-hand side of
 * each property to match your actual report columns.
 */

// ── AppFolio field-name notes (verified against tinerproperties.appfolio.com) ──
// delinquency        : name, unit, property_id, portfolio_id (none — derive),
//                      delinquent_rent, amount_receivable, payment_plan,
//                      00_to30, 30_to60, 60_to90, 90_plus, not_yet_due,
//                      in_collections, tenant_status, late, nsf, last_payment,
//                      delinquent_subsidy_amount, move_in
// unit_vacancy       : unit_id, unit, property_id, unit_status (Vacant-Unrented |
//                      Notice-Unrented | Vacant-Rented | Notice-Rented),
//                      rent_ready ("Yes"|"No"), days_vacant, posted_to_website
//                      ("Yes"|"No"), computed_market_rent, advertised_rent
// lease_expirations  : tenant_name, unit, property_id, status (Eligible | Renewed
//                      | Not Eligible | Pending), lease_expires, move_out
// renewal_offers     : tenant_name, unit_id, property_id, status (Renewed |
//                      Did Not Renew | Pending | Month To Month),
//                      lease_end, lease_start, countersigned_date,
//                      renewal_sent_date, term, previous_rent, rent
// work_orders        : work_order_id, work_order_type (Resident|Unit Turn|Internal),
//                      unit_turn_id, status (Scheduled|Assigned|Estimated|...),
//                      created_at, completed_on, work_completed_on, canceled_on
// property_directory : property_id, units, portfolio, portfolio_id,
//                      management_start_date, management_end_date, visibility

const PORTFOLIO_KEY = (r) => String(r.portfolio_id || r.portfolio || 'ungrouped');
const PORTFOLIO_LABEL = (r) => r.portfolio || 'Unassigned';

// Active-only guard. AppFolio returns active properties by default, but we never
// want a hidden / closed / inactive property (or its units) to leak into any
// card, drill-down, or the address list. This is the single source of truth for
// "is this property visible" — used by every property join.
const HIDDEN_VISIBILITY = /^(inactive|hidden|closed|archived|deleted)$/i;
const isActiveProperty = (p) => !HIDDEN_VISIBILITY.test(String(p?.visibility || '').trim());
const activeProperties = (raw) => (raw?.results || []).filter(isActiveProperty);
// Set of property_ids that must be excluded everywhere because they are hidden.
function buildHiddenPropertyIdSet(propertiesRaw) {
  const hidden = new Set();
  for (const p of (propertiesRaw?.results || [])) {
    if (!isActiveProperty(p)) hidden.add(String(p.property_id));  // normalize id type
  }
  return hidden;
}

// Non-rev guard. unit_directory's `rentable` field marks non-revenue units
// ("No" = non-rev, e.g. the Corporate office). A property whose units are ALL
// non-rev is a non-rev property: excluded from every metric, count, and
// drill-down, but surfaced on its own audit card so the exclusion is visible.
const isNonRevUnit = (u) => /^no$/i.test(String(u?.rentable || '').trim());
function buildNonRev(unitsRaw, propertiesRaw) {
  const unitRows = unitsRaw?.results || [];
  const byProp = new Map();  // pid -> { total, nonRev }
  for (const u of unitRows) {
    const k = String(u.property_id);
    const e = byProp.get(k) || { total: 0, nonRev: 0 };
    e.total += 1;
    if (isNonRevUnit(u)) e.nonRev += 1;
    byProp.set(k, e);
  }
  const propertyIds = new Set();
  for (const [pid, e] of byProp) {
    if (e.nonRev > 0 && e.nonRev === e.total) propertyIds.add(pid);
  }
  // Audit rows — resolved BEFORE exclusion so names/portfolios still map.
  const propById = new Map((propertiesRaw?.results || []).map(p => [String(p.property_id), p]));
  const properties = [...propertyIds].map(pid => {
    const p = propById.get(pid);
    const pUnits = unitRows.filter(u => String(u.property_id) === pid);
    return {
      id: pid,
      property: p?.property_name || p?.property || pUnits[0]?.property_name || pUnits[0]?.property || '—',
      address: p?.property_address || pUnits[0]?.unit_address || '—',
      portfolio: p ? PORTFOLIO_KEY(p) : (pUnits[0]?.portfolio_id ? String(pUnits[0].portfolio_id) : 'ungrouped'),
      portfolio_label: p ? PORTFOLIO_LABEL(p) : '—',
      units: pUnits.length,
      unit_names: pUnits.map(u => u.unit_name || u.unit || '—').join(', '),
      visibility: p?.visibility || '—',
    };
  }).sort((a, b) => a.property.localeCompare(b.property));
  return {
    propertyIds,
    properties,
    unitCount: unitRows.filter(isNonRevUnit).length,
  };
}

function transformPortfolios(raw) {
  const rows = activeProperties(raw);
  const byGroup = new Map();
  for (const r of rows) {
    const id = PORTFOLIO_KEY(r);
    const label = PORTFOLIO_LABEL(r);
    const units = Number(r.units || 0);
    if (!byGroup.has(id)) byGroup.set(id, { id, label, units: 0 });
    byGroup.get(id).units += units;
  }
  const list = [...byGroup.values()].sort((a, b) => b.units - a.units);
  const total = list.reduce((s, p) => s + p.units, 0);
  return [{ id: 'all', label: 'All Portfolios', units: total }, ...list];
}

// AppFolio delinquency report doesn't include portfolio_id directly — we join
// via property_id → property_directory.
function buildPropertyPortfolioIndex(propertiesRaw) {
  const idx = new Map();
  for (const p of activeProperties(propertiesRaw)) {  // active-only: never index a hidden property
    idx.set(p.property_id, PORTFOLIO_KEY(p));
  }
  return idx;
}

// Delinquency — only Current + Notice tenants are "actively pursuing"
// delinquencies. Past / Future / Eviction tenants are excluded from the
// totals so the KPI reflects collectable balances.
const isPursuingStatus = (r) => /^(current|notice)$/i.test(String(r.tenant_status || '').trim());

// Brand-new move-ins shouldn't count as delinquent: their move-in deposit isn't
// effectively due until ~3 days after move-in (Meghan sets the due date 3 days
// out), so a tenant who just moved in would otherwise show as a false
// delinquency. The delinquency report carries a `move_in` date per row, so we
// exclude anyone whose move-in was within the last 3 days.
function moveInGraceCutoffISO() {
  const d = new Date();
  d.setDate(d.getDate() - 3);
  return d.toISOString().slice(0, 10);
}
const isRecentMoveIn = (r, cutoffISO) => {
  const mi = String(r.move_in || '').slice(0, 10);
  return !!mi && mi > cutoffISO;
};

function transformDelinquency(raw, prior) {
  const all = raw?.results || [];
  const moveInCutoff = moveInGraceCutoffISO();
  // Only include current+notice tenants with an actual delinquent balance, and
  // exclude brand-new move-ins (within the 3-day grace) so their deposit doesn't
  // read as a delinquency before it's effectively due.
  const rows = all.filter(r =>
    isPursuingStatus(r) &&
    Number(r.delinquent_rent || 0) > 0 &&
    !isRecentMoveIn(r, moveInCutoff)
  );
  const num = (v) => Number(v || 0);
  const sum = (arr, key) => arr.reduce((s, r) => s + num(r[key]), 0);
  const cfg = window.TINER_CONFIG.thresholds;

  const total_amount = sum(rows, 'delinquent_rent');

  const babyRows  = rows.filter(r => num(r.delinquent_rent) < cfg.delinquencyBabyBalance);
  const largeRows = rows.filter(r => num(r.delinquent_rent) >= cfg.delinquencyLargeBalance);
  // "In eviction" proxy: AppFolio v2 doesn't expose a true eviction flag, so
  // we use in_collections == Yes. This is the same set the eviction drill uses.
  const evictionRows = all.filter(r => /yes|true|1/i.test(String(r.in_collections || '')));

  return {
    total_tenants: rows.length,
    total_amount,
    prior_total_amount: Number(prior?.total_amount ?? total_amount),
    d0_30:  sum(rows, '00_to30'),
    d30_60: sum(rows, '30_to60'),
    d60_90: sum(rows, '60_to90'),
    d90:    sum(rows, '90_plus'),
    baby_count: babyRows.length,
    baby_amount: sum(babyRows, 'delinquent_rent'),
    large_count: largeRows.length,
    large_amount: sum(largeRows, 'delinquent_rent'),
    evictions_count: evictionRows.length,
    eviction_amount: sum(evictionRows, 'delinquent_rent'),
  };
}

function transformDelinquentRows(raw, propertyPortfolioIdx) {
  // Match KPI scope: only current/notice tenants with a real balance (excluding
  // brand-new move-ins in the 3-day grace), OR anyone flagged in_collections
  // (so the eviction drill remains complete).
  const moveInCutoff = moveInGraceCutoffISO();
  const rows = (raw?.results || []).filter(r => {
    const bal = Number(r.delinquent_rent || 0);
    const inEv = /yes|true|1/i.test(String(r.in_collections || ''));
    if (inEv) return true;
    return bal > 0 &&
      /^(current|notice)$/i.test(String(r.tenant_status || '').trim()) &&
      !isRecentMoveIn(r, moveInCutoff);
  });
  return rows.map((r, i) => ({
    id: r.occupancy_id || i,
    name: r.name || '—',
    unit: r.unit || '—',
    portfolio: propertyPortfolioIdx?.get(r.property_id) || 'ungrouped',
    balance: Number(r.delinquent_rent || 0),
    bucket_0_30:  Number(r['00_to30'] || 0),
    bucket_30_60: Number(r['30_to60'] || 0),
    bucket_60_90: Number(r['60_to90'] || 0),
    bucket_90:    Number(r['90_plus'] || 0),
    days: 0,
    status: /yes|true|1/i.test(String(r.in_collections || '')) ? 'Eviction' : (r.tenant_status || 'Past Due'),
    last_paid: r.last_payment || '—',
    resolution: 'Unresolved',
  }));
}

function transformVacancy(raw, directoryRaw, propertyPortfolioIdx) {
  const rows = raw?.results || [];
  // Total units = every unit in the directory (no rentable filter).
  const totalUnits = (directoryRaw?.results || []).length;
  const isUnrented    = (u) => /Unrented/i.test(u.unit_status || '');
  const isRentedVac   = (u) => /^vacant-rented$/i.test(String(u.unit_status || '').trim());
  const isVacantAny   = (u) => /^(vacant|notice)-/i.test(String(u.unit_status || '').trim());
  const isReady       = (u) => /^yes$/i.test(String(u.rent_ready || ''));
  const isPosted      = (u) => /^yes$/i.test(String(u.posted_to_website || ''));
  const days          = (u) => Number(u.days_vacant || 0);

  const unrented      = rows.filter(isUnrented).length;
  const ready         = rows.filter(u => isReady(u) && isUnrented(u)).length;
  const ready_30      = rows.filter(u => isReady(u) && isUnrented(u) && days(u) > 30).length;
  const unrented_60   = rows.filter(u => isUnrented(u) && days(u) > 60).length;
  const rented_vacant = rows.filter(isRentedVac).length;
  // Posted to website (only count unrented — already-rented vacants don't need listing).
  const posted        = rows.filter(u => isPosted(u) && isUnrented(u)).length;
  // Avg days vacant across ALL vacant units (not just ready ones).
  const vacantRows    = rows.filter(isVacantAny);
  const avgVacant     = vacantRows.length
    ? vacantRows.reduce((s, u) => s + days(u), 0) / vacantRows.length
    : 0;

  return {
    total_units: totalUnits,
    unrented,
    ready,
    ready_30,
    unrented_60,
    avg_days_vacant: avgVacant,
    posted_to_website: posted,
    vacant_units: rows.length,
    rented_vacant,
    excluded_units: 0,
    excluded_properties: 0,
  };
}

function transformVacantRows(raw, propertyPortfolioIdx) {
  return (raw?.results || []).map((u, i) => {
    const isUnrented = /Unrented/i.test(u.unit_status || '');
    const isReady    = /^yes$/i.test(String(u.rent_ready || ''));
    const isPosted   = /^yes$/i.test(String(u.posted_to_website || ''));
    const isRentedV  = /Rented/i.test(u.unit_status || '');
    const dv         = Number(u.days_vacant || 0);
    return {
      id: u.unit_id || i,
      unit: u.unit || '—',
      portfolio: propertyPortfolioIdx?.get(u.property_id) || 'ungrouped',
      status: u.unit_status || 'Unrented',
      days: dv,
      rent: Number(u.computed_market_rent || u.advertised_rent || 0),
      posted: isPosted,
      is_unrented: isUnrented,
      is_ready: isReady,
      is_rented_vacant: /^vacant-rented$/i.test(String(u.unit_status || '').trim()),
      is_unrented_60: isUnrented && dv > 60,
      is_ready_30: isReady && isUnrented && dv > 30,
    };
  });
}

// Dedupe renewal_summary rows by lease (same unit/lease may appear under both
// Pending and Renewed — keep the FINAL status). Priority highest → lowest:
//   Renewed > Did Not Renew > Month To Month > Pending
const RENEWAL_STATUS_PRIORITY = { renewed: 4, 'did not renew': 3, 'month to month': 2, pending: 1 };
function statusRank(s) {
  const k = String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  return RENEWAL_STATUS_PRIORITY[k] || 0;
}
function dedupeRenewalOffers(offers) {
  const byLease = new Map();
  for (let i = 0; i < offers.length; i++) {
    const o = offers[i];
    // Prefer lease_uuid; fall back to occupancy+lease_end; if BOTH are
    // missing, fall back to the row index so we never silently collapse
    // unrelated rows into one bucket.
    const hasFallback = o.occupancy_id || o.lease_end;
    const key = o.lease_uuid
      || (hasFallback ? `${o.occupancy_id || ''}|${o.lease_end || ''}` : `__row_${i}`);
    const existing = byLease.get(key);
    if (!existing || statusRank(o.status) > statusRank(existing.status)) {
      byLease.set(key, o);
    }
  }
  return [...byLease.values()];
}

// Renewals — sources:
//   • renewal_summary       → Renewed / Did Not Renew / Pending / MTM counts + rate
//   • lease_expiration_detail → Expiring count + MTM lease count
//   • tenant_tickler        → Notice given (event = "Notice")
//
// Renewal rate = renewed / offered × 100, where `offered` is all dedup'd rows.
function transformRenewals(leaseExpRaw, offerRaw, ticklerRaw, priorOfferRaw) {
  const offers = dedupeRenewalOffers(offerRaw?.results || []);
  const renewed     = offers.filter(o => /^renewed$/i.test(o.status || '')).length;
  const didNotRenew = offers.filter(o => /did\s*not\s*renew/i.test(o.status || '')).length;
  const pending     = offers.filter(o => /pending/i.test(o.status || '')).length;
  const offered     = offers.length;
  const rate        = offered ? (renewed / offered) * 100 : 0;

  // Prior rate: only set if we were given a separate prior window. Otherwise
  // leave null so the UI suppresses the delta (don't fake a 0% change).
  let priorRate = null;
  if (priorOfferRaw?.results) {
    const po = dedupeRenewalOffers(priorOfferRaw.results);
    const pR = po.filter(o => /^renewed$/i.test(o.status || '')).length;
    priorRate = po.length ? (pR / po.length) * 100 : 0;
  }

  // Expiring leases & MTM count from lease_expiration_detail.
  const leases = leaseExpRaw?.results || [];
  const mtmLeases = leases.filter(l => /month.to.month/i.test(l.lease_expires_month || '')).length;
  // Expiring in the next 30 days — by actual lease_expires date.
  const today = new Date();
  const in30 = new Date(today); in30.setDate(in30.getDate() + 30);
  const expiringNext30 = leases.filter(l => {
    if (!l.lease_expires) return false;
    const d = new Date(l.lease_expires);
    return d >= today && d <= in30;
  }).length;

  // Notice given from tenant_tickler (event = "Notice").
  const tickler = ticklerRaw?.results || [];
  const noticeGiven = tickler.filter(t => /^notice$/i.test(t.event || '')).length;

  return {
    offered,                  // total dedup'd offers in the window
    expiring: expiringNext30, // expiring next 30 days (lease_expiration_detail)
    renewed,
    did_not_renew: didNotRenew,
    notice_given: noticeGiven,
    outstanding: pending,
    mtm_leases: mtmLeases,    // total leases currently month-to-month
    renewal_rate: rate,
    prior_renewal_rate: priorRate,
  };
}

// Monthly lease-renewal RATE.
//
// Renewed counts come from tenant_directory.last_lease_renewal — the same
// source as the "Lease Renewals" trend card above — because it covers EVERY
// current tenant, including renewals completed outside AppFolio's offer flow.
// (renewal_offers alone undercounts massively: verified Jul 2026 = 64 real
// renewals vs only 2 offer-flow rows, so the old offer-only version showed
// "2 expiring / 2 renewed / 100%" while the card above showed 64.)
//
// Non-renewals (Did Not Renew / Month-to-Month / Pending) can ONLY come from
// renewal_offers — tenant_directory has no rows for tenants who moved out.
// Offers are bucketed by the month of previous_lease_end (the report ignores
// API date params). Because non-renewals outside the offer flow are invisible,
// the rate is an UPPER BOUND: rate = renewed ÷ (renewed + did_not_renew + mtm).
// Undecided (pending) offers are shown but excluded from the denominator.
// Zero outcomes in a month → pct null (shown as n/a, never a divide-by-zero).
function transformRenewalPct(tenantDirRaw, offerRaw, range) {
  const MN = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  // Scope to the selected period at MONTH granularity: leases expire on the last
  // day of a month, so a same-month "up to today" window (e.g. current_month =
  // Jul 1–6) would wrongly exclude a Jul 30 renewal. Compare YYYY-MM keys so a
  // month is included whenever it intersects [range.from, range.to].
  const fromM = (range?.from || '').slice(0, 7);
  const toM   = (range?.to   || '').slice(0, 7);
  const inRange = (key) => (!fromM || key >= fromM) && (!toM || key <= toM);
  const buckets = new Map();
  const bucket = (key) => {
    if (!buckets.has(key)) buckets.set(key, { key, renewed: 0, did_not_renew: 0, mtm: 0, pending: 0 });
    return buckets.get(key);
  };

  // Renewed: dedupe tenant_directory rows by lease so each lease counts once
  // (same dedupe as the renewals trend card — keeps the two cards consistent).
  const seenLease = new Set();
  for (const l of (tenantDirRaw?.results || [])) {
    if (!l.last_lease_renewal) continue;
    const lk = l.occupancy_id || `${l.tenant_id || ''}|${l.unit_id || ''}|${l.last_lease_renewal}`;
    if (seenLease.has(lk)) continue;
    seenLease.add(lk);
    const key = String(l.last_lease_renewal).slice(0, 7); // YYYY-MM
    if (!/^\d{4}-\d{2}$/.test(key)) continue;
    if (!inRange(key)) continue;
    bucket(key).renewed++;
  }

  // Non-renewal outcomes from the offer flow, by previous_lease_end month.
  // Offer-flow "Renewed" rows are intentionally NOT counted — they're already
  // captured (more completely) by tenant_directory above; adding them would
  // double-count.
  const offers = dedupeRenewalOffers(offerRaw?.results || []);
  for (const o of offers) {
    const key = String(o.previous_lease_end || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(key)) continue; // undated → can't place on a month
    if (!inRange(key)) continue;
    const s = o.status || '';
    if (/^renewed$/i.test(s)) continue; // counted via tenant_directory
    const b = bucket(key);
    if (/did\s*not\s*renew/i.test(s)) b.did_not_renew++;
    else if (/month.to.month/i.test(s)) b.mtm++;
    else b.pending++; // Pending or anything undecided
  }

  const months = [...buckets.values()]
    .sort((a, b) => (a.key < b.key ? -1 : 1))
    .map((b) => {
      const decided = b.renewed + b.did_not_renew + b.mtm;
      const [y, m] = b.key.split('-');
      return {
        ...b,
        decided,
        pct: decided > 0 ? (b.renewed / decided) * 100 : null,
        label: `${MN[Number(m) - 1]} '${y.slice(2)}`,
      };
    });
  const sum = (f) => months.reduce((a, x) => a + f(x), 0);
  const oRenewed = sum((x) => x.renewed);
  const oDecided = sum((x) => x.decided);
  return {
    months,
    overall: {
      renewed:       oRenewed,
      did_not_renew: sum((x) => x.did_not_renew),
      mtm:           sum((x) => x.mtm),
      pending:       sum((x) => x.pending),
      decided:       oDecided,
      pct:           oDecided > 0 ? (oRenewed / oDecided) * 100 : null,
    },
  };
}

// Lease rows can carry the unit under different keys depending on the report
// version; fall back through the known ones, then the property.
const leaseUnitLabel = (r) =>
  r.unit || r.unit_name || r.unit_address || r.unit_street_address ||
  r.property_address || r.property_name || r.property || '—';

function transformRenewalsExpiringRows(raw, propertyPortfolioIdx) {
  // KPI says "expiring next 30 days" — drill rows must match.
  const today = new Date();
  const in30 = new Date(today); in30.setDate(in30.getDate() + 30);
  return (raw?.results || [])
    .filter(r => {
      if (!r.lease_expires) return false;
      const d = new Date(r.lease_expires);
      return d >= today && d <= in30;
    })
    .map((r, i) => ({
      id: r.occupancy_id || i,
      tenant: r.tenant_name || '—',
      unit: leaseUnitLabel(r),
      portfolio: propertyPortfolioIdx?.get(r.property_id) || 'ungrouped',
      lease_to: r.lease_expires || '—',
      move_out: r.move_out || null,
      intent: r.move_out ? 'Move-out'
            : /renewed/i.test(r.status || '') ? 'Renew'
            : r.status || 'Undecided',
    }));
}

function transformRenewalsNoticeRows(raw, propertyPortfolioIdx) {
  return (raw?.results || [])
    .filter(r => !!r.move_out)
    .map((r, i) => ({
      id: r.occupancy_id || i,
      tenant: r.tenant_name || '—',
      unit: leaseUnitLabel(r),
      portfolio: propertyPortfolioIdx?.get(r.property_id) || 'ungrouped',
      lease_to: r.lease_expires || '—',
      move_out: r.move_out,
    }));
}

// Unit Turns — use the unit_turn_detail report which exposes
// `total_days_to_complete` directly. Completed turns have it populated;
// active turns have it null and a `move_out_date` we can measure from.
const DAYS_BETWEEN = (a, b) => {
  if (!a || !b) return 0;
  return Math.max(0, Math.round((new Date(b) - new Date(a)) / 86400000));
};
// Legacy work_order helpers — used only by the trend builder (historical
// snapshots predate the unit_turn_detail rollout).
const isUnitTurn = (w) => /unit\s*turn/i.test(w.work_order_type || '') || !!w.unit_turn_id;
const isCompleted = (w) => !!(w.completed_on || w.work_completed_on);
const isCanceled  = (w) => !!w.canceled_on;
const todayISO = () => new Date().toISOString().slice(0, 10);

function transformUnitTurns(raw) {
  const rows = raw?.results || [];
  const target = window.TINER_CONFIG.thresholds.unitTurnDaysTarget;
  const today = new Date();
  const cutoff30 = new Date(today); cutoff30.setDate(cutoff30.getDate() - 30);

  // In-progress = no turn_end_date AND the unit has actually moved out
  // (move_out_date <= today). Future move-outs aren't really "active" yet.
  const isInProgress = (r) => !r.turn_end_date
    && r.move_out_date
    && new Date(r.move_out_date) <= today;
  // Completed = turn_end_date is populated.
  const isComplete = (r) => !!r.turn_end_date;
  // Completed in the last 30 days (by turn_end_date). Cap at today so a
  // mistakenly future-dated turn doesn't inflate the count.
  const isCompleted30d = (r) => {
    if (!isComplete(r)) return false;
    const d = new Date(r.turn_end_date);
    return d >= cutoff30 && d <= today;
  };

  const active        = rows.filter(isInProgress);
  const completed30d  = rows.filter(isCompleted30d);

  const avg = (arr, fn) => arr.length ? arr.reduce((s, x) => s + fn(x), 0) / arr.length : 0;
  const days = (r) => Number(r.total_days_to_complete || 0);

  const over14 = completed30d.filter(r => days(r) > target).length;

  return {
    in_progress: active.length,
    completed_30d: completed30d.length,
    avg_days_completed_30d: avg(completed30d, days),
    over_14_count: over14,
    over_14_pct_completed: completed30d.length ? (over14 / completed30d.length) * 100 : 0,
  };
}

function transformUnitTurnRows(raw, propertyPortfolioIdx) {
  const target = window.TINER_CONFIG.thresholds.unitTurnDaysTarget;
  const today = new Date();
  const todayStr = todayISO();
  return (raw?.results || [])
    // In-progress only: no turn_end_date AND already moved out (skip future move-outs).
    .filter(r => !r.turn_end_date && r.move_out_date && new Date(r.move_out_date) <= today)
    .map((r, i) => {
      const da = DAYS_BETWEEN(r.move_out_date, today);
      return {
        id: r.unit_turn_id || i,
        unit: r.unit || r.property || '—',
        portfolio: propertyPortfolioIdx?.get(r.property_id) || 'ungrouped',
        started: r.move_out_date || '—',
        days_active: da,
        status: 'In Progress',
        stage: r.expected_move_in_date ? `Expected move-in ${r.expected_move_in_date}` : 'In Progress',
        flagged: da > target,
        last_update: r.turn_end_date || r.expected_move_in_date || r.move_out_date || '—',
      };
    });
}

// Work Orders — open maintenance / internal work orders grouped by status.
// Unit-turn work orders are counted separately (they have their own card and
// their own unit_turn_detail pipeline), so we exclude them from the status
// breakdown here to avoid double-counting.
// Statuses intentionally hidden from the dashboard (per Meghan): Ready to
// Bill is a billing/admin state, and Completed / Canceled closed totals are
// noise. They are excluded from totals, status lists, and drill-downs alike
// so every number shown stays consistent.
const HIDDEN_WO_STATUSES = new Set(['Ready to Bill', 'Completed', 'Canceled']);
const isHiddenWoStatus = (w) => HIDDEN_WO_STATUSES.has(((w.status || '').trim()));

function transformWorkOrders(raw, closedRaw) {
  const countByStatus = (list) => {
    const counts = {};
    for (const w of list) {
      const s = (w.status || 'Unknown').trim() || 'Unknown';
      counts[s] = (counts[s] || 0) + 1;
    }
    return Object.entries(counts)
      .map(([status, count]) => ({ status, count }))
      .sort((a, b) => b.count - a.count);
  };
  const rows = raw?.results || [];
  const nonTurn = rows.filter(w => !isUnitTurn(w) && !isHiddenWoStatus(w));
  const closedRows = closedRaw?.results || [];
  const closedNonTurn = closedRows.filter(w => !isUnitTurn(w) && !isHiddenWoStatus(w));
  return {
    total: nonTurn.length,
    total_unit_turns: rows.filter(isUnitTurn).length,
    by_status: countByStatus(nonTurn),
    closed_total: closedNonTurn.length,
    closed_by_status: countByStatus(closedNonTurn),
  };
}

function transformWorkOrderRows(raw, propertyPortfolioIdx) {
  return (raw?.results || [])
    .filter(w => !isUnitTurn(w) && !isHiddenWoStatus(w))
    .map((w, i) => ({
      id: w.work_order_id || i,
      status: (w.status || 'Unknown').trim() || 'Unknown',
      type: w.work_order_type || '—',
      property: w.property_name || w.property || '—',
      unit: w.unit_name || w.unit_address || w.property_address || '—',
      portfolio: propertyPortfolioIdx?.get(w.property_id) || 'ungrouped',
      vendor: w.vendor || '—',
      priority: w.priority || '—',
      number: w.work_order_number || '—',
      created: w.created_at || '—',
      description: w.job_description || '',
    }));
}

// Move-ins come from AppFolio's tenant_tickler (event = Move-in). We report a
// straight count of move-ins completed in the last 30 days.
const isMoveInEvent = (t) => /^move.?in$/i.test(t.event || '');
const isWithinLast30 = (t, today, cutoff30) => {
  const d = t.move_in_date || t.occurred_date;
  if (!d) return false;
  const dt = new Date(d);
  return dt >= cutoff30 && dt <= today;
};

function transformMoveIns(ticklerRaw) {
  const today = new Date();
  const cutoff30 = new Date(today); cutoff30.setDate(cutoff30.getDate() - 30);
  const completed30d = (ticklerRaw?.results || [])
    .filter(isMoveInEvent)
    .filter(t => isWithinLast30(t, today, cutoff30))
    .length;
  return { completed_30d: completed30d };
}

// Detailed list of recent move-ins (last 30 days) from tenant_tickler, for the
// drill-down drawer. Real AppFolio data.
function transformMoveInRows(ticklerRaw, propertyPortfolioIdx) {
  const today = new Date();
  const cutoff30 = new Date(today); cutoff30.setDate(cutoff30.getDate() - 30);
  return (ticklerRaw?.results || [])
    .filter(isMoveInEvent)
    .filter(t => isWithinLast30(t, today, cutoff30))
    .map((t, i) => ({
      id: t.occupancy_id || t.tenant_id || i,
      tenant: t.tenant || '—',
      unit: t.unit || t.property_name || t.property || '—',
      portfolio: propertyPortfolioIdx?.get(t.property_id) || 'ungrouped',
      date: t.move_in_date || t.occurred_date || '—',
    }))
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}

// "Gained" = properties recently onboarded (management_start_date within
//            the last 90 days).
// "Lost"   = properties offboarding soon or recently offboarded
//            (management_end_date between 30 days ago and 60 days ahead).
// Both windows are independent of the toolbar range — these are operational
// signals about churn, not period-bound reports.
function propertyWindows() {
  const iso = (d) => d.toISOString().slice(0, 10);
  const today = new Date();
  const back  = (n) => { const d = new Date(today); d.setDate(d.getDate() - n); return iso(d); };
  const fwd   = (n) => { const d = new Date(today); d.setDate(d.getDate() + n); return iso(d); };
  return {
    gainedFrom: back(90), gainedTo: iso(today),
    lostFrom:   back(30), lostTo:   fwd(60),
  };
}

// Units gained / lost — last 30 days, built from property_directory.
//   Gained = units on properties whose Created At (falling back to
//            management_start_date if the report omits it) is in the window.
//   Lost   = units on properties whose management_end_date is in the window
//            (past 30 days only — "since", so no future offboards).
const UNIT_MOVEMENT_DAYS = 30;
function unitMovementWindow() {
  const iso = (d) => d.toISOString().slice(0, 10);
  const today = new Date();
  const from = new Date(today); from.setDate(from.getDate() - UNIT_MOVEMENT_DAYS);
  return { from: iso(from), to: iso(today) };
}
const propCreatedDate = (p) => String(p.created_at || p.management_start_date || '').slice(0, 10);
function unitMovementRows(raw, kind) {
  const w = unitMovementWindow();
  const dateOf = kind === 'gained' ? propCreatedDate : (p) => String(p.management_end_date || '').slice(0, 10);
  return activeProperties(raw)
    .filter(p => { const d = dateOf(p); return d && d >= w.from && d <= w.to; })
    .map((p, i) => ({
      id: p.property_id || i,
      property: p.property_name || '—',
      address:  p.property_address || '—',
      units:    Number(p.units) || 0,
      date:     dateOf(p),
      portfolio: PORTFOLIO_KEY(p),
    }))
    .sort((a, b) => b.date.localeCompare(a.date));
}
function transformAllPropertyRows(raw) {
  return activeProperties(raw).map((p, i) => ({
    id: p.property_id || i,
    property: p.property_name || '—',
    address:  p.property_address || '—',
    units:    Number(p.units) || 0,
    portfolio: PORTFOLIO_KEY(p),
  })).sort((a, b) => a.property.localeCompare(b.property));
}

function transformProperties(raw /* rangeStart, rangeEnd unused */) {
  const rows = activeProperties(raw);  // active-only, so counts reconcile with the totals
  const w = propertyWindows();
  const inGained = (d) => d && d >= w.gainedFrom && d <= w.gainedTo;
  const inLost   = (d) => d && d >= w.lostFrom   && d <= w.lostTo;
  return {
    gained: rows.filter(p => inGained(p.management_start_date)).length,
    lost:   rows.filter(p => inLost(p.management_end_date)).length,
    total_properties: rows.length,
    total_units: rows.reduce((s, p) => s + (Number(p.units) || 0), 0),
    gained_window: { from: w.gainedFrom, to: w.gainedTo },
    lost_window:   { from: w.lostFrom,   to: w.lostTo },
    units_gained_30: unitMovementRows(raw, 'gained').reduce((s, r) => s + r.units, 0),
    units_lost_30:   unitMovementRows(raw, 'lost').reduce((s, r) => s + r.units, 0),
    unit_movement_window: unitMovementWindow(),
  };
}

function transformPropertyRows(raw, kind /* rangeStart, rangeEnd unused */) {
  const rows = activeProperties(raw);  // active-only: drill-downs never list a hidden property
  const w = propertyWindows();
  const inGained = (d) => d && d >= w.gainedFrom && d <= w.gainedTo;
  const inLost   = (d) => d && d >= w.lostFrom   && d <= w.lostTo;
  return rows
    .filter(p => kind === 'gained' ? inGained(p.management_start_date) : inLost(p.management_end_date))
    .map((p, i) => ({
      id: p.property_id || i,
      property: p.property_name || '—',
      address:  p.property_address || '—',
      date:     kind === 'gained' ? p.management_start_date : p.management_end_date,
      portfolio: PORTFOLIO_KEY(p),
    }));
}

/* ── Trend builder ─────────────────────────────────────────────────────
 *
 * AppFolio's reports return current snapshots, not history. To draw trend
 * lines we make one report call per month in the requested window with
 * `as_of_date` set to each month's last day. The proxy can cache these
 * results — they don't change.
 */
// Trend history comes from OUR daily_snapshots (server-side), not from
// AppFolio's historical reports — AppFolio ignores `as_of_to` for delinquency,
// vacancy, and lease_expirations, so requesting historical dates would just
// return today's data N times. The cron writes one row per day; over time the
// trend chart fills in with real history.
async function loadHistorySnapshots(options = {}) {
  const reports = ['delinquency', 'unit_vacancy', 'renewal_offers', 'work_orders',
                   'lease_expirations', 'unit_turn_detail', 'tenant_tickler'];
  const base = (window.TINER_CONFIG.apiBase || '/api/appfolio').replace(/\/api\/appfolio$/, '');
  const out = {};
  // History responses can be multi-megabyte JSON documents. Read them one at
  // a time so the production server never has to materialize all reports at
  // once for one browser.
  for (const r of reports) {
    try {
      const res = await fetch(`${base}/api/history/${r}?days=400`, { signal: options.signal });
      if (!res.ok) { out[r] = []; continue; }
      const j = await res.json();
      out[r] = j.snapshots || [];
    } catch { out[r] = []; }
  }

  return out;  // { delinquency: [{date, results}], unit_vacancy: [...], ... }
}

// For each rolling month (oldest first → current), pick the LATEST snapshot
// whose date falls in that calendar month. Months with no snapshot get null.
// Bucketing uses YYYY-MM string keys to avoid timezone parsing issues — the
// snapshot_date is a calendar date, not an instant.
//
// Content dedupe (important!): AppFolio ignores `as_of_date` on most of the
// reports we snapshot (delinquency, unit_vacancy, lease_expirations,
// renewal_offers, tenant_tickler, unit_turn_detail). Any "historical"
// snapshot taken with a back-dated as_of_date will contain today's data
// verbatim, so the trend series ends up showing the same value in every
// month. To avoid that lie, we fingerprint each bucket and keep only the
// MOST RECENT occurrence of any given fingerprint — earlier duplicates are
// nulled out. The downstream gate (`history_months >= 2`) then correctly
// hides the trend chart until we accumulate truly distinct snapshots.
function pickMonthly(snapshots, monthCount) {
  const pad = (n) => String(n).padStart(2, '0');
  const now = new Date();
  const monthKey = (s) => (s.date || '').slice(0, 7);  // 'YYYY-MM'
  const buckets = [];
  for (let i = monthCount - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    const inMonth = snapshots.filter(s => monthKey(s) === key);
    buckets.push(inMonth.length ? inMonth[inMonth.length - 1] : null);
  }

  // Walk newest → oldest and null out any older bucket whose content matches
  // one we've already seen. Fingerprint = total row count + a stable digest
  // of the first/last/middle row keys. Cheap, deterministic, good enough to
  // catch AppFolio's "ignored as_of_date" duplicates.
  const fp = (snap) => {
    if (!snap || !snap.results) return null;
    const rs = snap.results;
    const sample = (r) => r ? Object.keys(r).slice(0, 6).map(k => `${k}=${r[k]}`).join('|') : '';
    return `${rs.length}::${sample(rs[0])}::${sample(rs[Math.floor(rs.length / 2)])}::${sample(rs[rs.length - 1])}`;
  };
  const seen = new Set();
  for (let i = buckets.length - 1; i >= 0; i--) {
    const f = fp(buckets[i]);
    if (!f) continue;
    if (seen.has(f)) buckets[i] = null;
    else seen.add(f);
  }
  return buckets;
}

// Compute trend series for a portfolio from real daily snapshots.
function computeTrendForPortfolio(history, propertyPortfolioIdx, portfolioId, hiddenPropertyIds) {
  const N = window.TINER_CONFIG.trendMonths;
  if (!history) return window.TINER_DATA.makeEmptyTrend(N);
  const cfg = window.TINER_CONFIG;
  // Same active-only guard as the snapshot view: hidden/closed properties must
  // never appear in trend series either (including the 'all' portfolio).
  const hidden = hiddenPropertyIds || new Set();
  const matches = (r) => {
    if (hidden.has(String(r.property_id))) return false;
    return portfolioId === 'all'
      || (propertyPortfolioIdx.get(r.property_id) || 'ungrouped') === portfolioId;
  };

  const mDelinq  = pickMonthly(history.delinquency   || [], N);
  const mVac     = pickMonthly(history.unit_vacancy  || [], N);
  const mTickler = pickMonthly(history.tenant_tickler || [], N);
  const mTurnD   = pickMonthly(history.unit_turn_detail || [], N);
  // NOTE: daily work_orders snapshots are intentionally taken with AppFolio's
  // default scope (5 open statuses only) so the historical series keeps one
  // consistent meaning. The live WO card requests a wider ACTIVE scope
  // (adds Waiting / Work Done) while hiding some statuses (see
  // HIDDEN_WO_STATUSES), so its total can differ from snapshot-derived
  // numbers — that difference is expected.
  const mWO      = pickMonthly(history.work_orders   || [], N);

  // Renewals trend — counts come from `last_lease_renewal` (the actual
  // effective date of each lease's most recent renewal). Source of truth is
  // the live tenant_directory report: it covers EVERY current tenant.
  // lease_expirations cannot be used here — it only returns leases expiring
  // in the next ~7 months (and ignores from_date/to_date), so a lease
  // renewed recently (new expiry ~12 months out) drops out of that report
  // and recent months undercount by ~90%. Offer-based counts undercount too
  // (renewals are often done outside the offer flow). Verified 2026-07-07:
  // tenant_directory Mar/Apr/Jun 2026 = 38/46/54 renewed leases vs
  // lease_expirations' 3/3/2.
  const tenantDirRows = history.tenant_directory_live;
  const latestLeaseSnap = (history.lease_expirations || []).slice().reverse().find(Boolean);
  const renewalSourceRows = Array.isArray(tenantDirRows) && tenantDirRows.length
    ? tenantDirRows
    : (latestLeaseSnap ? (latestLeaseSnap.results || []) : []);
  const leaseRows = renewalSourceRows.filter(matches);
  // Dedupe by lease so each lease counts once.
  const seenLease = new Set();
  const renewedLeases = [];
  for (const l of leaseRows) {
    if (!l.last_lease_renewal) continue;
    const key = l.occupancy_id || `${l.tenant_id || ''}|${l.unit_id || ''}|${l.last_lease_renewal}`;
    if (seenLease.has(key)) continue;
    seenLease.add(key);
    renewedLeases.push(l);
  }

  const pad = (n) => String(n).padStart(2, '0');
  const now = new Date();
  const monthKeys = [];
  for (let i = N - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    monthKeys.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`);
  }
  const renSeries = monthKeys.map((mk) => ({
    renewed: renewedLeases.filter(l => (l.last_lease_renewal || '').startsWith(mk)).length,
  }));

  // How many distinct months across all reports have any real snapshot data?
  // AppFolio doesn't expose historical point-in-time data for delinquency,
  // vacancy, etc — those trends can only be built from our own daily
  // snapshots. The UI hides those trend charts until we've accumulated at
  // least 2 months of history. Renewals are gated separately (see below)
  // since they come from a single snapshot's last_lease_renewal dates, not
  // from accumulated daily history.
  const allBuckets = [mDelinq, mVac, mTickler, mTurnD, mWO];
  const monthsWithData = new Set();
  allBuckets.forEach(buckets => buckets.forEach((b, idx) => { if (b) monthsWithData.add(idx); }));
  const historyMonths = monthsWithData.size;
  // Renewals have their own gate: show the per-month chart once at least 2
  // distinct months actually saw a renewal.
  const renewalHistoryMonths = renSeries.filter(r => r.renewed > 0).length;

  const filt = (snap) => snap ? (snap.results || []).filter(matches) : null;

  // Unit turns trend — prefer unit_turn_detail snapshots when present, fall
  // back to legacy work_orders rows for older history.
  const turnCompletedRows = (idx) => {
    const td = mTurnD[idx];
    if (td) {
      const rows = (td.results || []).filter(matches);
      return rows
        .filter(r => Number(r.total_days_to_complete) > 0)
        .map(r => ({ days: Number(r.total_days_to_complete) }));
    }
    const wo = mWO[idx];
    if (!wo) return null;
    const c = (wo.results || []).filter(matches)
      .filter(w => isUnitTurn(w) && isCompleted(w) && !isCanceled(w));
    return c.map(w => ({ days: DAYS_BETWEEN(w.created_at, w.completed_on || w.work_completed_on) }));
  };

  return {
    renewals: {
      renewed:     renSeries.map(r => r.renewed),
    },
    delinquency: {
      total:  mDelinq.map(s => (filt(s) || []).reduce((a, r) => a + Number(r.delinquent_rent || 0), 0)),
      d0_30:  mDelinq.map(s => (filt(s) || []).reduce((a, r) => a + Number(r['00_to30'] || 0), 0)),
      d30_60: mDelinq.map(s => (filt(s) || []).reduce((a, r) => a + Number(r['30_to60'] || 0), 0)),
      d60_90: mDelinq.map(s => (filt(s) || []).reduce((a, r) => a + Number(r['60_to90'] || 0), 0)),
      d90:    mDelinq.map(s => (filt(s) || []).reduce((a, r) => a + Number(r['90_plus'] || 0), 0)),
      baby:   mDelinq.map(s => (filt(s) || []).filter(r =>
        Number(r.delinquent_rent) > 0 &&
        Number(r.delinquent_rent) < cfg.thresholds.delinquencyBabyBalance
      ).length),
    },
    turns: {
      avg_days: mWO.map((_, idx) => {
        const c = turnCompletedRows(idx);
        if (!c || !c.length) return 0;
        return c.reduce((a, x) => a + x.days, 0) / c.length;
      }),
      completed: mWO.map((_, idx) => (turnCompletedRows(idx) || []).length),
      over_14:   mWO.map((_, idx) => (turnCompletedRows(idx) || []).filter(x =>
        x.days > cfg.thresholds.unitTurnDaysTarget
      ).length),
    },
    moveins: { completed: Array(N).fill(0) },
    vacancy: {
      occupancy: mVac.map(s => {
        const rows = filt(s);
        if (!rows || !rows.length) return 0;
        const rented = rows.filter(u => /Rented/i.test(u.unit_status || '')).length;
        return rows.length ? (rented / rows.length) * 100 : 0;
      }),
      unrented:  mVac.map(s => (filt(s) || []).filter(u => /Unrented/i.test(u.unit_status || '')).length),
    },
    history_months: historyMonths,
    renewal_history_months: renewalHistoryMonths,
  };
}

/* ── Main entry point ──────────────────────────────────────────────── */

/**
 * Phase 1: load everything ONCE, ignoring portfolio. The client filters by
 * portfolio after the fact via computeViewForPortfolio() — so switching the
 * portfolio dropdown is instant and never hits the network.
 * @param {string} rangeKey  a key from TINER_DATA.RANGES
 */
async function loadDashboard(rangeKey, options = {}) {
  const { from, to } = resolveRange(rangeKey);
  const reportParams = { from_date: from, to_date: to };

  // Renewals/lease-exp need a wider window than the toolbar range so the
  // KPI numbers reflect the full ~13-month renewal cycle, not just the last
  // 30 days (which would show ~0 offers for most ranges).
  const today = new Date();
  const isoDate = (d) => d.toISOString().slice(0, 10);
  const back13mo = new Date(today.getFullYear(), today.getMonth() - 12, 1);
  const fwd6mo   = new Date(today.getFullYear(), today.getMonth() + 6, 0);
  const renewalParams = { from_date: isoDate(back13mo), to_date: isoDate(fwd6mo) };

  const jobs = {
    delinquency:  () => fetchReport(ENDPOINTS.delinquency, reportParams, options),
    vacancy:      () => fetchReport(ENDPOINTS.unit_vacancy, reportParams, options),
    units:        () => fetchReport(ENDPOINTS.unit_directory, {}, options),
    leaseExp:     () => fetchReport(ENDPOINTS.lease_expirations, renewalParams, options),
    renewalOff:   () => fetchReport(ENDPOINTS.renewal_offers, renewalParams, options),
    tickler:      () => fetchReport(ENDPOINTS.tenant_tickler, {}, options),
    // tenant_directory: the only report with last_lease_renewal for EVERY
    // current tenant — feeds the renewal-rate card's Renewed counts. (Also
    // fetched in phase 2 for the trend card; server cache makes this cheap.)
    tenantDir:    () => fetchReport(ENDPOINTS.tenant_directory, {}, options),
    unitTurns:    () => fetchReport(ENDPOINTS.unit_turn_detail, {}, options),
    // Work orders: request every ACTIVE status explicitly — AppFolio's
    // default is only the 5 open codes (0,1,2,9,3). Codes 6/8/12 add
    // Waiting, Work Done, Ready to Bill. status_date=all disables the
    // report's default 3-month window so older active WOs aren't hidden.
    // Completed (4), Canceled (5), Completed No Need To Bill (7) stay
    // excluded — the card tracks work still in flight.
    workOrders:   () => fetchReport(ENDPOINTS.work_orders, {
      work_order_statuses: '0,1,2,9,3,6,8,12',
      status_date: 'all',
    }, options),
    // Closed work orders (Completed 4, Canceled 5, Completed No Need To
    // Bill 7). Deliberately uses the report's DEFAULT 3-month status-date
    // window — all-time closed is ~48k rows, far too heavy for the browser
    // and not operationally useful. The card labels this "last 3 months".
    workOrdersClosed: () => fetchReport(ENDPOINTS.work_orders, {
      work_order_statuses: '4,5,7',
    }, options),
    properties:   () => fetchReport(ENDPOINTS.property_directory, {}, options),
  };
  const raw = {};
  for (const [key, fetchJob] of Object.entries(jobs)) {
    try {
      raw[key] = await fetchJob();
    } catch (err) {
      throw new Error(`Failed to load ${key}: ${err?.message || err}`);
    }
  }

  // Non-rev exclusion (unit_directory `rentable` = "No"): drop non-rev units
  // from the unit base and fully non-rev properties from everything. The
  // audit list is built first so the excluded properties stay inspectable.
  const nonRev = buildNonRev(raw.units, raw.properties);
  raw.units = { results: (raw.units?.results || []).filter(u => !isNonRevUnit(u)) };
  raw.properties = {
    results: (raw.properties?.results || []).filter(p => !nonRev.propertyIds.has(String(p.property_id))),
  };

  const propertyPortfolioIdx = buildPropertyPortfolioIndex(raw.properties);
  const hiddenPropertyIds = buildHiddenPropertyIdSet(raw.properties);
  // Non-rev properties join the hidden set — one guard excludes them from all
  // property_id joins (delinquency, vacancy, renewals, turns, WOs, trends).
  for (const pid of nonRev.propertyIds) hiddenPropertyIds.add(pid);

  return {
    portfolios:    transformPortfolios(raw.properties),
    months:        rollingMonths(window.TINER_CONFIG.trendMonths),
    raw,
    propertyPortfolioIdx,
    hiddenPropertyIds,
    nonRev: { properties: nonRev.properties, unitCount: nonRev.unitCount },
    range:         { from, to },
    rawTrend:      null,  // filled in by phase 2
  };
}

// Phase 2: trends. Pulled from our daily_snapshots table — see comment above
// loadHistorySnapshots for why we don't fetch historical AppFolio reports.
async function loadDashboardTrends(options = {}) {
  try {
    // tenant_directory is fetched live (not from history snapshots): it is
    // the only report that carries last_lease_renewal for EVERY current
    // tenant. lease_expirations only lists leases expiring in the next ~7
    // months, so leases renewed recently (new expiry ~12 months out) vanish
    // from it and recent months read near-zero. See renewals trend below.
    const history = await loadHistorySnapshots(options);
    const tenantDir = await fetchReport(ENDPOINTS.tenant_directory, {}, options).catch((e) => {
        if (e && e.name === 'AbortError') throw e;
        console.warn('tenant_directory unavailable for renewals trend:', e);
        return null;
      });
    history.tenant_directory_live = Array.isArray(tenantDir)
      ? tenantDir
      : (tenantDir?.results || null);
    return history;
  } catch (e) {
    console.warn('Trend data unavailable:', e);
    return null;
  }
}

// Compute the {snapshot, rows} view for a given portfolio from the raw
// envelope. Pure, fast, runs on every portfolio change.
function computeViewForPortfolio(envelope, portfolioId) {
  const { raw, propertyPortfolioIdx, range } = envelope;
  if (!raw) {
    return {
      snapshot: window.TINER_DATA.EMPTY_SNAPSHOT,
      rows:     window.TINER_DATA.EMPTY_ROWS,
    };
  }
  // Any row belonging to a hidden property is dropped before portfolio matching,
  // so a non-active property can never leak into delinquency, vacancy, renewals,
  // turns, work orders, or move-ins (rows or their KPI totals).
  const hiddenPropertyIds = envelope.hiddenPropertyIds || buildHiddenPropertyIdSet(raw.properties);
  const matches = (r) => {
    if (hiddenPropertyIds.has(String(r.property_id))) return false;
    return portfolioId === 'all'
      || (propertyPortfolioIdx.get(r.property_id) || 'ungrouped') === portfolioId;
  };
  const filterResults = (raw) => ({ results: (raw?.results || []).filter(matches) });

  const fDelinq  = filterResults(raw.delinquency);
  const fVac     = filterResults(raw.vacancy);
  const fUnits   = filterResults(raw.units);
  const fLeases  = filterResults(raw.leaseExp);
  const fOffers  = filterResults(raw.renewalOff);
  const fTenantDir = filterResults(raw.tenantDir);
  const fTickler = filterResults(raw.tickler);
  const fTurns   = filterResults(raw.unitTurns);
  const fWorkOrders = filterResults(raw.workOrders);
  const fWorkOrdersClosed = filterResults(raw.workOrdersClosed);

  // Properties: active-only, then filter by PORTFOLIO_KEY since they don't have
  // a property_id join. activeProperties() drops any hidden property up front.
  const activeProps = activeProperties(raw.properties);
  const fProps = {
    results: portfolioId === 'all'
      ? activeProps
      : activeProps.filter(p => PORTFOLIO_KEY(p) === portfolioId),
  };

  // Non-rev audit rows: excluded from every metric above, but listed here so
  // the exclusion itself is inspectable. Filter by portfolio like the rest.
  const nonRevAll = envelope.nonRev?.properties || [];
  const nonRevProps = portfolioId === 'all'
    ? nonRevAll
    : nonRevAll.filter(r => r.portfolio === portfolioId);

  return {
    snapshot: {
      delinquency:  transformDelinquency(fDelinq),
      vacancy:      transformVacancy(fVac, fUnits, propertyPortfolioIdx),
      renewals:     transformRenewals(fLeases, fOffers, fTickler),
      renewalPct:   transformRenewalPct(fTenantDir, fOffers, range),
      turns:        transformUnitTurns(fTurns),
      workOrders:   transformWorkOrders(fWorkOrders, fWorkOrdersClosed),
      moveins:      transformMoveIns(fTickler),
      properties:   transformProperties(fProps, range.from, range.to),
      nonRev: {
        properties: nonRevProps.length,
        units: nonRevProps.reduce((s, r) => s + (Number(r.units) || 0), 0),
      },
    },
    rows: {
      delinquentTenants: transformDelinquentRows(fDelinq, propertyPortfolioIdx),
      vacantUnits:       transformVacantRows(fVac, propertyPortfolioIdx),
      unitTurns:         transformUnitTurnRows(fTurns, propertyPortfolioIdx),
      workOrders:        transformWorkOrderRows(fWorkOrders, propertyPortfolioIdx),
      workOrdersClosed:  transformWorkOrderRows(fWorkOrdersClosed, propertyPortfolioIdx),
      moveIns:           transformMoveInRows(fTickler, propertyPortfolioIdx),
      renewalsExpiring:  transformRenewalsExpiringRows(fLeases, propertyPortfolioIdx),
      renewalsNotice:    transformRenewalsNoticeRows(fLeases, propertyPortfolioIdx),
      propertiesGained:  transformPropertyRows(fProps, 'gained', range.from, range.to),
      propertiesLost:    transformPropertyRows(fProps, 'lost', range.from, range.to),
      unitsGained30:     unitMovementRows(fProps, 'gained'),
      unitsLost30:       unitMovementRows(fProps, 'lost'),
      allProperties:     transformAllPropertyRows(fProps),
      nonRevProperties:  nonRevProps,
    },
  };
}

window.TINER_API = {
  ENDPOINTS,
  fetchReport,
  resolveRange,
  rollingMonths,
  loadDashboard,
  loadDashboardTrends,
  computeViewForPortfolio,
  computeTrendForPortfolio,
  isActiveProperty,
  activeProperties,
  // Team Performance tab reuses the exact same exclusion rules the dashboard
  // applies (non-rev units/properties + inactive properties) so both tabs
  // always agree on which units count.
  isNonRevUnit,
  buildNonRev,
  buildHiddenPropertyIdSet,
};
