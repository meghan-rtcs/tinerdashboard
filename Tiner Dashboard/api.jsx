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

  // Unit turns (work orders tagged as "Unit Turn")
  work_orders:        'work_orders',            // we filter category = "Unit Turn"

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

function transformPortfolios(raw) {
  // AppFolio property_directory returns one row per property.
  // We group by `property_group_name` to get portfolios + unit counts.
  const rows = raw?.results || [];
  const byGroup = new Map();
  for (const r of rows) {
    const id = r.property_group_id || r.property_group_name || 'ungrouped';
    const label = r.property_group_name || 'Ungrouped';
    const units = Number(r.unit_count || r.units || 0);
    if (!byGroup.has(id)) byGroup.set(id, { id: String(id), label, units: 0 });
    byGroup.get(id).units += units;
  }
  const list = [...byGroup.values()].sort((a, b) => b.units - a.units);
  const total = list.reduce((s, p) => s + p.units, 0);
  return [{ id: 'all', label: 'All Portfolios', units: total }, ...list];
}

function transformDelinquency(raw, prior) {
  const rows = raw?.results || [];
  const sum = (rows, key) => rows.reduce((s, r) => s + Number(r[key] || 0), 0);
  const total_amount = sum(rows, 'total_balance');
  const cfg = window.TINER_CONFIG.thresholds;

  const babyRows = rows.filter(r => Number(r.total_balance) > 0 && Number(r.total_balance) < cfg.delinquencyBabyBalance);
  const largeRows = rows.filter(r => Number(r.total_balance) >= cfg.delinquencyLargeBalance);
  const evictionRows = rows.filter(r => /eviction/i.test(r.status || ''));
  const subsidyRows = rows.filter(r => Number(r.subsidy_balance || 0) > 0);

  return {
    total_tenants: rows.length,
    total_amount,
    prior_total_amount: Number(prior?.total_amount ?? total_amount),
    d0_30:  sum(rows, 'aging_0_30'),
    d30_60: sum(rows, 'aging_30_60'),
    d60_90: sum(rows, 'aging_60_90'),
    d90:    sum(rows, 'aging_over_90'),
    baby_count: babyRows.length,
    baby_amount: sum(babyRows, 'total_balance'),
    large_count: largeRows.length,
    large_amount: sum(largeRows, 'total_balance'),
    evictions_count: evictionRows.length,
    eviction_amount: sum(evictionRows, 'total_balance'),
    subsidy_amount: sum(subsidyRows, 'subsidy_balance'),
    net_pursuing: total_amount - sum(evictionRows, 'total_balance') - sum(subsidyRows, 'subsidy_balance'),
    resolved_mtd: Number(raw?.summary?.resolved_mtd || 0),
    paid_in_full_mtd: Number(raw?.summary?.paid_in_full_mtd || 0),
    payment_plan_mtd: Number(raw?.summary?.payment_plan_mtd || 0),
    partial_mtd: Number(raw?.summary?.partial_mtd || 0),
  };
}

function transformDelinquentRows(raw) {
  return (raw?.results || []).map((r, i) => ({
    id: r.tenant_id || i,
    name: r.tenant_name || r.name || '—',
    unit: r.unit_display_name || r.unit || '—',
    portfolio: String(r.property_group_id || r.property_group_name || 'ungrouped'),
    balance: Number(r.total_balance || 0),
    bucket_0_30:  Number(r.aging_0_30 || 0),
    bucket_30_60: Number(r.aging_30_60 || 0),
    bucket_60_90: Number(r.aging_60_90 || 0),
    bucket_90:    Number(r.aging_over_90 || 0),
    days: Number(r.days_delinquent || 0),
    status: r.status || 'Past Due',
    last_paid: r.last_payment_date || '—',
    resolution: r.resolution_status || 'Unresolved',
    subsidy_amount: Number(r.subsidy_balance || 0),
  }));
}

