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
async function fetchReport(endpoint, params = {}) {
  const cfg = window.TINER_CONFIG;
  const qs = new URLSearchParams({
    paginate_results: 'false',
    ...params,
  });
  const url = `${cfg.apiBase}/${endpoint}?${qs.toString()}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'Accept': 'application/json' },
    credentials: 'include',
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`AppFolio ${endpoint} → ${res.status} ${res.statusText}${text ? ': ' + text.slice(0, 200) : ''}`);
  }
  return res.json();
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

/** Convert a UI range key (`'last_30'`, `'mtd'`, etc.) to {from, to} ISO dates. */
function resolveRange(rangeKey) {
  const today = new Date();
  const iso = (d) => d.toISOString().slice(0, 10);
  const back = (days) => { const d = new Date(today); d.setDate(d.getDate() - days); return d; };
  switch (rangeKey) {
    case 'last_7':  return { from: iso(back(7)),  to: iso(today) };
    case 'last_15': return { from: iso(back(15)), to: iso(today) };
    case 'last_30': return { from: iso(back(30)), to: iso(today) };
    case 'mtd':     return { from: iso(new Date(today.getFullYear(), today.getMonth(), 1)), to: iso(today) };
    case 'qtd':     return { from: iso(new Date(today.getFullYear(), Math.floor(today.getMonth()/3)*3, 1)), to: iso(today) };
    case 'ytd':     return { from: iso(new Date(today.getFullYear(), 0, 1)), to: iso(today) };
    default:        return { from: iso(back(30)), to: iso(today) };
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
//                      delinquent_subsidy_amount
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

function transformPortfolios(raw) {
  const rows = (raw?.results || []).filter(p => p.visibility !== 'Inactive');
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
  for (const p of (propertiesRaw?.results || [])) {
    idx.set(p.property_id, PORTFOLIO_KEY(p));
  }
  return idx;
}

// Delinquency — only Current + Notice tenants are "actively pursuing"
// delinquencies. Past / Future / Eviction tenants are excluded from the
// totals so the KPI reflects collectable balances.
const isPursuingStatus = (r) => /^(current|notice)$/i.test(String(r.tenant_status || '').trim());

function transformDelinquency(raw, prior) {
  const all = raw?.results || [];
  // Only include current+notice tenants with an actual delinquent balance.
  const rows = all.filter(r => isPursuingStatus(r) && Number(r.delinquent_rent || 0) > 0);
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
  // Match KPI scope: only current/notice tenants with a real balance, OR
  // anyone flagged in_collections (so the eviction drill remains complete).
  const rows = (raw?.results || []).filter(r => {
    const bal = Number(r.delinquent_rent || 0);
    const inEv = /yes|true|1/i.test(String(r.in_collections || ''));
    return inEv || (bal > 0 && /^(current|notice)$/i.test(String(r.tenant_status || '').trim()));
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
      unit: r.unit || '—',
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
      unit: r.unit || '—',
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

// Move-ins: completed_30d comes from tenant_tickler (event=Move-in within the
// last 30 days). All Aptly-driven timing metrics (avg_minutes, rushed, slow,
// between_2_24h) are placeholders until Aptly is wired in.
function transformMoveIns(ticklerRaw) {
  const today = new Date();
  const cutoff30 = new Date(today); cutoff30.setDate(cutoff30.getDate() - 30);
  const rows = (ticklerRaw?.results || []).filter(t => /^move.?in$/i.test(t.event || ''));
  const completed30d = rows.filter(t => {
    const d = t.move_in_date || t.occurred_date;
    if (!d) return false;
    const dt = new Date(d);
    return dt >= cutoff30 && dt <= today;
  }).length;
  return {
    completed_30d: completed30d,
    avg_minutes: null, rushed_count: null, slow_count: null,
    under_2h: null, between_2_24h: null, over_24h: null,
    coming_soon: true,
  };
}

function transformMoveInRows(/* raw */) {
  return [];
}

// Applications data will come from Aptly's API, not AppFolio.
function transformApplications(/* raw */) {
  return { total: 0, approved: 0, pending: 0, denied: 0, coming_soon: true };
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

function transformProperties(raw /* rangeStart, rangeEnd unused */) {
  const rows = raw?.results || [];
  const w = propertyWindows();
  const inGained = (d) => d && d >= w.gainedFrom && d <= w.gainedTo;
  const inLost   = (d) => d && d >= w.lostFrom   && d <= w.lostTo;
  return {
    gained: rows.filter(p => inGained(p.management_start_date)).length,
    lost:   rows.filter(p => inLost(p.management_end_date)).length,
    gained_window: { from: w.gainedFrom, to: w.gainedTo },
    lost_window:   { from: w.lostFrom,   to: w.lostTo },
  };
}

function transformPropertyRows(raw, kind /* rangeStart, rangeEnd unused */) {
  const rows = raw?.results || [];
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
async function loadHistorySnapshots() {
  const reports = ['delinquency', 'unit_vacancy', 'renewal_offers', 'work_orders',
                   'lease_expirations', 'unit_turn_detail', 'tenant_tickler'];
  const base = (window.TINER_CONFIG.apiBase || '/api/appfolio').replace(/\/api\/appfolio$/, '');
  const out = {};
  await Promise.all(reports.map(async (r) => {
    try {
      const res = await fetch(`${base}/api/history/${r}?days=400`);
      if (!res.ok) { out[r] = []; return; }
      const j = await res.json();
      out[r] = j.snapshots || [];
    } catch { out[r] = []; }
  }));

  // Renewals deserve real history. AppFolio's renewal_offers report DOES
  // honor from_date/to_date (unlike as_of_date), so we make one call per
  // rolling month with a monthly window. Each call returns the offers whose
  // renewal_sent_date falls in that month, with their CURRENT outcome —
  // which is exactly the "how did each cohort end up?" view we want.
  // The proxy caches by params_hash so refetches are free.
  try {
    out.renewal_offers = await fetchRenewalsMonthly(window.TINER_CONFIG.trendMonths);
  } catch (e) {
    console.warn('renewal_offers monthly fetch failed:', e);
  }

  return out;  // { delinquency: [{date, results}], unit_vacancy: [...], ... }
}

// Pull renewal_offers once per rolling month using from_date/to_date windows.
// Returns the same shape as loadHistorySnapshots entries: [{date, results}].
async function fetchRenewalsMonthly(monthCount) {
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const now = new Date();
  const windows = [];
  for (let i = monthCount - 1; i >= 0; i--) {
    const first = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const last  = new Date(now.getFullYear(), now.getMonth() - i + 1, 0);
    windows.push({ from: iso(first), to: iso(last) });
  }
  const results = await Promise.all(windows.map(async (w) => {
    try {
      const raw = await fetchReport(ENDPOINTS.renewal_offers,
        { from_date: w.from, to_date: w.to });
      return { date: w.to, results: raw?.results || [] };
    } catch (e) {
      console.warn(`renewal_offers ${w.from}..${w.to} failed:`, e);
      return { date: w.to, results: [] };
    }
  }));
  return results;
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
function computeTrendForPortfolio(history, propertyPortfolioIdx, portfolioId) {
  const N = window.TINER_CONFIG.trendMonths;
  if (!history) return window.TINER_DATA.makeEmptyTrend(N);
  const cfg = window.TINER_CONFIG;
  const matches = (r) => portfolioId === 'all'
    || (propertyPortfolioIdx.get(r.property_id) || 'ungrouped') === portfolioId;

  const mDelinq  = pickMonthly(history.delinquency   || [], N);
  const mVac     = pickMonthly(history.unit_vacancy  || [], N);
  const mOffers  = pickMonthly(history.renewal_offers || [], N);
  const mTickler = pickMonthly(history.tenant_tickler || [], N);
  const mTurnD   = pickMonthly(history.unit_turn_detail || [], N);
  const mWO      = pickMonthly(history.work_orders   || [], N);

  // How many distinct months across all reports have any real snapshot data?
  // AppFolio doesn't expose historical point-in-time data for delinquency,
  // vacancy, renewals, etc — those trends can only be built from our own
  // daily snapshots. So we report the count and the UI hides trend charts
  // until we've accumulated at least 2 months of history.
  const allBuckets = [mDelinq, mVac, mOffers, mTickler, mTurnD, mWO];
  const monthsWithData = new Set();
  allBuckets.forEach(buckets => buckets.forEach((b, idx) => { if (b) monthsWithData.add(idx); }));
  const historyMonths = monthsWithData.size;

  const filt = (snap) => snap ? (snap.results || []).filter(matches) : null;

  const renSeries = mOffers.map((snap, idx) => {
    const offers = filt(snap);
    if (!offers) return { expiring: 0, renewed: 0, notice: 0, outstanding: 0, rate: 0 };
    const dedup   = dedupeRenewalOffers(offers);
    const renewed = dedup.filter(o => /^renewed$/i.test(o.status || '')).length;
    const dnr     = dedup.filter(o => /did\s*not\s*renew/i.test(o.status || '')).length;
    const pending = dedup.filter(o => /pending/i.test(o.status || '')).length;
    const offered = dedup.length;
    // Notice given series — prefer the tenant_tickler snapshot for the same month.
    const ticklerSnap = mTickler[idx];
    const ticklerRows = ticklerSnap ? (ticklerSnap.results || []).filter(matches) : null;
    const noticeCount = ticklerRows
      ? ticklerRows.filter(t => /^notice$/i.test(t.event || '')).length
      : dnr;  // fall back to "Did Not Renew" until tickler history exists
    return {
      expiring: offered, renewed, notice: noticeCount, outstanding: pending,
      rate: offered ? (renewed / offered) * 100 : 0,
    };
  });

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
      expiring:    renSeries.map(r => r.expiring),
      renewed:     renSeries.map(r => r.renewed),
      notice:      renSeries.map(r => r.notice),
      outstanding: renSeries.map(r => r.outstanding),
      rate:        renSeries.map(r => r.rate),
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
    moveins: { avg_minutes: Array(N).fill(0), completed: Array(N).fill(0), rushed: Array(N).fill(0) },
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
  };
}

/* ── Main entry point ──────────────────────────────────────────────── */

/**
 * Phase 1: load everything ONCE, ignoring portfolio. The client filters by
 * portfolio after the fact via computeViewForPortfolio() — so switching the
 * portfolio dropdown is instant and never hits the network.
 * @param {string} rangeKey  a key from TINER_DATA.RANGES
 */
async function loadDashboard(rangeKey) {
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

  const raw = await fetchMany({
    delinquency:  fetchReport(ENDPOINTS.delinquency, reportParams),
    vacancy:      fetchReport(ENDPOINTS.unit_vacancy, reportParams),
    units:        fetchReport(ENDPOINTS.unit_directory, {}),
    leaseExp:     fetchReport(ENDPOINTS.lease_expirations, renewalParams),
    renewalOff:   fetchReport(ENDPOINTS.renewal_offers, renewalParams),
    tickler:      fetchReport(ENDPOINTS.tenant_tickler, {}),
    unitTurns:    fetchReport(ENDPOINTS.unit_turn_detail, {}),
    properties:   fetchReport(ENDPOINTS.property_directory, {}),
  });

  for (const [k, v] of Object.entries(raw)) {
    if (v instanceof Error) throw new Error(`Failed to load ${k}: ${v.message}`);
  }

  const propertyPortfolioIdx = buildPropertyPortfolioIndex(raw.properties);

  return {
    portfolios:    transformPortfolios(raw.properties),
    months:        rollingMonths(window.TINER_CONFIG.trendMonths),
    raw,
    propertyPortfolioIdx,
    range:         { from, to },
    rawTrend:      null,  // filled in by phase 2
  };
}

// Phase 2: trends. Pulled from our daily_snapshots table — see comment above
// loadHistorySnapshots for why we don't fetch historical AppFolio reports.
async function loadDashboardTrends() {
  try {
    return await loadHistorySnapshots();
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
  const matches = (r) => portfolioId === 'all'
    || (propertyPortfolioIdx.get(r.property_id) || 'ungrouped') === portfolioId;
  const filterResults = (raw) => ({ results: (raw?.results || []).filter(matches) });

  const fDelinq  = filterResults(raw.delinquency);
  const fVac     = filterResults(raw.vacancy);
  const fUnits   = filterResults(raw.units);
  const fLeases  = filterResults(raw.leaseExp);
  const fOffers  = filterResults(raw.renewalOff);
  const fTickler = filterResults(raw.tickler);
  const fTurns   = filterResults(raw.unitTurns);

  // Properties: filter by PORTFOLIO_KEY since they don't have property_id.
  const fProps = {
    results: portfolioId === 'all'
      ? (raw.properties?.results || [])
      : (raw.properties?.results || []).filter(p => PORTFOLIO_KEY(p) === portfolioId),
  };

  return {
    snapshot: {
      delinquency:  transformDelinquency(fDelinq),
      vacancy:      transformVacancy(fVac, fUnits, propertyPortfolioIdx),
      renewals:     transformRenewals(fLeases, fOffers, fTickler),
      turns:        transformUnitTurns(fTurns),
      moveins:      transformMoveIns(fTickler),
      applications: transformApplications(),
      properties:   transformProperties(fProps, range.from, range.to),
    },
    rows: {
      delinquentTenants: transformDelinquentRows(fDelinq, propertyPortfolioIdx),
      vacantUnits:       transformVacantRows(fVac, propertyPortfolioIdx),
      unitTurns:         transformUnitTurnRows(fTurns, propertyPortfolioIdx),
      moveIns:           transformMoveInRows(),
      renewalsExpiring:  transformRenewalsExpiringRows(fLeases, propertyPortfolioIdx),
      renewalsNotice:    transformRenewalsNoticeRows(fLeases, propertyPortfolioIdx),
      propertiesGained:  transformPropertyRows(fProps, 'gained', range.from, range.to),
      propertiesLost:    transformPropertyRows(fProps, 'lost', range.from, range.to),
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
};
