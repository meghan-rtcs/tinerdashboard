/* proxy/showmojo.js — ShowMojo routes for the Tiner proxy
 *
 * Mount next to the AppFolio route:
 *
 *   const { mountShowMojo, recordDomSnapshot } = require('./showmojo');
 *   mountShowMojo(app);                          // routes under /api/showmojo
 *   cron.schedule('15 2 * * *', recordDomSnapshot, { timezone: 'America/Los_Angeles' });
 *
 * .env
 *   SHOWMOJO_TOKEN=...            Settings > Listing Import in ShowMojo. One token
 *                                 per account; generating a new one revokes the old.
 *   SHOWMOJO_HISTORY_FILE=...     optional, default ./data/showmojo_dom_history.json
 *
 * Routes (all GET, same-origin, no auth beyond the dashboard's own):
 *   /api/showmojo/reports/:report?start_date&end_date
 *        -> POST https://showmojo.com/api/v3/reports/:report  (JSON)
 *           returns the bare row array (response.data)
 *   /api/showmojo/listings?status=STATUS_ACTIVE
 *        -> GET  https://showmojo.com/api/v3/listings
 *   /api/showmojo/dom_history?days=7
 *        -> our own daily median-days-on-market snapshots
 *
 * If the existing daily_snapshots table is the better home for DOM history,
 * swap readHistory()/writeHistory() for that and keep the route shape.
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const { buildPropertyIndex, filterOffboardedRows, indexListings } = require('./showmojoMatch');
const { loadPropertyDirectories } = require('./propertyIndex');

let directoryPool = null;
let todayFn = () => new Date().toISOString().slice(0, 10);

const SHOWMOJO_BASE = 'https://showmojo.com/api/v3';
const ALLOWED_REPORTS = new Set([
  'detailed_listing_data', 'detailed_prospect_data', 'high_level_metrics',
  'listing_and_showing_metrics', 'prospect_showing_data', 'listing_performance',
  'digital_access', 'resident_information',
]);
const CACHE_TTL_MS = 5 * 60 * 1000;
const HISTORY_FILE = process.env.SHOWMOJO_HISTORY_FILE || path.resolve('data/showmojo_dom_history.json');

const cache = new Map(); // key -> { at, body }

function authHeader() {
  const token = process.env.SHOWMOJO_TOKEN;
  if (!token) throw new Error('SHOWMOJO_TOKEN is not set');
  return `Token ${token}`;
}

async function showmojoReport(report, params = {}, opts = {}) {
  if (!ALLOWED_REPORTS.has(report)) throw Object.assign(new Error(`Unknown report "${report}"`), { status: 400 });
  const key = `report:${report}:${JSON.stringify(params)}`;
  const hit = opts.noCache ? null : cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.body;

  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') body.set(k, String(v));

  const r = await fetch(`${SHOWMOJO_BASE}/reports/${report}`, {
    method: 'POST',
    headers: { Authorization: authHeader(), Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const text = await r.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch { /* leave as {} */ }
  if (!r.ok) {
    const msg = json?.response?.errors || json?.errors || (r.status === 401 ? 'ShowMojo rejected the API token' : `ShowMojo ${report} → ${r.status}`);
    throw Object.assign(new Error(msg), { status: r.status });
  }
  if (json?.response?.status === 'error') throw Object.assign(new Error(json.response.errors || 'ShowMojo error'), { status: 400 });
  const rows = Array.isArray(json?.response?.data) ? json.response.data : (Array.isArray(json) ? json : []);
  if (!opts.noCache) cache.set(key, { at: Date.now(), body: rows });
  return rows;
}