function transformVacancy(raw, directoryRaw) {
  const rows = raw?.results || [];
  const totalUnits = Number(directoryRaw?.summary?.total_units || directoryRaw?.results?.length || 0);
  const unrented = rows.filter(u => u.status !== 'Occupied').length;
  const ready = rows.filter(u => u.is_ready).length;
  const ready_30 = rows.filter(u => u.is_ready && Number(u.days_vacant) > 30).length;
  const unrented_60 = rows.filter(u => Number(u.days_vacant) > 60).length;
  const rented_vacant = rows.filter(u => u.is_leased && !u.is_occupied).length;
  const posted = rows.filter(u => u.posted_to_website).length;
  const readyRows = rows.filter(u => u.is_ready);
  const avgReady = readyRows.length ? readyRows.reduce((s, u) => s + Number(u.days_vacant || 0), 0) / readyRows.length : 0;

  return {
    total_units: totalUnits,
    unrented,
    ready,
    ready_30,
    unrented_60,
    avg_days_vacant_ready: avgReady,
    posted_to_website: posted,
    vacant_units: rows.length,
    rented_vacant,
    excluded_units: Number(raw?.summary?.excluded_units || 0),
    excluded_properties: Number(raw?.summary?.excluded_properties || 0),
  };
}

function transformVacantRows(raw) {
  return (raw?.results || []).map((u, i) => ({
    id: u.unit_id || i,
    unit: u.unit_display_name || u.unit_name || '—',
    portfolio: String(u.property_group_id || u.property_group_name || 'ungrouped'),
    status: u.display_status || u.status || 'Unrented',
    days: Number(u.days_vacant || 0),
    rent: Number(u.market_rent || u.listed_rent || 0),
    posted: !!u.posted_to_website,
    is_unrented: u.status !== 'Occupied',
    is_ready: !!u.is_ready,
    is_rented_vacant: !!(u.is_leased && !u.is_occupied),
    is_unrented_60: Number(u.days_vacant || 0) > 60,
    is_ready_30: !!u.is_ready && Number(u.days_vacant || 0) > 30,
  }));
}

function transformRenewals(expRaw, offerRaw) {
  const exp = expRaw?.results || [];
  const offers = offerRaw?.results || [];
  const renewed = offers.filter(o => /renew|accepted/i.test(o.status || '')).length;
  const notice = exp.filter(e => !!e.move_out_date).length;
  const m2m = exp.filter(e => /m2m|month/i.test(e.lease_type || '')).length;
  const outstanding = exp.length - renewed - notice;
  const rate = exp.length ? (renewed / exp.length) * 100 : 0;

  return {
    expiring: exp.length,
    renewed,
    notice_given: notice,
    outstanding: Math.max(0, outstanding),
    m2m_authorized: m2m,
    renewal_rate: rate,
    prior_renewal_rate: Number(offerRaw?.summary?.prior_renewal_rate ?? rate),
  };
}

function transformRenewalsExpiringRows(raw) {
  return (raw?.results || []).map((r, i) => ({
    id: r.lease_id || i,
    tenant: r.tenant_name || '—',
    unit: r.unit_display_name || '—',
    portfolio: String(r.property_group_id || r.property_group_name || 'ungrouped'),
    lease_to: r.lease_to || '—',
    move_out: r.move_out_date || null,
    intent: r.renewal_intent || (r.move_out_date ? 'Move-out' : 'Undecided'),
  }));
}

function transformRenewalsNoticeRows(raw) {
  return (raw?.results || [])
    .filter(r => !!r.move_out_date)
    .map((r, i) => ({
      id: r.lease_id || i,
      tenant: r.tenant_name || '—',
      unit: r.unit_display_name || '—',
      portfolio: String(r.property_group_id || r.property_group_name || 'ungrouped'),
      lease_to: r.lease_to || '—',
      move_out: r.move_out_date,
    }));
}

function transformUnitTurns(raw) {
  // Filter work_orders to those tagged as "Unit Turn".
  // Adjust the predicate if your tagging convention differs.
  const all = (raw?.results || []);
  const turns = all.filter(w => /unit\s*turn/i.test(w.category || w.work_order_type || ''));
  const completed = turns.filter(w => w.status === 'Completed');
  const active = turns.filter(w => w.status !== 'Completed');
  const target = window.TINER_CONFIG.thresholds.unitTurnDaysTarget;
  const avg = (arr, k) => arr.length ? arr.reduce((s, x) => s + Number(x[k] || 0), 0) / arr.length : 0;

  return {
    in_progress: active.length,
    avg_days_active: avg(active, 'days_open'),
    completed_30d: completed.length,
    avg_days_completed_30d: avg(completed, 'days_to_complete'),
    over_14_count: active.filter(w => Number(w.days_open || 0) > target).length,
    over_14_pct_completed: completed.length
      ? (completed.filter(w => Number(w.days_to_complete || 0) > target).length / completed.length) * 100
      : 0,
  };
}

