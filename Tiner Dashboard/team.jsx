/* Tiner Dashboard — Team Performance tab
 *
 * Quarterly bonus scoring for Executive Property Managers, filtered by
 * AppFolio property group. Gated behind its own password (server-verified,
 * token kept in sessionStorage). Snapshots of each quarter's scores are
 * upserted server-side so past quarters stay frozen and a trend builds out.
 *
 * HONESTY NOTES (each KPI states its data source + proxy in the UI):
 *  1. Delinquency  — % of occupied units NOT delinquent (delinquency report,
 *     same scope as the dashboard: current/notice tenants, 3-day move-in grace).
 *  2. Vacancy      — unrented units ÷ rentable units (unit_vacancy + unit_directory).
 *  3. Unit turns   — % of turns completed this quarter within 14 days
 *     (unit_turn_detail.total_days_to_complete).
 *  4. Renewals     — % of leases expiring in the next 60 days with a decided
 *     intent (renewed / move-out / MTM) in lease_expirations.
 */

/* eslint-disable */

const { useState: useStateT, useEffect: useEffectT, useMemo: useMemoT, useCallback: useCallbackT } = React;

const TEAM_CFG = {
  roleLabel: 'Executive Property Manager',
  tokenKey: 'tiner_team_token',
};

// EPM merit pay = 4% (or 5% when awarded by the owner) of quarterly fee
// revenue from these GL accounts — earned regardless of KPI results.
// KPI scores are an informational report card only.
// Income accounts: revenue = credits − debits. Expense accounts live on the
// PROPERTY's books (owner pays the fee), so from the management company's
// side revenue = debits − credits.
// EXCEPTION — 4120 late fees (kind 'debit'): tenants' late fees are credited
// to the property's books, then swept to Tiner as a debit. The company's
// take is the DEBIT side alone (credit − debit nets to ~$0). Verified against
// the Q2 2026 merit-pay spreadsheets — debit totals match to the penny.
// gl_account_id values come from AppFolio's chart_of_accounts (verified live
// 2026-07-13) and MUST match server warmCacheOnBoot's general_ledger shape.
const COMMISSION_CFG = {
  rate: 0.04,
  accounts: [
    { number: '4120', glId: 25,  label: 'Late fees',                  kind: 'debit'   },
    { number: '4020', glId: 23,  label: 'Leasing fees',               kind: 'income'  },
    { number: '6300', glId: 57,  label: 'Leasing fees',               kind: 'expense' },
    { number: '6310', glId: 106, label: 'Lease renewal fees',         kind: 'expense' },
    { number: '6090', glId: 114, label: 'Preferred-vendor discounts', kind: 'expense' },
  ],
};
const COMMISSION_GL_IDS = COMMISSION_CFG.accounts.map(a => a.glId).join(',');

/* ── Quarter helpers ─────────────────────────────────────────────────── */

function currentQuarter() {
  const now = new Date();
  const q = Math.floor(now.getMonth() / 3) + 1;
  return { year: now.getFullYear(), quarter: q };
}
function quarterRange() {
  const now = new Date();
  const q = Math.floor(now.getMonth() / 3);
  const iso = (d) => d.toISOString().slice(0, 10);
  return { from: iso(new Date(now.getFullYear(), q * 3, 1)), to: iso(now) };
}
function quarterLabel(y, q) { return `Q${q} ${y}`; }
// Full calendar range of any quarter, capped at today (UTC, same convention
// as quarterRange above).
function quarterRangeFor(y, q) {
  const pad = (n) => String(n).padStart(2, '0');
  const from = `${y}-${pad((q - 1) * 3 + 1)}-01`;
  const endMonth = q * 3;
  const lastDay = new Date(Date.UTC(y, endMonth, 0)).getUTCDate();
  let to = `${y}-${pad(endMonth)}-${pad(lastDay)}`;
  const today = new Date().toISOString().slice(0, 10);
  if (to > today) to = today;
  return { from, to };
}

/* ── Team API helpers ────────────────────────────────────────────────── */

function getTeamToken() { return sessionStorage.getItem(TEAM_CFG.tokenKey) || ''; }

async function teamFetch(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'X-Team-Token': getTeamToken(),
      ...(opts.headers || {}),
    },
    credentials: 'include',
  });
  if (res.status === 401) {
    sessionStorage.removeItem(TEAM_CFG.tokenKey);
    const err = new Error('unauthorized');
    err.unauthorized = true;
    throw err;
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `${path} → ${res.status}`);
  }
  return res.json();
}

/* ── KPI engine ──────────────────────────────────────────────────────── */

// 4-tier scoring. `dir` is 'gte' (higher is better) or 'lte' (lower is better).
// Percentage KPIs use relative distance from target; the count KPI (target 0)
// uses absolute steps (0→3, 1→2, 2→1, ≥3→0) since % of zero is undefined.
function scoreKpi(actual, target, dir, fmtKind) {
  if (actual == null) return null;               // no data → excluded from scoring
  if (fmtKind === 'count') {
    const over = Math.max(0, actual - target);
    return over === 0 ? 3 : over === 1 ? 2 : over === 2 ? 1 : 0;
  }
  const met = dir === 'gte' ? actual >= target : actual <= target;
  if (met) return 3;
  const rel = dir === 'gte'
    ? (target - actual) / Math.max(target, 1e-9)
    : (actual - target) / Math.max(target, 1e-9);
  if (rel <= 0.10) return 2;
  if (rel <= 0.20) return 1;
  return 0;
}

const TIER_FRACTION = { 3: 1, 2: 2 / 3, 1: 1 / 3, 0: 0 };
// Tiers (best → worst): Best / Better / Good / Missed → green / yellow / orange / red.
const TIER_LABEL = { 3: 'Best', 2: 'Better', 1: 'Good', 0: 'Missed' };
const TIER_COLOR = { 3: '#1e7d47', 2: '#c9a400', 1: '#d97a1f', 0: '#c0392b' };

// Static KPI metadata for rendering FROZEN snapshots (past quarters), whose
// stored payloads carry only {id, actual, score}. Must stay in sync
// with the KPI definitions in computeTeamKpis.
const KPI_META = {
  delinquency:   { label: 'Delinquency management',      targetLabel: '80–90%', fmtKind: 'pct' },
  vacancy:       { label: 'Vacancy rate',                targetLabel: '≤ 2%',  fmtKind: 'pct' },
  turns:         { label: 'Unit turns ≤ 14 days',        targetLabel: '100%',  fmtKind: 'pct' },
  renewals:      { label: 'Renewals decided on time',    targetLabel: '75–80%', fmtKind: 'pct' },
};
// KPIs removed from the job description — dropped from live scoring AND
// filtered out of frozen snapshots captured before the removal.
const RETIRED_KPI_IDS = new Set(['newTenancyWos']);

function fmtActual(v, kind) {
  if (v == null) return 'No data';
  if (kind === 'count') return String(v);
  return `${v.toFixed(1)}%`;
}