async function showmojoListings(query = {}, opts = {}) {
  const qs = new URLSearchParams();
  for (const k of ['status', 'updated_since', 'fields', 'page', 'per_page']) if (query[k]) qs.set(k, String(query[k]));
  const key = `listings:${qs.toString()}`;
  const hit = opts.noCache ? null : cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.body;

  const r = await fetch(`${SHOWMOJO_BASE}/listings${qs.toString() ? '?' + qs : ''}`, {
    headers: { Authorization: authHeader(), Accept: 'application/json' },
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(json?.response?.errors || `ShowMojo listings → ${r.status}`), { status: r.status });
  const rows = Array.isArray(json) ? json : (Array.isArray(json.data) ? json.data : []);
  if (!opts.noCache) cache.set(key, { at: Date.now(), body: rows });
  return rows;
}

/* ── DOM history (one point per day) ───────────────────────────────── */

async function readHistory() {
  try { return JSON.parse(await fs.readFile(HISTORY_FILE, 'utf8')); } catch { return []; }
}
async function writeHistory(rows) {
  await fs.mkdir(path.dirname(HISTORY_FILE), { recursive: true });
  await fs.writeFile(HISTORY_FILE, JSON.stringify(rows, null, 2));
}

const ON_MARKET = /on.?market|active|available/i;
const OFF_MARKET = /off.?market|inactive|rented|leased|deleted/i;

function median(nums) {
  const a = nums.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

async function loadMatchIndex() {
  try {
    const dirs = await loadPropertyDirectories(directoryPool);
    return buildPropertyIndex({ ...dirs, today: todayFn() });
  } catch (err) {
    console.warn('[showmojo] property index unavailable:', err.message);
    return null;
  }
}

async function excludeOffboarded(rows, { listings } = {}) {
  const index = await loadMatchIndex();
  if (!index) return { kept: rows, exclusions: [], excludedCount: 0, index: null, listingByUid: null };
  const listingByUid = listings ? indexListings(listings, index) : indexListings(rows, index);
  const filtered = filterOffboardedRows(rows, index, listingByUid);
  return { ...filtered, index, listingByUid };
}

async function currentExclusions() {
  const [listings, report] = await Promise.all([
    showmojoListings({}).catch(() => []),
    showmojoReport('detailed_listing_data').catch(() => []),
  ]);
  const listingFilter = await excludeOffboarded(report);
  const rawListings = await excludeOffboarded(listings, { listings: report });
  const merged = [...listingFilter.exclusions];
  for (const e of rawListings.exclusions) {
    if (!merged.some((x) => String(x.property_id) === String(e.property_id) && x.address === e.address)) merged.push(e);
  }
  return {
    count: merged.reduce((s, e) => s + (e.count || 0), 0),
    properties: merged.length,
    exclusions: merged,
  };
}

/** Cron target: compute today's median DOM from detailed_listing_data and store it. */
async function recordDomSnapshot() {
  const rows = await showmojoReport('detailed_listing_data');
  const { kept } = await excludeOffboarded(rows);
  const doms = kept
    .filter((r) => {
      const s = String(r.market_status || '');
      const d = Number(r.days_on_market);
      return ON_MARKET.test(s) || (!OFF_MARKET.test(s) && Number.isFinite(d) && d > 0);
    })
    .map((r) => Number(r.days_on_market));
  const today = new Date().toISOString().slice(0, 10);
  const entry = { date: today, median_dom: median(doms), active_listings: doms.length, recorded_at: new Date().toISOString() };
  const hist = (await readHistory()).filter((h) => h.date !== today);
  hist.push(entry);
  hist.sort((a, b) => a.date.localeCompare(b.date));
  await writeHistory(hist.slice(-400));
  return entry;
}

/* ── Express mount ─────────────────────────────────────────────────── */

function mountShowMojo(app, base = '/api/showmojo', opts = {}) {
  if (opts.pool) directoryPool = opts.pool;
  if (typeof opts.todayInLA === 'function') todayFn = opts.todayInLA;

  const send = (res, fn) => fn().then((rows) => res.json(rows)).catch((e) => {
    res.status(e.status || 502).json({ error: e.message });
  });

  app.get(`${base}/reports/:report`, (req, res) =>
    send(res, async () => {
      const rows = await showmojoReport(req.params.report, { start_date: req.query.start_date, end_date: req.query.end_date });
      const report = req.params.report;
      if (report === 'detailed_listing_data' || report === 'detailed_prospect_data' || report === 'prospect_showing_data') {
        const listings = report === 'detailed_listing_data' ? rows : await showmojoReport('detailed_listing_data').catch(() => []);
        const { kept } = await excludeOffboarded(rows, { listings });
        return kept;
      }
      return rows;
    }));

  app.get(`${base}/listings`, (req, res) => send(res, async () => {
    const rows = await showmojoListings(req.query);
    const report = await showmojoReport('detailed_listing_data').catch(() => []);
    const { kept } = await excludeOffboarded(rows, { listings: report });
    return kept;
  }));

  app.get(`${base}/exclusions`, (req, res) => send(res, currentExclusions));

  app.get(`${base}/dom_history`, (req, res) => send(res, async () => {
    const days = Math.max(1, Math.min(365, Number(req.query.days) || 7));
    const hist = await readHistory();
    return hist.slice(-days);
  }));

  // Manual trigger for the snapshot, handy while testing.
  app.post(`${base}/dom_history/snapshot`, (req, res) => send(res, recordDomSnapshot));
}

module.exports = {
  mountShowMojo, recordDomSnapshot, showmojoReport, showmojoListings,
  excludeOffboarded, currentExclusions, loadMatchIndex,
};