function transformUnitTurnRows(raw) {
  const target = window.TINER_CONFIG.thresholds.unitTurnDaysTarget;
  return (raw?.results || [])
    .filter(w => /unit\s*turn/i.test(w.category || w.work_order_type || ''))
    .filter(w => w.status !== 'Completed')
    .map((w, i) => ({
      id: w.work_order_id || i,
      unit: w.unit_display_name || '—',
      portfolio: String(w.property_group_id || w.property_group_name || 'ungrouped'),
      started: w.opened_on || '—',
      days_active: Number(w.days_open || 0),
      status: w.status || 'In Progress',
      stage: w.current_step || w.subcategory || 'In Progress',
      flagged: Number(w.days_open || 0) > target,
      last_update: w.last_activity_at || '—',
    }));
}

function transformMoveIns(raw) {
  const rows = raw?.results || [];
  const cfg = window.TINER_CONFIG.thresholds;
  const completed = rows.filter(r => !!r.move_in_completed_at);
  const minutesFor = (r) => Math.max(
    0,
    (new Date(r.move_in_completed_at) - new Date(r.move_in_started_at)) / 60000
  );
  const durations = completed.map(minutesFor);
  const avg = durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : 0;
  return {
    completed_30d: completed.length,
    avg_minutes: avg,
    rushed_count: durations.filter(m => m < cfg.moveInRushedMinutes).length,
    slow_count: durations.filter(m => m > cfg.moveInSlowHours * 60).length,
    under_2h: durations.filter(m => m >= cfg.moveInRushedMinutes && m <= 120).length,
    between_2_24h: durations.filter(m => m > 120 && m <= cfg.moveInSlowHours * 60).length,
    over_24h: durations.filter(m => m > cfg.moveInSlowHours * 60).length,
  };
}

function transformMoveInRows(raw) {
  const cfg = window.TINER_CONFIG.thresholds;
  const fmtTime = (iso) => iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—';
  const fmtDate = (iso) => iso ? new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '—';

  return (raw?.results || [])
    .filter(r => !!r.move_in_started_at)
    .map((r, i) => {
      const minutes = r.move_in_completed_at
        ? Math.max(0, (new Date(r.move_in_completed_at) - new Date(r.move_in_started_at)) / 60000)
        : 0;
      let tone = 'good', status = 'Healthy';
      if (minutes < cfg.moveInRushedMinutes) { tone = 'fast'; status = 'Click-through?'; }
      else if (minutes > cfg.moveInSlowHours * 60) { tone = 'bad'; status = '> 24h delay'; }
      else if (minutes > 120) { tone = 'warn'; status = 'Slow'; }
      return {
        id: r.tenant_id || i,
        tenant: r.tenant_name || '—',
        unit: r.unit_display_name || '—',
        portfolio: String(r.property_group_id || r.property_group_name || 'ungrouped'),
        date: fmtDate(r.move_in_started_at),
        start: fmtTime(r.move_in_started_at),
        end:   fmtTime(r.move_in_completed_at),
        minutes,
        tone,
        status,
      };
    });
}

function transformApplications(raw) {
  const rows = raw?.results || [];
  return {
    total: rows.length,
    approved: rows.filter(a => /approved/i.test(a.status || '')).length,
    pending:  rows.filter(a => /pending|review/i.test(a.status || '')).length,
    denied:   rows.filter(a => /denied|rejected/i.test(a.status || '')).length,
  };
}

function transformProperties(raw, rangeStart, rangeEnd) {
  const rows = raw?.results || [];
  const gained = rows.filter(p => p.onboarded_at && p.onboarded_at >= rangeStart);
  const lost   = rows.filter(p => p.offboarded_at && p.offboarded_at >= rangeStart);
  return {
    gained: gained.length,
    lost: lost.length,
    ytd_start: rangeStart,
    ytd_end:   rangeEnd,
  };
}

function transformPropertyRows(raw, kind) {
  return (raw?.results || [])
    .filter(p => kind === 'gained' ? !!p.onboarded_at : !!p.offboarded_at)
    .map((p, i) => ({
      id: p.property_id || i,
      property: p.property_name || '—',
      address:  p.property_address || '—',
      date:     kind === 'gained' ? p.onboarded_at : p.offboarded_at,
      portfolio: String(p.property_group_id || p.property_group_name || 'ungrouped'),
    }));
}