// Compute the 4 KPIs for one group id ('all' = every property group).
// opts.range overrides the quarter window; opts.retro = rebuilding a PAST
// quarter from historical records where the live source can't be back-dated
// (each KPI's retro branch documents its own reconstruction).
function computeTeamKpis(td, groupId, opts = {}) {
  const A = window.TINER_API;
  const retro = !!opts.retro;
  const hidden = td.hiddenPropertyIds;
  const groupSets = td.propertyGroupIdx;   // Map(pid → Set(groupId))
  const inGroup = (pid) => {
    const k = String(pid);
    if (hidden.has(k)) return false;
    if (groupId === 'all') return true;
    const s = groupSets.get(k);
    return !!s && s.has(groupId);
  };
  const rowsIn = (raw) => (raw?.results || []).filter(r => inGroup(r.property_id));

  const { from: qFrom, to: qTo } = opts.range || quarterRange();
  const kpis = [];

  const retroStub = (id, source) => ({
    ...KPI_META[id], id, source,
    desc: 'Point-in-time measure — AppFolio has no historical view, so it can\u2019t be rebuilt for past periods',
    actual: null, detail: null,
    target: 0, dir: 'gte',
  });

  /* 1 — Delinquency management
     Policy: score the quarter on END-OF-MONTH figures — the paid-on-time %
     at each month-end inside the quarter, averaged. AppFolio's API ignores
     every "as of" date param (verified 2026-07-15), so month-end figures
     come from OUR daily snapshot history (available since 2026-05-18).
     Months whose month-end has no snapshot within 7 days are honestly
     skipped; if no month-end exists yet (or at all), the live view falls
     back to today's figure and retro quarters show "no data". */
  {
    // Paid-on-time % from one set of report rows (live or snapshot), with
    // the move-in grace measured against the snapshot's own date.
    const delinqPct = (unitRows, vacRows, delinqRows, asOf) => {
      // Same non-revenue-unit exclusion as the live data path (rentable: No).
      const units = unitRows.filter(r => inGroup(r.property_id) && !window.TINER_API.isNonRevUnit(r));
      const vac = vacRows.filter(r => inGroup(r.property_id));
      const unrented = vac.filter(u => /Unrented/i.test(u.unit_status || '')).length;
      const rentedVac = vac.filter(u => /^vacant-rented$/i.test(String(u.unit_status || '').trim())).length;
      const occupied = Math.max(0, units.length - unrented - rentedVac);
      const grace = (() => { const d = new Date(asOf + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 3); return d.toISOString().slice(0, 10); })();
      const delinq = delinqRows.filter(r =>
        inGroup(r.property_id) &&
        /^(current|notice)$/i.test(String(r.tenant_status || '').trim()) &&
        Number(r.delinquent_rent || 0) > 0 &&
        !(String(r.move_in || '').slice(0, 10) > grace)
      );
      return { occupied, delinq, pct: occupied > 0 ? (1 - delinq.length / occupied) * 100 : null };
    };

    const today = new Date().toISOString().slice(0, 10);
    // qTo is already capped at today for the live quarter, so month-ends
    // that haven't closed yet are naturally excluded.
    const monthly = (td.monthEnds || [])
      .filter(me => me.monthEnd >= qFrom && me.monthEnd <= qTo)
      .map(me => ({ ...me, calc: delinqPct(me.units, me.vacancy, me.delinquency, me.snapshotDate) }))
      .filter(me => me.calc.pct != null);

    const base = {
      id: 'delinquency',
      label: 'Delinquency management',
      desc: 'Paid-on-time % (occupied units with no delinquent balance) at each month-end in the quarter, averaged — target range 80–90%',
      source: 'end-of-month snapshots of delinquency + unit_vacancy + unit_directory',
      target: 80, dir: 'gte', fmtKind: 'pct',
      targetLabel: '80–90%',
    };

    if (monthly.length > 0) {
      const actual = monthly.reduce((a, m) => a + m.calc.pct, 0) / monthly.length;
      const monthName = (iso) => new Date(iso + 'T00:00:00Z').toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
      const missing = [];
      for (let d = new Date(qFrom + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= qTo; d.setUTCMonth(d.getUTCMonth() + 1)) {
        const me = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
        if (me <= today && me <= qTo && !monthly.some(m => m.monthEnd === me)) missing.push(monthName(me));
      }
      kpis.push({
        ...base,
        actual,
        denomNote: `avg of ${monthly.length} month-end${monthly.length > 1 ? 's' : ''}${missing.length ? ` — no snapshot near end of ${missing.join(', ')}` : ''}`,
        detail: {
          note: `Paid-on-time % at each month-end in the quarter — the score is the average${missing.length ? ` (no snapshot within 7 days of end of ${missing.join(', ')})` : ''}`,
          columns: ['Month-end', 'Snapshot taken', 'Occupied', 'Delinquent', 'Paid on time'],
          rows: monthly.map(m => [
            m.monthEnd, m.snapshotDate, String(m.calc.occupied), String(m.calc.delinq.length), `${m.calc.pct.toFixed(1)}%`,
          ]),
        },
      });
    } else if (retro) {
      kpis.push({
        ...base,
        desc: td.monthEndsError
          ? 'Month-end snapshot history couldn\u2019t be loaded, so this quarter can\u2019t be scored — try refreshing'
          : 'No month-end snapshots exist for this period (snapshot history began 2026-05-18), so this quarter can\u2019t be scored honestly',
        actual: null, detail: null,
      });
    } else {
      // Live quarter before its first month-end: today's figure, clearly labeled.
      const live = delinqPct(rowsIn(td.units), rowsIn(td.vacancy), rowsIn(td.delinquency), today);
      // rowsIn already group-filters; delinqPct filters again harmlessly.
      const why = td.monthEndsError
        ? 'month-end snapshot history couldn\u2019t be loaded'
        : 'first month-end of the quarter hasn\u2019t closed yet';
      kpis.push({
        ...base,
        desc: base.desc + ` (${why} — showing today\u2019s figure)`,
        actual: live.pct,
        denomNote: `today\u2019s figure — ${why}`,
        detail: {
          note: `${live.delinq.length} delinquent of ${live.occupied} occupied units today`,
          columns: ['Tenant', 'Unit', 'Balance', 'Status'],
          rows: live.delinq.map(r => [r.name || '—', r.unit || '—', `$${Number(r.delinquent_rent || 0).toLocaleString()}`, r.tenant_status || '—']),
        },
      });
    }
  }

  /* 2 — Vacancy rate */
  if (retro) {
    // Past quarters are rebuilt from move dates: unit_turn_detail has every
    // move-out date, and tenant_directory has the next tenant's move-in.
    // A vacancy stint = move-out → next move-in (or still open today).
    const today = new Date().toISOString().slice(0, 10);
    const msPerDay = 24 * 60 * 60 * 1000;
    const daysBetween = (a, b) => Math.max(0, Math.round((Date.parse(b + 'T00:00:00') - Date.parse(a + 'T00:00:00')) / msPerDay));
    // unit_id → sorted move-in dates of current/notice tenants
    const moveInsByUnit = new Map();
    for (const t of (td.tenantDir?.results || [])) {
      const d = String(t.move_in || '').slice(0, 10);
      if (!d || !t.unit_id) continue;
      const k = String(t.unit_id);
      if (!moveInsByUnit.has(k)) moveInsByUnit.set(k, []);
      moveInsByUnit.get(k).push(d);
    }
    for (const v of moveInsByUnit.values()) v.sort();
    const stintFor = (r) => {
      const out = String(r.move_out_date || '').slice(0, 10);
      if (!out) return null;
      // >= : same-day turnover (move-in on the move-out date) counts as
      // re-leased with 0 days on market. Safe because tenant_directory only
      // lists current/notice tenants — the departing tenant isn't in it.
      const nextIn = (moveInsByUnit.get(String(r.unit_id)) || []).find(d => d >= out) || null;
      const end = nextIn || today;
      return { unit: r.unit || '—', unitId: String(r.unit_id), moveOut: out, moveIn: nextIn, days: daysBetween(out, end), open: !nextIn };
    };
    const inQuarter = (r) => {
      const out = String(r.move_out_date || '').slice(0, 10);
      return out >= qFrom && out <= qTo;
    };
    // Company-wide benchmark (hidden properties excluded, all groups).
    const companyStints = (td.unitTurns?.results || [])
      .filter(r => !td.hiddenPropertyIds.has(String(r.property_id)) && inQuarter(r))
      .map(stintFor).filter(Boolean);
    const companyAvg = companyStints.length
      ? companyStints.reduce((a, s) => a + s.days, 0) / companyStints.length
      : null;
    const stints = rowsIn(td.unitTurns).filter(inQuarter).map(stintFor).filter(Boolean);
    // Quarter-end vacancy RATE: prefer our own quarter-end snapshot (counts
    // every vacant unit, including never-occupied onboardings that have no
    // move-out record). Move-date reconstruction alone undercounts those, so
    // it's a clearly-labeled fallback.
    let actual = null;
    let rateNote = null;
    const qEndSnap = (td.monthEnds || []).find(me => me.monthEnd === qTo);
    if (qEndSnap) {
      const snapUnits = qEndSnap.units.filter(u => inGroup(u.property_id) && !window.TINER_API.isNonRevUnit(u));
      const snapUnrented = qEndSnap.vacancy.filter(u => inGroup(u.property_id) && /Unrented/i.test(u.unit_status || '')).length;
      actual = snapUnits.length > 0 ? (snapUnrented / snapUnits.length) * 100 : null;
      rateNote = `rate from our ${qEndSnap.snapshotDate} snapshot (${snapUnrented} unrented of ${snapUnits.length} rentable)`;
    } else {
      const unitCount = rowsIn(td.units).length;
      const vacantAtQEnd = new Set(
        rowsIn(td.unitTurns)
          .map(stintFor).filter(Boolean)
          .filter(s => s.moveOut <= qTo && (!s.moveIn || s.moveIn > qTo))
          .map(s => s.unitId)
      );
      actual = unitCount > 0 ? (vacantAtQEnd.size / unitCount) * 100 : null;
      rateNote = 'rate reconstructed from move dates — undercounts never-occupied units (no snapshot exists for this quarter end)';
    }
    kpis.push({
      id: 'vacancy',
      label: 'Vacancy rate',
      desc: 'Quarter-end vacancy rate; days on market rebuilt per move-out from move-out → next move-in dates',
      source: 'unit_turn_detail (move-outs) + tenant_directory (next move-ins)' + (qEndSnap ? ' + quarter-end snapshot' : ''),
      target: 2, dir: 'lte', fmtKind: 'pct',
      targetLabel: '≤ 2%',
      actual,
      denomNote: [rateNote, companyAvg != null ? `company avg ${companyAvg.toFixed(0)} days to re-lease for move-outs this quarter` : null]
        .filter(Boolean).join(' · '),
      detail: stints.length ? {
        note: `${stints.length} move-out${stints.length > 1 ? 's' : ''} in the quarter${companyAvg != null ? ` · company average ${companyAvg.toFixed(0)} days to re-lease` : ''} · still-vacant units are measured to today`,
        columns: ['Unit', 'Moved out', 'Next move-in', 'Days on market'],
        rows: stints
          .slice()
          .sort((a, b) => b.days - a.days)
          .map(s => [
            s.unit, s.moveOut, s.moveIn || 'still vacant',
            `${s.open ? '~' : ''}${s.days}${companyAvg != null && s.days > companyAvg ? ' ⚠ above avg' : ''}`,
          ]),
      } : { note: 'No move-outs recorded in this quarter', columns: [], rows: [] },
    });
  } else {
    const units = rowsIn(td.units);
    const vacRows = rowsIn(td.vacancy).filter(u => /Unrented/i.test(u.unit_status || ''));
    const actual = units.length > 0 ? (vacRows.length / units.length) * 100 : null;
    // Effective days on market. AppFolio's days_vacant counts from the last
    // move-out, so never-occupied units (new onboardings) show 0. Fall back to
    // our own snapshot history (first day we saw the unit Vacant-Unrented) or
    // the listing's available_on date — both honest lower bounds. Notice-
    // Unrented units (tenant still in place) legitimately have no days yet.
    const msPerDay = 24 * 60 * 60 * 1000;
    const daysSince = (iso) => {
      const d = Date.parse(iso + 'T00:00:00');
      return Number.isFinite(d) && d <= Date.now() ? Math.floor((Date.now() - d) / msPerDay) : null;
    };
    const effDays = (u) => {
      const reported = u.days_vacant == null ? null : Number(u.days_vacant);
      if (reported > 0) return { days: reported, est: false };
      if (!/^vacant-unrented$/i.test(String(u.unit_status || '').trim())) return { days: null, est: false };
      // Only estimate for never-occupied units — a unit WITH a past move-out
      // and days_vacant 0 just turned vacant today; 0 is honest for it.
      if (u.last_move_out) return { days: reported, est: false };
      const seen = td.vacFirstSeen && td.vacFirstSeen[String(u.unit_id)];
      const fromSeen = seen ? daysSince(seen) : null;
      const fromAvail = u.available_on ? daysSince(u.available_on) : null;
      const best = Math.max(fromSeen ?? -1, fromAvail ?? -1);
      if (best >= 0) return { days: best, est: true };
      return { days: reported, est: false };  // genuinely 0 (or null)
    };
    // Company-wide (all groups, hidden excluded) average days on market —
    // the benchmark each property is measured against per policy.
    const companyVac = (td.vacancy?.results || [])
      .filter(u => !td.hiddenPropertyIds.has(String(u.property_id)) && /Unrented/i.test(u.unit_status || ''))
      .map(u => effDays(u).days)
      .filter(d => d != null);
    const companyAvg = companyVac.length
      ? companyVac.reduce((a, d) => a + d, 0) / companyVac.length
      : null;
    const overAvg = companyAvg != null
      ? vacRows.filter(u => { const d = effDays(u).days; return d != null && d > companyAvg; }).length
      : null;
    kpis.push({
      id: 'vacancy',
      label: 'Vacancy rate',
      desc: 'Unrented units ÷ rentable units — target below 2%; each property leased at or below the company average days on market',
      source: 'unit_vacancy + unit_directory',
      target: 2, dir: 'lte', fmtKind: 'pct',
      targetLabel: '≤ 2%',
      actual,
      denomNote: companyAvg != null
        ? `company avg ${companyAvg.toFixed(0)} days on market${overAvg ? ` — ${overAvg} unit${overAvg > 1 ? 's' : ''} above it` : ' — no units above it'}`
        : undefined,
      detail: {
        note: `${vacRows.length} unrented of ${units.length} rentable units${companyAvg != null ? ` · company average ${companyAvg.toFixed(0)} days on market — units above it are the ones to act on (weekly Owner Tally review kicks in at 45 days)` : ''} · ~ = estimated for never-occupied units (AppFolio reports 0) from our vacancy history / listing date`,
        columns: ['Unit', 'Status', 'Days vacant', 'Rent ready'],
        rows: vacRows
          .slice()
          .sort((a, b) => (effDays(b).days ?? -1) - (effDays(a).days ?? -1))
          .map(u => {
            const e = effDays(u);
            return [
              u.unit_name || u.unit || u.unit_address || '—', u.unit_status || '—',
              e.days == null ? '—' : `${e.est ? '~' : ''}${e.days}${companyAvg != null && e.days > companyAvg ? ' ⚠ above avg' : ''}`,
              u.rent_ready || '—',
            ];
          }),
      },
    });
  }

  /* 3 — Unit turn speed */
  {
    const turns = rowsIn(td.unitTurns).filter(r => {
      if (!r.turn_end_date) return false;
      const d = String(r.turn_end_date).slice(0, 10);
      return d >= qFrom && d <= qTo;
    });
    const within = turns.filter(r => Number(r.total_days_to_complete || 0) <= 14);
    const actual = turns.length > 0 ? (within.length / turns.length) * 100 : null;
    kpis.push({
      id: 'turns',
      label: 'Unit turns ≤ 14 days',
      desc: '% of turns completed this quarter within 14 days',
      source: 'unit_turn_detail',
      target: 100, dir: 'gte', fmtKind: 'pct',
      targetLabel: '100%',
      actual,
      detail: {
        note: `${within.length} of ${turns.length} turns completed ≤ 14 days in this period`,
        columns: ['Unit', 'Move-out', 'Completed', 'Days'],
        rows: turns
          .slice()
          .sort((a, b) => Number(b.total_days_to_complete || 0) - Number(a.total_days_to_complete || 0))
          .map(r => [r.unit || r.property || '—', r.move_out_date || '—', r.turn_end_date || '—', String(r.total_days_to_complete || 0)]),
      },
    });
  }

  /* 4 — Lease renewals decided before expiration */
  if (retro) {
    // Rebuilt from tenant_directory lease dates, per policy: a lease that
    // expired in the quarter is scored by whether its renewal was decided
    // before expiration.
    //  - Renewed: existing tenant (move_in < lease_from) whose current lease
    //    STARTS in the quarter — the renewal start marks the old expiry.
    //    On time when last_lease_renewal (decision date) <= renewal start.
    //  - Holdover: current lease ENDED in the quarter and no newer lease
    //    exists — expired with no decision (counted against the score).
    //  - Tenants who moved out after expiring are no longer in the directory
    //    and can't be counted (noted in the drilldown).
    const todayIso = new Date().toISOString().slice(0, 10);
    const dirRows = rowsIn(td.tenantDir);
    const renewals = dirRows.filter(r => {
      const from = String(r.lease_from || '').slice(0, 10);
      const movedIn = String(r.move_in || '').slice(0, 10);
      return from >= qFrom && from <= qTo && movedIn && movedIn < from;
    });
    const holdovers = dirRows.filter(r => {
      const to = String(r.lease_to || '').slice(0, 10);
      const from = String(r.lease_from || '').slice(0, 10);
      return to >= qFrom && to <= qTo && to < todayIso && from && from <= to;
    });
    const onTime = renewals.filter(r => {
      const dec = String(r.last_lease_renewal || '').slice(0, 10);
      const from = String(r.lease_from || '').slice(0, 10);
      return dec && dec <= from;
    });
    const late = renewals.filter(r => !onTime.includes(r));
    const denom = renewals.length + holdovers.length;
    const actual = denom > 0 ? (onTime.length / denom) * 100 : null;
    kpis.push({
      id: 'renewals',
      label: 'Renewals decided on time',
      desc: '% of leases expiring in the quarter renewed before expiration — rebuilt from tenant lease dates (renewal start = old expiry; holdovers count as undecided) — target range 75–80%',
      source: 'tenant_directory (lease_from / lease_to / last_lease_renewal)',
      target: 75, dir: 'gte', fmtKind: 'pct',
      targetLabel: '75–80%',
      actual,
      denomNote: denom > 0
        ? `${onTime.length} on time of ${renewals.length} renewal${renewals.length === 1 ? '' : 's'} + ${holdovers.length} holdover${holdovers.length === 1 ? '' : 's'}`
        : 'no lease expirations reconstructable for this period',
      detail: denom > 0 ? {
        note: `${onTime.length} renewed on time · ${late.length} renewed late · ${holdovers.length} expired with no new lease (holdover) — tenants who moved out after expiring aren\u2019t in the directory and can\u2019t be counted`,
        columns: ['Tenant', 'Unit', 'Old lease expired', 'Decision date', 'Outcome'],
        rows: [
          ...late.map(r => [r.tenant || '—', r.unit || '—', String(r.lease_from || '').slice(0, 10), String(r.last_lease_renewal || '').slice(0, 10) || '—', 'Renewed late']),
          ...holdovers.map(r => [r.tenant || '—', r.unit || '—', String(r.lease_to || '').slice(0, 10), '—', 'Holdover — no decision']),
        ],
      } : null,
    });
  } else {
    const today = new Date().toISOString().slice(0, 10);
    const in60 = (() => { const d = new Date(); d.setDate(d.getDate() + 60); return d.toISOString().slice(0, 10); })();
    // Leases already renewed get a new expiry ~12 months out and naturally
    // leave this window, so the denominator is "leases still expiring soon".
    // Decided = renewal action underway: Renewed, Pending (offer sent), or
    // Notice Given / move-out scheduled. "Not Eligible" leases are excluded
    // from the denominator entirely. MTM leases have no expiry date and never
    // enter this window (already a decided state).
    const expiring = rowsIn(td.leaseExp).filter(r => {
      const d = String(r.lease_expires || '').slice(0, 10);
      return d && d >= today && d <= in60 && !/not\s*eligible/i.test(String(r.status || ''));
    });
    const isDecided = (r) => !!r.move_out
      || /renewed|pending|notice/i.test(String(r.status || ''));
    const decided = expiring.filter(isDecided);
    const actual = expiring.length > 0 ? (decided.length / expiring.length) * 100 : null;
    kpis.push({
      id: 'renewals',
      label: 'Renewals decided on time',
      desc: '% of leases expiring in the next 60 days with renewal action underway (renewed, offer pending, or notice given) — target range 75–80%',
      source: 'lease_expirations',
      target: 75, dir: 'gte', fmtKind: 'pct',
      targetLabel: '75–80%',
      actual,
      detail: {
        note: `${decided.length} decided of ${expiring.length} leases expiring in the next 60 days — undecided listed below`,
        columns: ['Tenant', 'Unit', 'Lease expires', 'Status'],
        rows: expiring.filter(r => !isDecided(r)).map(r => [r.tenant_name || '—', r.unit || '—', String(r.lease_expires || '').slice(0, 10), r.status || 'Undecided']),
      },
    });
  }

  // Report-card scoring (0–3 per KPI). earned/possible are score POINTS —
  // the bonus itself is the 4% commission, computed separately.
  let earned = 0, possible = 0;
  for (const k of kpis) {
    k.score = scoreKpi(k.actual, k.target, k.dir, k.fmtKind);
    if (k.score != null) { earned += k.score; possible += 3; }
  }
  return { kpis, earned, possible, scorePct: possible > 0 ? (earned / possible) * 100 : null };
}

// Merit incentive for one group over a posted-date range, from the GL rows
// of the configured fee accounts. Returns per-category totals for the
// breakdown. `rate` defaults to 4%; the owner can raise a group's quarter
// to 5% to recognize exceptional performance (stored server-side).
function computeCommission(td, groupId, range, rate) {
  const hidden = td.hiddenPropertyIds;
  const groupSets = td.propertyGroupIdx;
  const inGroup = (pid) => {
    const k = String(pid);
    if (hidden && hidden.has(k)) return false;
    if (groupId === 'all') return true;
    const set = groupSets && groupSets.get(k);
    return !!(set && set.has(String(groupId)));
  };
  const acctByNumber = new Map(COMMISSION_CFG.accounts.map(a => [a.number, a]));
  const byLabel = new Map();
  let feeTotal = 0;
  for (const r of (td.generalLedger?.results || [])) {
    const d = String(r.post_date || '').slice(0, 10);
    if (!d || d < range.from || d > range.to) continue;
    if (!inGroup(r.property_id)) continue;
    const num = String(r.account_number || String(r.account_name || '').split(' - ')[0]).trim();
    const acct = acctByNumber.get(num);
    if (!acct) continue;
    const debit = parseFloat(r.debit || 0) || 0;
    const credit = parseFloat(r.credit || 0) || 0;
    const rev = acct.kind === 'income' ? credit - debit
      : acct.kind === 'debit' ? debit
      : debit - credit;
    byLabel.set(acct.label, (byLabel.get(acct.label) || 0) + rev);
    feeTotal += rev;
  }
  const categories = [...new Set(COMMISSION_CFG.accounts.map(a => a.label))]
    .map(label => ({ label, amount: byLabel.get(label) || 0 }));
  const r = rate || COMMISSION_CFG.rate;
  return { feeTotal, rate: r, commission: feeTotal * r, categories };
}

// KPI summary for the report card: how many scoreable KPIs fully hit their
// target (score 3 = Best). Informational only — merit pay is NOT gated on
// KPIs; the EPM earns the incentive on portfolio revenue regardless.
function kpiHits(kpis) {
  const eligible = (kpis || []).filter(k => k.score != null);
  const hits = eligible.filter(k => k.score === 3).length;
  return { hits, eligible: eligible.length };
}

/* ── Data hook ───────────────────────────────────────────────────────── */

function useTeamData(unlocked, dashboardRaw) {
  const [state, setState] = useStateT({ loading: false, error: null, td: null });

  const load = useCallbackT(async () => {
    if (!unlocked) return;
    setState(s => ({ ...s, loading: true, error: null }));
    try {
      const A = window.TINER_API;
      const now = new Date();
      const ledgerJobs = [];
      for (let year = now.getUTCFullYear() - 1; year <= now.getUTCFullYear(); year++) {
        const lastQuarter = year === now.getUTCFullYear()
          ? Math.floor(now.getUTCMonth() / 3) + 1
          : 4;
        for (let quarter = 1; quarter <= lastQuarter; quarter++) {
          const startMonth = (quarter - 1) * 3;
          const from = `${year}-${String(startMonth + 1).padStart(2, '0')}-01`;
          const toDate = new Date(Date.UTC(year, startMonth + 3, 0));
          const to = toDate.toISOString().slice(0, 10);
          ledgerJobs.push(() => A.fetchReport('general_ledger', {
            posted_on_from: from,
            posted_on_to: to,
            gl_account_ids: COMMISSION_GL_IDS,
          }));
        }
      }
      // lease_expirations ignores from/to and returns ~7 months out — fetch plain.
      const raw = await (async () => {
        // Read the cached reports sequentially. Starting all of these large
        // JSONB reads together can exceed the production VM's heap even when
        // every response is already cached.
        const jobs = {
          groups:      () => A.fetchReport('property_group_directory', {}),
          ...(!dashboardRaw?.units ? { units: () => A.fetchReport('unit_directory', {}) } : {}),
          ...(!dashboardRaw?.properties ? { properties: () => A.fetchReport('property_directory', {}) } : {}),
          ...(!dashboardRaw?.vacancy ? { vacancy: () => A.fetchReport('unit_vacancy', {}) } : {}),
          ...(!dashboardRaw?.delinquency ? { delinquency: () => A.fetchReport('delinquency', {}) } : {}),
          ...(!dashboardRaw?.unitTurns ? { unitTurns: () => A.fetchReport('unit_turn_detail', {}) } : {}),
          ...(!dashboardRaw?.leaseExp ? { leaseExp: () => A.fetchReport('lease_expirations', {}) } : {}),
          // tenant_directory: lease + move-in dates for every current/notice
          // tenant — the source for rebuilding past quarters' renewals.
          ...(!dashboardRaw?.tenantDir ? { tenantDir: () => A.fetchReport('tenant_directory', {}) } : {}),
          // Fetch the fee ledger in quarter-sized windows. A single 20-month
          // payload can exhaust the production server while parsing JSON.
        };
        // Reuse report objects already loaded by the main Dashboard. These are
        // the same AppFolio sources and do not need another server round trip.
        const out = dashboardRaw ? {
          units: dashboardRaw.units,
          properties: dashboardRaw.properties,
          vacancy: dashboardRaw.vacancy,
          delinquency: dashboardRaw.delinquency,
          unitTurns: dashboardRaw.unitTurns,
          leaseExp: dashboardRaw.leaseExp,
          tenantDir: dashboardRaw.tenantDir,
        } : {};
        for (const [key, fetchJob] of Object.entries(jobs)) {
          try {
            out[key] = await fetchJob();
          } catch (err) {
            throw new Error(`Failed to load ${key}: ${err?.message || err}`);
          }
        }
        out.generalLedgerParts = [];
        for (const fetchLedgerPart of ledgerJobs) {
          out.generalLedgerParts.push(await fetchLedgerPart());
        }
        out.generalLedger = {
          results: (out.generalLedgerParts || []).flatMap(part => part?.results || []),
        };
        delete out.generalLedgerParts;
        return out;
      })();

      const A2 = window.TINER_API;
      // Same exclusions as the dashboard: non-rev units/properties + inactive.
      const nonRev = A2.buildNonRev(raw.units, raw.properties);
      raw.units = { results: (raw.units?.results || []).filter(u => !A2.isNonRevUnit(u)) };
      const activeProps = { results: (raw.properties?.results || []).filter(p => !nonRev.propertyIds.has(String(p.property_id))) };
      const hiddenPropertyIds = A2.buildHiddenPropertyIdSet(activeProps);
      for (const pid of nonRev.propertyIds) hiddenPropertyIds.add(pid);

      // property_id → Set(group ids); plus the group list for the pills.
      const propertyGroupIdx = new Map();
      const groupsById = new Map();
      for (const r of (raw.groups?.results || [])) {
        const gid = String(r.property_group_id ?? r.group_id ?? '');
        const gname = r.property_group_name || r.property_group || r.name || `Group ${gid}`;
        const pid = String(r.property_id ?? '');
        if (!gid || !pid) continue;
        if (!groupsById.has(gid)) groupsById.set(gid, { id: gid, label: gname, propertyIds: new Set() });
        groupsById.get(gid).propertyIds.add(pid);
        if (!propertyGroupIdx.has(pid)) propertyGroupIdx.set(pid, new Set());
        propertyGroupIdx.get(pid).add(gid);
      }
      const groups = [...groupsById.values()]
        .map(g => ({ ...g, units: (raw.units.results || []).filter(u => g.propertyIds.has(String(u.property_id)) && !hiddenPropertyIds.has(String(u.property_id))).length }))
        .sort((a, b) => a.label.localeCompare(b.label));

      // Month-end snapshot packages for the delinquency KPI (from our own
      // daily snapshot history — AppFolio has no historical "as of" API).
      // Non-fatal if it fails: the KPI falls back to today's live figure.
      let monthEnds = [];
      let monthEndsError = null;
      try {
        const me = await teamFetch('/api/team/month-ends');
        monthEnds = me.monthEnds || [];
      } catch (err) {
        monthEndsError = err.message || String(err);
        console.warn('[team] month-end snapshots unavailable:', monthEndsError);
      }

      // First-seen-vacant dates: honest days-on-market fallback for units
      // AppFolio reports as 0 days (never-occupied / newly onboarded units).
      let vacFirstSeen = {};
      try {
        const fs = await teamFetch('/api/team/vacancy-first-seen');
        vacFirstSeen = fs.firstSeen || {};
      } catch (err) {
        console.warn('[team] vacancy first-seen unavailable:', err.message || err);
      }

      // Merit-rate overrides (4% default, 5% for exceptional quarters).
      // Map key: `${groupId}|${year}|${quarter}` → rate. Non-fatal.
      const meritRates = new Map();
      try {
        const mr = await teamFetch('/api/team/merit-rates');
        for (const x of (mr.rates || [])) meritRates.set(`${x.groupId}|${x.year}|${x.quarter}`, x.rate);
      } catch (err) {
        console.warn('[team] merit rates unavailable:', err.message || err);
      }

      setState({
        loading: false, error: null,
        td: { ...raw, monthEnds, monthEndsError, vacFirstSeen, meritRates, hiddenPropertyIds, propertyGroupIdx, groups, loadedAt: new Date() },
      });
    } catch (err) {
      console.error('[team] load failed:', err);
      setState(s => ({ ...s, loading: false, error: err.message || String(err) }));
    }
  }, [unlocked, dashboardRaw]);

  useEffectT(() => { load(); }, [load]);
  return { ...state, refresh: load };
}

/* ── UI pieces ───────────────────────────────────────────────────────── */

// The Team Performance tab has its own shared password (separate from
// dashboard sign-in); a correct password yields a short-lived team token.
function TeamGate({ onUnlock }) {
  const [pw, setPw] = useStateT('');
  const [err, setErr] = useStateT(null);
  const [busy, setBusy] = useStateT(false);
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      const res = await fetch('/api/team/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ password: pw }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Incorrect password.');
      sessionStorage.setItem(TEAM_CFG.tokenKey, body.token);
      onUnlock();
    } catch (e2) {
      setErr(e2.message);
      setBusy(false);
    }
  };
  return (
    <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 60 }}>
      <form onSubmit={submit} style={{
        background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14,
        padding: '32px 30px', width: '100%', maxWidth: 380, boxShadow: '0 10px 40px rgba(0,0,0,.05)', textAlign: 'center',
      }}>
        <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 6 }}>Team Performance</div>
        <div style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 16 }}>
          Enter the Team Performance password to continue.
        </div>
        <input
          type="password" value={pw} onChange={(e) => setPw(e.target.value)}
          placeholder="Password" autoFocus
          style={{
            width: '100%', boxSizing: 'border-box', padding: '10px 12px', fontSize: 14,
            border: '1px solid var(--border)', borderRadius: 8, marginBottom: 12,
          }}
        />
        {err && <div style={{ color: 'var(--bad, #9c1d22)', fontSize: 13, marginBottom: 12 }}>{err}</div>}
        <button type="submit" disabled={busy || !pw} style={{
          width: '100%', padding: '10px 12px', fontSize: 14, fontWeight: 600,
          background: 'var(--maroon, #7a1f2b)', color: '#fff', border: 'none', borderRadius: 8,
          cursor: busy ? 'default' : 'pointer', opacity: busy || !pw ? 0.7 : 1,
        }}>{busy ? 'Checking…' : 'Unlock'}</button>
      </form>
    </div>
  );
}

