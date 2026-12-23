/* Load AppFolio property/unit directories for ShowMojo matching.
 * Active rows come from the default (active-only) reports / snapshots.
 * Hidden rows are fetched separately with visibility=hidden so they never
 * mix into the dashboard's active-property metrics.
 */

const {
  APPFOLIO_CLIENT_ID,
  APPFOLIO_CLIENT_SECRET,
  APPFOLIO_SUBDOMAIN,
} = process.env;

const AUTH_HEADER = 'Basic ' + Buffer
  .from(`${APPFOLIO_CLIENT_ID || ''}:${APPFOLIO_CLIENT_SECRET || ''}`)
  .toString('base64');

const CACHE_MS = 10 * 60 * 1000;
let cache = { at: 0, body: null };

function rowsOf(data) {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  if (Array.isArray(data.results)) return data.results;
  return [];
}

async function latestSnapshot(pool, report) {
  if (!pool) return [];
  try {
    const r = await pool.query(
      `SELECT data FROM daily_snapshots
       WHERE report = $1 AND NOT (params ? 'property_group_id')
       ORDER BY snapshot_date DESC LIMIT 1`,
      [report]
    );
    return rowsOf(r.rows[0]?.data);
  } catch {
    return [];
  }
}

async function fetchAppFolio(report, body) {
  if (!APPFOLIO_SUBDOMAIN || !APPFOLIO_CLIENT_ID || !APPFOLIO_CLIENT_SECRET) {
    throw new Error('AppFolio credentials are not set');
  }
  const url = `https://${APPFOLIO_SUBDOMAIN}.appfolio.com/api/v2/reports/${report}.json`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: AUTH_HEADER,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ paginate_results: false, ...body }),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { error: 'Non-JSON response' }; }
  if (!res.ok) throw new Error(`AppFolio ${report} → ${res.status}`);
  return rowsOf(data);
}

async function loadDirectoryPair(pool, report, visibilityKey) {
  const activeSnap = await latestSnapshot(pool, report);
  let active = activeSnap;
  if (!active.length) {
    try { active = await fetchAppFolio(report, { [visibilityKey]: 'active' }); }
    catch { active = []; }
  }
  let hidden = [];
  try { hidden = await fetchAppFolio(report, { [visibilityKey]: 'hidden' }); }
  catch { hidden = []; }
  return { active, hidden };
}

async function loadPropertyDirectories(pool, { force } = {}) {
  if (!force && cache.body && Date.now() - cache.at < CACHE_MS) return cache.body;
  const [props, units] = await Promise.all([
    loadDirectoryPair(pool, 'property_directory', 'property_visibility'),
    loadDirectoryPair(pool, 'unit_directory', 'unit_visibility'),
  ]);
  const body = {
    activeProperties: props.active,
    hiddenProperties: props.hidden,
    activeUnits: units.active,
    hiddenUnits: units.hidden,
  };
  cache = { at: Date.now(), body };
  return body;
}

function clearPropertyDirectoryCache() {
  cache = { at: 0, body: null };
}

module.exports = {
  loadPropertyDirectories,
  clearPropertyDirectoryCache,
  fetchAppFolio,
  rowsOf,
};