/* ── Trend builder ─────────────────────────────────────────────────────
 *
 * AppFolio's reports return current snapshots, not history. To draw trend
 * lines we make one report call per month in the requested window with
 * `as_of_date` set to each month's last day. The proxy can cache these
 * results — they don't change.
 */
async function loadTrends(portfolioParam, months) {
  const monthEnds = [];
  const now = new Date();
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i + 1, 0); // last day of that month
    monthEnds.push(d.toISOString().slice(0, 10));
  }

  // For each month: fetch delinquency, vacancy, lease_expirations, work_orders, move-ins.
  // Then derive the series the dashboard plots.
  const monthly = await Promise.all(monthEnds.map(async (asOf) => {
    const [delinq, vac, leases, wo, mi] = await Promise.all([
      fetchReport(ENDPOINTS.delinquency,       { as_of_date: asOf, ...portfolioParam }).catch(() => null),
      fetchReport(ENDPOINTS.unit_vacancy,      { as_of_date: asOf, ...portfolioParam }).catch(() => null),
      fetchReport(ENDPOINTS.lease_expirations, { as_of_date: asOf, ...portfolioParam }).catch(() => null),
      fetchReport(ENDPOINTS.work_orders,       { as_of_date: asOf, ...portfolioParam }).catch(() => null),
      fetchReport(ENDPOINTS.move_in_workflow,  { as_of_date: asOf, ...portfolioParam }).catch(() => null),
    ]);
    return { asOf, delinq, vac, leases, wo, mi };
  }));

  const seriesD = (k) => monthly.map(m => Number(m.delinq?.summary?.[k] || 0));
  const renSeries = monthly.map(m => ({
    expiring: (m.leases?.results || []).length,
    renewed:  (m.leases?.results || []).filter(r => /renew/i.test(r.status || '')).length,
    notice:   (m.leases?.results || []).filter(r => !!r.move_out_date).length,
    outstanding: 0,
    rate: 0,
  })).map(r => {
    r.outstanding = Math.max(0, r.expiring - r.renewed - r.notice);
    r.rate = r.expiring ? (r.renewed / r.expiring) * 100 : 0;
    return r;
  });

  return {
    renewals: {
      expiring:    renSeries.map(r => r.expiring),
      renewed:     renSeries.map(r => r.renewed),
      notice:      renSeries.map(r => r.notice),
      outstanding: renSeries.map(r => r.outstanding),
      rate:        renSeries.map(r => r.rate),
    },
    delinquency: {
      total:  monthly.map(m => (m.delinq?.results || []).reduce((s, r) => s + Number(r.total_balance || 0), 0)),
      d0_30:  monthly.map(m => (m.delinq?.results || []).reduce((s, r) => s + Number(r.aging_0_30 || 0), 0)),
      d30_60: monthly.map(m => (m.delinq?.results || []).reduce((s, r) => s + Number(r.aging_30_60 || 0), 0)),
      d60_90: monthly.map(m => (m.delinq?.results || []).reduce((s, r) => s + Number(r.aging_60_90 || 0), 0)),
      d90:    monthly.map(m => (m.delinq?.results || []).reduce((s, r) => s + Number(r.aging_over_90 || 0), 0)),
      baby:   monthly.map(m => (m.delinq?.results || []).filter(r =>
        Number(r.total_balance) > 0 &&
        Number(r.total_balance) < window.TINER_CONFIG.thresholds.delinquencyBabyBalance
      ).length),
      resolved_mtd: seriesD('resolved_mtd'),
    },
    turns: {
      avg_days: monthly.map(m => {
        const c = (m.wo?.results || []).filter(w => /unit\s*turn/i.test(w.category || '') && w.status === 'Completed');
        return c.length ? c.reduce((s, x) => s + Number(x.days_to_complete || 0), 0) / c.length : 0;
      }),
      completed: monthly.map(m => (m.wo?.results || []).filter(w => /unit\s*turn/i.test(w.category || '') && w.status === 'Completed').length),
      over_14:   monthly.map(m => (m.wo?.results || []).filter(w =>
        /unit\s*turn/i.test(w.category || '') && Number(w.days_to_complete || 0) > window.TINER_CONFIG.thresholds.unitTurnDaysTarget
      ).length),
    },
    moveins: {
      avg_minutes: monthly.map(m => {
        const c = (m.mi?.results || []).filter(r => !!r.move_in_completed_at);
        if (!c.length) return 0;
        return c.reduce((s, r) => s + Math.max(0, (new Date(r.move_in_completed_at) - new Date(r.move_in_started_at))/60000), 0) / c.length;
      }),
      completed: monthly.map(m => (m.mi?.results || []).filter(r => !!r.move_in_completed_at).length),
      rushed:    monthly.map(m => (m.mi?.results || []).filter(r => {
        if (!r.move_in_completed_at) return false;
        const mins = (new Date(r.move_in_completed_at) - new Date(r.move_in_started_at))/60000;
        return mins < window.TINER_CONFIG.thresholds.moveInRushedMinutes;
      }).length),
    },
    vacancy: {
      occupancy: monthly.map(m => {
        const rows = m.vac?.results || [];
        if (!rows.length) return 0;
        const occ = rows.filter(u => u.status === 'Occupied').length;
        return (occ / rows.length) * 100;
      }),
      unrented:  monthly.map(m => (m.vac?.results || []).filter(u => u.status !== 'Occupied').length),
    },
  };
}

