/* Tiner Dashboard — static config + data-shape contracts.
 *
 * No business data lives in this file. Live data is fetched from AppFolio
 * via api.jsx and reshaped into the envelope described below.
 *
 * ── Envelope returned by TINER_API.loadDashboard(portfolioId, rangeKey)
 *
 *   {
 *     portfolios:  Portfolio[],         // dropdown options
 *     months:      string[],            // 12 rolling month labels for trend charts
 *     snapshot: {                       // today's KPI snapshot for the selected portfolio
 *       delinquency, vacancy, renewals, turns, moveins, properties
 *     },
 *     trend: {                          // 12-month history per priority KPI
 *       renewals, delinquency, turns, moveins, vacancy
 *     },
 *     rows: {                           // drill-down detail tables
 *       delinquentTenants, vacantUnits, unitTurns, moveIns,
 *       renewalsExpiring, renewalsNotice, propertiesGained, propertiesLost
 *     }
 *   }
 *
 * See api.jsx for the AppFolio report → envelope mapping.
 */

// Date-range options shown in the toolbar.
const RANGES = {
  current_month:   { label: 'Current month' },
  last_month:      { label: 'Last month' },
  current_quarter: { label: 'Current quarter' },
  last_quarter:    { label: 'Last quarter' },
  this_year:       { label: 'This year' },
  last_year:       { label: 'Last year' },
};

// Empty trend shape — used while the (slow) trend fetch is in flight and as
// a fallback if it fails. Arrays are zero-filled to match `months` length so
// charts render flat baselines instead of choking on NaN.
function makeEmptyTrend(n) {
  const z = () => Array(n).fill(0);
  return {
    renewals:    { renewed: z() },
    delinquency: { total: z(), d0_30: z(), d30_60: z(), d60_90: z(), d90: z(), baby: z() },
    turns:       { avg_days: z(), completed: z(), over_14: z() },
    moveins:     { completed: z() },
    vacancy:     { occupancy: z(), unrented: z() },
    renewal_history_months: 0,
  };
}
const EMPTY_TREND = makeEmptyTrend(0);

// Zeroed snapshot — used as initial state before the first API response and
// as a fallback for portfolios with no data.
const EMPTY_SNAPSHOT = {
  delinquency: {
    total_tenants: 0, total_amount: 0, prior_total_amount: 0,
    d0_30: 0, d30_60: 0, d60_90: 0, d90: 0,
    baby_count: 0, baby_amount: 0, large_count: 0, large_amount: 0,
    evictions_count: 0, eviction_amount: 0,
  },
  vacancy: {
    total_units: 0, unrented: 0, ready: 0, ready_30: 0, unrented_60: 0,
    avg_days_vacant: 0, posted_to_website: 0,
    vacant_units: 0, rented_vacant: 0, excluded_units: 0, excluded_properties: 0,
  },
  renewals: {
    offered: 0, expiring: 0, renewed: 0, did_not_renew: 0,
    notice_given: 0, outstanding: 0, mtm_leases: 0,
    renewal_rate: 0, prior_renewal_rate: null,
  },
  renewalPct: {
    months: [],
    overall: { renewed: 0, did_not_renew: 0, mtm: 0, pending: 0, decided: 0, expiring: 0, pct: null },
  },
  turns: {
    in_progress: 0,
    completed_30d: 0, avg_days_completed_30d: 0,
    over_14_count: 0, over_14_pct_completed: 0,
  },
  workOrders: { total: 0, total_unit_turns: 0, by_status: [] },
  moveins: { completed_30d: 0 },
  properties: { gained: 0, lost: 0, total_properties: 0, total_units: 0, gained_window: null, lost_window: null },
  nonRev: { properties: 0, units: 0 },
};

const EMPTY_ROWS = {
  delinquentTenants: [],
  vacantUnits:       [],
  unitTurns:         [],
  workOrders:        [],
  moveIns:           [],
  renewalsExpiring:  [],
  renewalsNotice:    [],
  propertiesGained:  [],
  propertiesLost:    [],
  nonRevProperties:  [],
};

const EMPTY_ENVELOPE = {
  portfolios:           [{ id: 'all', label: 'All Portfolios', units: 0 }],
  months:               [],
  raw:                  null,
  propertyPortfolioIdx: new Map(),
  range:                { from: '', to: '' },
  rawTrend:             null,
};

window.TINER_DATA = {
  RANGES,
  EMPTY_TREND,
  makeEmptyTrend,
  EMPTY_SNAPSHOT,
  EMPTY_ROWS,
  EMPTY_ENVELOPE,
};