function ScoreRing({ pct }) {
  const r = 52, c = 2 * Math.PI * r;
  const v = pct == null ? 0 : Math.max(0, Math.min(100, pct));
  const col = pct == null ? 'var(--border)' : v >= 90 ? TIER_COLOR[3] : v >= 60 ? TIER_COLOR[2] : v >= 30 ? TIER_COLOR[1] : TIER_COLOR[0];
  return (
    <svg width="130" height="130" viewBox="0 0 130 130">
      <circle cx="65" cy="65" r={r} fill="none" stroke="var(--surface-alt, #f0efec)" strokeWidth="12"/>
      <circle cx="65" cy="65" r={r} fill="none" stroke={col} strokeWidth="12" strokeLinecap="round"
        strokeDasharray={`${(v / 100) * c} ${c}`} transform="rotate(-90 65 65)"/>
      <text x="65" y="62" textAnchor="middle" style={{ fontSize: 24, fontWeight: 700, fill: 'var(--text)' }}>
        {pct == null ? '—' : `${Math.round(v)}%`}
      </text>
      <text x="65" y="82" textAnchor="middle" style={{ fontSize: 10, fill: 'var(--text-muted)', letterSpacing: '0.08em' }}>
        SCORE
      </text>
    </svg>
  );
}

function TierBadge({ score }) {
  if (score == null) {
    return <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', background: 'var(--surface-alt, #f0efec)', borderRadius: 20, padding: '3px 10px' }}>No data</span>;
  }
  return (
    <span style={{ fontSize: 11, fontWeight: 700, color: '#fff', background: TIER_COLOR[score], borderRadius: 20, padding: '3px 10px', whiteSpace: 'nowrap' }}>
      {TIER_LABEL[score]}
    </span>
  );
}

function TeamDrillModal({ kpi, onClose }) {
  if (!kpi) return null;
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 90, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--surface, #fff)', borderRadius: 14, maxWidth: 760, width: '100%', maxHeight: '80vh', overflow: 'auto', padding: '22px 24px', boxShadow: '0 20px 60px rgba(0,0,0,0.2)' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 16 }}>{kpi.label}</div>
            <div style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 2 }}>{kpi.detail.note}</div>
            <div style={{ color: 'var(--text-muted)', fontSize: 11, marginTop: 4 }}>Source: {kpi.source}</div>
          </div>
          <button className="toolbar-btn" onClick={onClose}>Close</button>
        </div>
        {kpi.detail.rows.length === 0 ? (
          <div style={{ padding: '30px 0', textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>Nothing to show — no records behind this number.</div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 16, fontSize: 13 }}>
            <thead>
              <tr>
                {kpi.detail.columns.map(c => (
                  <th key={c} style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--border)', color: 'var(--text-muted)', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {kpi.detail.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((cell, j) => (
                    <td key={j} style={{ padding: '7px 8px', borderBottom: '1px solid var(--border)' }}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function QuarterTrend({ snapshots, groupId }) {
  const pts = (snapshots || []).map(s => {
    const g = s.payload?.groups?.[groupId];
    if (!g) return { label: quarterLabel(s.year, s.quarter), pct: null };
    // Recompute without retired KPIs so old snapshots match the quarter views.
    const live = (g.kpis || []).filter(k => !RETIRED_KPI_IDS.has(k.id));
    const earned = live.reduce((a, k) => a + (k.score != null ? k.score : 0), 0);
    const possible = live.filter(k => k.score != null).length * 3;
    return { label: quarterLabel(s.year, s.quarter), pct: possible > 0 ? (earned / possible) * 100 : null };
  }).filter(p => p.pct != null);
  if (pts.length === 0) {
    return <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Trend builds as quarters are captured — this quarter is the first data point.</div>;
  }
  const max = 100;
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 14, height: 90 }}>
      {pts.slice(-8).map((p, i) => (
        <div key={i} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
          <div style={{ fontSize: 11, fontWeight: 600 }}>{Math.round(p.pct)}%</div>
          <div style={{ width: 34, height: Math.max(4, (p.pct / max) * 60), background: 'var(--tiner-red, #9c1d22)', borderRadius: 4, opacity: 0.85 }}/>
          <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{p.label}</div>
        </div>
      ))}
    </div>
  );
}

/* ── Main tab component ──────────────────────────────────────────────── */

function TeamPerformance({ dashboardRaw, staff }) {
  // A staff session is already unlocked. Everyone else still uses the team token.
  const [unlocked, setUnlocked] = useStateT(() => !!staff || !!getTeamToken());
  useEffectT(() => { if (staff) setUnlocked(true); }, [staff]);
  const [groupId, setGroupId] = useStateT('all');
  const [period, setPeriod] = useStateT('q' + currentQuarter().quarter);
  const [drill, setDrill] = useStateT(null);
  const [snapshots, setSnapshots] = useStateT(null);
  // Merit-rate changes made this session (groupId|year|quarter → rate),
  // layered over the server-stored map so toggles reflect instantly.
  const [rateEdits, setRateEdits] = useStateT(() => new Map());
  // Canonical quarter comes back from the server (America/Los_Angeles) with
  // each snapshot upsert; the client-local value is only the initial guess.
  const [serverQuarter, setServerQuarter] = useStateT(null);
  const { loading, error, td, refresh } = useTeamData(unlocked, dashboardRaw);

  const { year, quarter } = serverQuarter || currentQuarter();

  // Results for the selected group + the full per-group payload for snapshots.
  const result = useMemoT(() => (td ? computeTeamKpis(td, groupId) : null), [td, groupId]);
  const allPayload = useMemoT(() => {
    if (!td) return null;
    const groups = {};
    for (const g of [{ id: 'all', label: 'All groups' }, ...td.groups]) {
      const r = computeTeamKpis(td, g.id);
      groups[g.id] = {
        label: g.label,
        earned: Math.round(r.earned * 100) / 100,
        possible: r.possible,
        kpis: r.kpis.map(k => ({ id: k.id, actual: k.actual == null ? null : Math.round(k.actual * 100) / 100, score: k.score })),
      };
    }
    return { computed_at: new Date().toISOString(), scoring: 'points', role: TEAM_CFG.roleLabel, groups };
  }, [td]);

  // Upsert this quarter's snapshot + pull the trend whenever fresh data lands.
  useEffectT(() => {
    if (!unlocked || !allPayload) return;
    let cancelled = false;
    (async () => {
      try {
        const posted = await teamFetch('/api/team/snapshot', { method: 'POST', body: JSON.stringify({ payload: allPayload }) });
        const r = await teamFetch('/api/team/snapshots');
        if (!cancelled) {
          if (posted && posted.year) setServerQuarter({ year: posted.year, quarter: posted.quarter });
          setSnapshots(r.snapshots || []);
        }
      } catch (e) {
        if (e.unauthorized) { if (!cancelled && !staff) setUnlocked(false); return; }
        console.warn('[team] snapshot sync failed:', e.message);
      }
    })();
    return () => { cancelled = true; };
  }, [unlocked, allPayload, staff]);

  if (!staff && !unlocked) return <TeamGate onUnlock={() => setUnlocked(true)}/>;

  const groupObj = groupId === 'all' ? { label: 'All groups' } : (td?.groups.find(g => g.id === groupId) || { label: '—' });
  const money = (v) => v == null ? '—' : `$${v.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;

  // ── Period view model ──────────────────────────────────────────────
  // MERIT PAY is the EPM's incentive on the actual revenue their portfolio
  // generated — 4% (or 5% when the owner awards it for exceptional
  // performance) of the four qualifying fee categories, computed straight
  // from the general ledger for the viewed period. It is earned regardless
  // of KPI results. KPIs are a separate performance report card:
  // current quarter = live; past quarters of this year = snapshot if
  // captured, else rebuilt from records. Last year = merit pay only
  // (KPI history doesn't reach back).
  const periodNum = /^q[1-4]$/.test(period) ? Number(period.slice(1)) : null;
  const snapGroup = (y, q) => {
    const s = (snapshots || []).find(x => x.year === y && x.quarter === q);
    return s?.payload?.groups?.[groupId] || null;
  };
  // Merit-rate override lookup: server-stored map, layered with any change
  // made in this session (rateEdits) so the UI updates instantly.
  const rateFor = (y, q) => {
    const key = `${groupId}|${y}|${q}`;
    if (rateEdits.has(key)) return rateEdits.get(key);
    return (td?.meritRates && td.meritRates.get(key)) || COMMISSION_CFG.rate;
  };
  const saveRate = async (y, q, rate) => {
    const key = `${groupId}|${y}|${q}`;
    const prev = rateFor(y, q);
    setRateEdits(m => new Map(m).set(key, rate));
    try {
      await teamFetch('/api/team/merit-rate', { method: 'PUT', body: JSON.stringify({ groupId, year: y, quarter: q, rate }) });
    } catch (e) {
      setRateEdits(m => new Map(m).set(key, prev));
      alert('Could not save merit rate: ' + (e.message || e));
    }
  };
  const commissionFor = (y, q) => td ? computeCommission(td, groupId, quarterRangeFor(y, q), rateFor(y, q)) : null;
  // KPI report card for one quarter of THIS year →
  // {source, earned, possible, scorePct, kpis} (earned/possible = score points).
  const quarterView = (q) => {
    if (q === quarter) {
      return result ? { source: 'live', ...result } : null;
    }
    if (q > quarter) return null;   // hasn't started yet
    const g = snapGroup(year, q);
    if (g) {
      // Retired KPIs (removed from the job description) are dropped from
      // frozen snapshots too — earned/possible are recomputed without them.
      const live = (g.kpis || []).filter(k => !RETIRED_KPI_IDS.has(k.id));
      const kpis = live.map(k => ({ ...(KPI_META[k.id] || { label: k.id }), ...k, detail: null }));
      const earned = live.reduce((a, k) => a + (k.score != null ? k.score : 0), 0);
      const possible = live.filter(k => k.score != null).length * 3;
      return {
        source: 'snapshot', earned, possible,
        scorePct: possible > 0 ? (earned / possible) * 100 : null, kpis,
      };
    }
    if (!td) return null;
    const r = computeTeamKpis(td, groupId, { retro: true, range: quarterRangeFor(year, q) });
    return { source: 'retro', ...r };
  };
  const view = (() => {
    if (periodNum != null) {
      if (periodNum > quarter) {
        return { mode: 'empty', label: quarterLabel(year, periodNum), reason: 'future' };
      }
      const qv = quarterView(periodNum);
      if (!qv) return null;
      const label = periodNum === quarter
        ? `${quarterLabel(year, quarter)} (current)`
        : qv.source === 'snapshot' ? quarterLabel(year, periodNum)
        : `${quarterLabel(year, periodNum)} (KPIs rebuilt from records)`;
      const commission = commissionFor(year, periodNum);
      const gate = kpiHits(qv.kpis);
      return {
        mode: qv.source === 'live' ? 'live' : qv.source === 'retro' ? 'retro' : 'quarter',
        label, scorePct: qv.scorePct, kpis: qv.kpis,
        commission, gate,
        rateQuarter: { year, quarter: periodNum },
        bonus: commission ? commission.commission : null,
      };
    }
    // Year views: merit pay per quarter from the ledger (each quarter uses
    // its own stored rate); KPI scores only exist for this year.
    const Y = period === 'lastyear' ? year - 1 : year;
    const lastQ = Y === year ? quarter : 4;
    const rows = [];
    for (let q = 1; q <= lastQ; q++) {
      const com = commissionFor(Y, q);
      const qv = Y === year ? quarterView(q) : null;
      const gate = qv ? kpiHits(qv.kpis) : { hits: 0, eligible: 0 };
      rows.push({
        quarter: q, source: qv ? qv.source : null,
        scorePct: qv ? qv.scorePct : null,
        commission: com, gate,
        bonus: com ? com.commission : null,
      });
    }
    const totalCommission = rows.reduce((a, r) => a + (r.commission?.commission || 0), 0);
    const totalFees = rows.reduce((a, r) => a + (r.commission?.feeTotal || 0), 0);
    const catTotals = new Map();
    for (const r of rows) for (const c of (r.commission?.categories || [])) {
      catTotals.set(c.label, (catTotals.get(c.label) || 0) + c.amount);
    }
    const scored = rows.filter(r => r.scorePct != null);
    return {
      mode: 'year', label: `Full year ${Y}`, quarters: rows,
      scorePct: scored.length ? scored.reduce((a, r) => a + r.scorePct, 0) / scored.length : null,
      gate: { hits: rows.reduce((a, r) => a + r.gate.hits, 0), eligible: rows.reduce((a, r) => a + r.gate.eligible, 0) },
      bonus: totalCommission,
      commission: {
        commission: totalCommission, feeTotal: totalFees,
        categories: [...catTotals.entries()].map(([label, amount]) => ({ label, amount })),
      },
    };
  })();

  return (
    <React.Fragment>
      <div className="page-title-row">
        <div>
          <h1 className="page-title">Team Performance — {view ? view.label : quarterLabel(year, quarter)}</h1>
          <p className="page-sub">
            {TEAM_CFG.roleLabel} · merit pay = 4% of quarterly fee revenue (late fees, leasing fees, renewal fees, preferred-vendor discounts), earned on portfolio revenue regardless of KPI results · 5% can be awarded for exceptional performance
          </p>
        </div>
        <div className="toolbar">
          <button className="toolbar-btn" onClick={refresh}>Refresh</button>
          <button className="toolbar-btn" onClick={() => { sessionStorage.removeItem(TEAM_CFG.tokenKey); if (!staff) setUnlocked(false); }}>Lock</button>
        </div>
      </div>

      {error && (
        <div className="hygiene-banner" style={{ borderColor: 'var(--bad)', background: 'rgba(156,29,34,0.04)' }}>
          <div>
            <div className="h-title">Could not load team data</div>
            <div className="h-body">{error}</div>
          </div>
          <button className="toolbar-btn" onClick={refresh} style={{ marginLeft: 'auto' }}>Retry</button>
        </div>
      )}

      {!td ? (
        <div style={{ padding: '60px 0', textAlign: 'center', color: 'var(--text-muted)' }}>
          {loading ? 'Loading team data from AppFolio…' : 'No data.'}
        </div>
      ) : (
        <React.Fragment>
          {/* Filters */}
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, margin: '14px 0 18px' }}>
            <label htmlFor="team-group-select" style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
              Property group
            </label>
            <select
              id="team-group-select"
              value={groupId}
              onChange={(e) => setGroupId(e.target.value)}
              style={{
                border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)',
                borderRadius: 8, padding: '7px 10px', fontSize: 13, fontWeight: 600, cursor: 'pointer', maxWidth: 320,
              }}
            >
              {[{ id: 'all', label: 'All groups', units: null }, ...td.groups].map(g => (
                <option key={g.id} value={g.id}>
                  {g.label}{g.units != null ? ` (${g.units} units)` : ''}
                </option>
              ))}
            </select>
            <label htmlFor="team-period-select" style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginLeft: 8 }}>
              Period
            </label>
            <select
              id="team-period-select"
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
              style={{
                border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)',
                borderRadius: 8, padding: '7px 10px', fontSize: 13, fontWeight: 600, cursor: 'pointer',
              }}
            >
              {[1, 2, 3, 4].map(q => (
                <option key={q} value={'q' + q}>
                  Q{q} {year}{q === quarter ? ' (current)' : ''}
                </option>
              ))}
              <option value="year">Full year {year}</option>
              <option value="lastyear">Full year {year - 1}</option>
            </select>
          </div>

          {view?.mode === 'empty' ? (
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, padding: '48px 24px', textAlign: 'center', color: 'var(--text-muted)', marginBottom: 18 }}>
              <div style={{ fontWeight: 600, fontSize: 15, color: 'var(--text)' }}>
                {view.reason === 'future' ? `${view.label} hasn't started yet` : `No data available for ${view.label}`}
              </div>
              <div style={{ fontSize: 13, marginTop: 6 }}>
                {view.reason === 'future'
                  ? 'Scores will start accumulating as soon as the quarter begins.'
                  : 'AppFolio\u2019s reports don\u2019t reach back far enough to rebuild this period — turn history starts mid-2025 and past move-ins can\u2019t be tied to it reliably.'}
              </div>
            </div>
          ) : (
            <React.Fragment>
              {/* Score + bonus + trend row */}
              <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr 1.2fr', gap: 18, alignItems: 'center', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, padding: '18px 22px', marginBottom: 18 }}>
                <ScoreRing pct={view?.scorePct}/>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
                    {view?.mode === 'live' ? 'Quarter-to-date merit pay' : view?.mode === 'year' ? 'Year total merit pay' : 'Quarter merit pay'} · {groupObj.label}
                  </div>
                  <div style={{ fontSize: 30, fontWeight: 800, marginTop: 4 }}>
                    {view?.bonus != null ? `$${view.bonus.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}
                    <span style={{ fontSize: 15, fontWeight: 500, color: 'var(--text-muted)' }}>
                      {view?.mode === 'year'
                        ? <React.Fragment> = each quarter's rate × its fee revenue</React.Fragment>
                        : <React.Fragment> = {view?.commission ? `${(view.commission.rate * 100).toFixed(0)}%` : '—'} of {money(view?.commission?.feeTotal)} in fees</React.Fragment>}
                    </span>
                  </div>
                  {view?.rateQuarter && groupId !== 'all' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Merit rate</span>
                      {[0.04, 0.05].map(r => (
                        <button
                          key={r}
                          onClick={() => saveRate(view.rateQuarter.year, view.rateQuarter.quarter, r)}
                          style={{
                            border: '1px solid var(--border)', borderRadius: 20, padding: '3px 12px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer',
                            background: view?.commission?.rate === r ? 'var(--accent, #1e7d47)' : 'var(--surface)',
                            color: view?.commission?.rate === r ? '#fff' : 'var(--text)',
                          }}
                        >
                          {(r * 100).toFixed(0)}%
                        </button>
                      ))}
                      {view?.commission?.rate === 0.05 && (
                        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>exceptional-performance award for this quarter</span>
                      )}
                    </div>
                  )}
                  {view?.rateQuarter && groupId === 'all' && (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6 }}>
                      Select a specific property group to set its merit rate (4% or 5%).
                    </div>
                  )}
                  {view?.commission && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 16px', marginTop: 8, fontSize: 13 }}>
                      {view.commission.categories.map(c => (
                        <span key={c.label} style={{ whiteSpace: 'nowrap' }}>
                          <span style={{ color: 'var(--text-muted)' }}>{c.label}:</span>{' '}
                          <strong>{money(c.amount)}</strong>
                        </span>
                      ))}
                    </div>
                  )}
                  <div style={{ fontSize: 13.5, color: 'var(--text-muted)', marginTop: 8 }}>
                    <span>Merit pay is earned on portfolio revenue regardless of KPI results. The scores below show where targets were hit (<span style={{ fontSize: 11.5, fontWeight: 700, color: '#fff', background: TIER_COLOR[3], borderRadius: 20, padding: '2px 9px' }}>{TIER_LABEL[3]}</span>), exceeded expectations, or left room to earn more{view?.gate ? ` — ${view.gate.hits} of ${view.gate.eligible} targets fully hit` : ''}.</span>
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 8 }}>Quarterly trend</div>
                  <QuarterTrend snapshots={snapshots} groupId={groupId}/>
                </div>
              </div>

              {view?.mode === 'year' ? (
                /* Quarter breakdown table */
                <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden', marginBottom: 18 }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
                    <thead>
                      <tr style={{ background: 'var(--surface-alt, #faf9f7)' }}>
                        {['Quarter', 'Merit pay', 'Rate', 'Fee revenue', 'Targets hit'].map(h => (
                          <th key={h} style={{ textAlign: h === 'Quarter' ? 'left' : 'right', padding: '10px 16px', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'var(--text-muted)', borderBottom: '1px solid var(--border)' }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {view.quarters.map(r => {
                        const tag = r.source === 'live' ? ' (current, still moving)' : r.source === 'retro' ? ' (KPIs rebuilt from records)' : '';
                        return (
                          <tr key={r.quarter}>
                            <td style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', fontWeight: 600 }}>
                              Q{r.quarter}{tag}
                            </td>
                            <td style={{ padding: '12px 16px', textAlign: 'right', borderBottom: '1px solid var(--border)', fontWeight: 700 }}>
                              {r.bonus != null ? `$${r.bonus.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}
                            </td>
                            <td style={{ padding: '12px 16px', textAlign: 'right', borderBottom: '1px solid var(--border)' }}>
                              {r.commission ? `${(r.commission.rate * 100).toFixed(0)}%` : '—'}
                            </td>
                            <td style={{ padding: '12px 16px', textAlign: 'right', borderBottom: '1px solid var(--border)' }}>{money(r.commission?.feeTotal)}</td>
                            <td style={{ padding: '12px 16px', textAlign: 'right', borderBottom: '1px solid var(--border)' }}>{r.gate.eligible ? `${r.gate.hits} of ${r.gate.eligible}` : '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                /* KPI table */
                <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden', marginBottom: 18 }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
                    <thead>
                      <tr style={{ background: 'var(--surface-alt, #faf9f7)' }}>
                        {['KPI', 'Target', 'Actual', 'Score'].map(h => (
                          <th key={h} style={{ textAlign: h === 'KPI' ? 'left' : 'right', padding: '10px 16px', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'var(--text-muted)', borderBottom: '1px solid var(--border)' }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {(view?.kpis || []).map(k => (
                        <tr key={k.id} onClick={k.detail ? () => setDrill(k) : undefined} style={{ cursor: k.detail ? 'pointer' : 'default' }}
                            onMouseEnter={k.detail ? (e) => e.currentTarget.style.background = 'var(--surface-alt, #faf9f7)' : undefined}
                            onMouseLeave={k.detail ? (e) => e.currentTarget.style.background = '' : undefined}>
                          <td style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
                            <div style={{ fontWeight: 600 }}>{k.label}</div>
                            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>{k.desc}</div>
                          </td>
                          <td style={{ padding: '12px 16px', textAlign: 'right', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' }}>{k.targetLabel}</td>
                          <td style={{ padding: '12px 16px', textAlign: 'right', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', fontWeight: 700 }}>
                            {fmtActual(k.actual, k.fmtKind)}
                            {k.denomNote && <div style={{ fontSize: 11, fontWeight: 400, color: 'var(--text-muted)' }}>{k.denomNote}</div>}
                          </td>
                          <td style={{ padding: '12px 16px', textAlign: 'right', borderBottom: '1px solid var(--border)' }}><TierBadge score={k.score}/></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="note-strip">
                <span>
                  {view?.mode === 'live'
                    ? `Quarter-to-date view — merit pay and KPI scores keep accumulating as data syncs until ${quarterLabel(year, quarter)} closes. Merit pay is earned on portfolio revenue regardless of KPI results; the scores are a performance report card. Click any KPI row to see the records behind it. `
                    : view?.mode === 'year'
                      ? 'Year totals combine every quarter — each quarter\u2019s merit pay comes straight from the general ledger at that quarter\u2019s rate (4%, or 5% when awarded). KPI scores are a separate report card and don\u2019t change the pay. '
                      : view?.mode === 'retro'
                        ? `Merit pay for ${view?.label} comes straight from the general ledger (fully historical) and is earned regardless of KPI results. The KPI report card was rebuilt from AppFolio\u2019s records where the live source can\u2019t be back-dated. Click a scored KPI row to see the records behind it. `
                        : `Merit pay comes straight from the general ledger (fully historical) and is earned regardless of KPI results. KPI scores for ${view?.label} were captured while that quarter was live — these no longer change. Record-level drilldowns are only available for the current quarter. `}
                  Pay figures use transaction posted dates (the only date filter AppFolio’s API honors); the printed merit-pay sheets use the cash-basis income statement, which re-dates a bill’s discount to its payment date — so Discounts Taken can differ slightly when a bill posts in one quarter and is paid in the next. Late fees count only the debit side of 4120 (the fee swept to Tiner), matching the merit-pay sheets to the penny.
                  Sources: general_ledger (fee accounts 4120, 4020, 6300, 6310, 6090), delinquency, unit_vacancy, unit_directory, unit_turn_detail, tenant_directory, lease_expirations, property_group_directory.
                </span>
              </div>
            </React.Fragment>
          )}
        </React.Fragment>
      )}

      <TeamDrillModal kpi={drill} onClose={() => setDrill(null)}/>
      {loading && td && <div style={{ position: 'fixed', bottom: 18, right: 18, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '7px 12px', fontSize: 12, color: 'var(--text-muted)', zIndex: 60 }}>Refreshing…</div>}
    </React.Fragment>
  );
}

window.TINER_TEAM = { TeamPerformance, computeTeamKpis };