/* ── Main entry point ──────────────────────────────────────────────── */

/**
 * Load everything the dashboard needs.
 * @param {string} portfolioId  'all' or a property_group id
 * @param {string} rangeKey     a key from TINER_DATA.RANGES
 */
async function loadDashboard(portfolioId, rangeKey) {
  const { from, to } = resolveRange(rangeKey);
  const portfolioParam = portfolioId && portfolioId !== 'all'
    ? { property_group_id: portfolioId }
    : {};
  const reportParams = { from_date: from, to_date: to, ...portfolioParam };

  // Kick off everything in parallel.
  const raw = await fetchMany({
    portfolios:   fetchReport(ENDPOINTS.property_groups, {}),
    delinquency:  fetchReport(ENDPOINTS.delinquency, reportParams),
    vacancy:      fetchReport(ENDPOINTS.unit_vacancy, reportParams),
    units:        fetchReport(ENDPOINTS.unit_directory, portfolioParam),
    leaseExp:     fetchReport(ENDPOINTS.lease_expirations, reportParams),
    renewalOff:   fetchReport(ENDPOINTS.renewal_offers, reportParams),
    workOrders:   fetchReport(ENDPOINTS.work_orders, reportParams),
    moveIns:      fetchReport(ENDPOINTS.move_in_workflow, reportParams),
    applications: fetchReport(ENDPOINTS.rental_applications, reportParams),
    properties:   fetchReport(ENDPOINTS.property_directory, {}),
  });

  // Surface the first hard error.
  for (const [k, v] of Object.entries(raw)) {
    if (v instanceof Error) throw new Error(`Failed to load ${k}: ${v.message}`);
  }

  // Trends are expensive (N months × 5 reports); fetch separately and
  // tolerate failures — the page should still render today's snapshot.
  let trend = null;
  try {
    trend = await loadTrends(portfolioParam, window.TINER_CONFIG.trendMonths);
  } catch (e) {
    console.warn('Trend data unavailable:', e);
    trend = window.TINER_DATA.EMPTY_TREND;
  }

  return {
    portfolios: transformPortfolios(raw.portfolios),
    months:     rollingMonths(window.TINER_CONFIG.trendMonths),
    snapshot: {
      delinquency:  transformDelinquency(raw.delinquency),
      vacancy:      transformVacancy(raw.vacancy, raw.units),
      renewals:     transformRenewals(raw.leaseExp, raw.renewalOff),
      turns:        transformUnitTurns(raw.workOrders),
      moveins:      transformMoveIns(raw.moveIns),
      applications: transformApplications(raw.applications),
      properties:   transformProperties(raw.properties, from, to),
    },
    trend,
    rows: {
      delinquentTenants: transformDelinquentRows(raw.delinquency),
      vacantUnits:       transformVacantRows(raw.vacancy),
      unitTurns:         transformUnitTurnRows(raw.workOrders),
      moveIns:           transformMoveInRows(raw.moveIns),
      renewalsExpiring:  transformRenewalsExpiringRows(raw.leaseExp),
      renewalsNotice:    transformRenewalsNoticeRows(raw.leaseExp),
      propertiesGained:  transformPropertyRows(raw.properties, 'gained'),
      propertiesLost:    transformPropertyRows(raw.properties, 'lost'),
    },
  };
}

window.TINER_API = {
  ENDPOINTS,
  fetchReport,
  resolveRange,
  rollingMonths,
  loadDashboard,
};
