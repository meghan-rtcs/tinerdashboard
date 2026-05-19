const express = require('express');
const path = require('path');
const crypto = require('crypto');
const cron = require('node-cron');
const { Pool } = require('pg');

const PORT = process.env.PORT || 5000;
const {
  APPFOLIO_CLIENT_ID,
  APPFOLIO_CLIENT_SECRET,
  APPFOLIO_SUBDOMAIN,
  DATABASE_URL,
} = process.env;

if (!DATABASE_URL) {
  console.error('[fatal] DATABASE_URL is not set. The database is required.');
  process.exit(1);
}
if (!APPFOLIO_CLIENT_ID || !APPFOLIO_CLIENT_SECRET || !APPFOLIO_SUBDOMAIN) {
  console.warn('[warn] Missing AppFolio secrets. Set APPFOLIO_CLIENT_ID, APPFOLIO_CLIENT_SECRET, APPFOLIO_SUBDOMAIN.');
}

const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';

function todayInLA() {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric', month: '2-digit', day: '2-digit',
  });
  return fmt.format(new Date());
}

const AUTH_HEADER = 'Basic ' + Buffer
  .from(`${APPFOLIO_CLIENT_ID || ''}:${APPFOLIO_CLIENT_SECRET || ''}`)
  .toString('base64');

const pool = new Pool({ connectionString: DATABASE_URL });

const CACHE_TTL_MS = 5 * 60 * 1000;

// Maps the report keys used by the frontend (legacy v0 names) to the
// actual AppFolio v2 Reports API endpoint names. See attached API docs.
const REPORT_MAP = {
  property_directory:   'property_directory',
  delinquency:          'delinquency',
  unit_vacancy:         'unit_vacancy',
  unit_directory:       'unit_directory',
  lease_expirations:    'lease_expiration_detail',
  renewal_offers:       'renewal_summary',
  work_orders:          'work_order',
  tenant_directory:     'tenant_directory',
  rental_applications:  'rental_applications',
};
const ALLOWED_REPORTS = new Set(Object.keys(REPORT_MAP));

// Translate the GET query params (from the legacy frontend) into the
// nested JSON body the v2 API expects.
function buildV2Body(params) {
  const body = { paginate_results: false };
  if (params.as_of_date)  body.as_of_to = params.as_of_date;
  if (params.from_date)   body.from_date = params.from_date;
  if (params.to_date)     body.to_date = params.to_date;

  const groupId = params.property_group_id;
  if (groupId && groupId !== 'all') {
    body.properties = { property_groups_ids: [String(groupId)] };
  }
  return body;
}

function hashParams(params) {
  const sorted = Object.keys(params).sort().reduce((acc, k) => {
    acc[k] = params[k];
    return acc;
  }, {});
  return crypto.createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
}

// Simple serial throttle for outbound AppFolio calls. Their docs say
// 7 requests per 15 seconds; we stay safely below that with one request
// every ~2300 ms. The Postgres cache absorbs everything else.
const MIN_INTERVAL_MS = 2300;
let lastCallAt = 0;
let chain = Promise.resolve();
function throttle() {
  chain = chain.then(async () => {
    const wait = Math.max(0, lastCallAt + MIN_INTERVAL_MS - Date.now());
    if (wait) await new Promise(r => setTimeout(r, wait));
    lastCallAt = Date.now();
  });
  return chain;
}

async function fetchFromAppFolio(report, params, attempt = 0) {
  await throttle();
  const v2Name = REPORT_MAP[report] || report;
  const url = `https://${APPFOLIO_SUBDOMAIN}.appfolio.com/api/v2/reports/${v2Name}.json`;
  const body = buildV2Body(params);
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: AUTH_HEADER,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  // On 429 back off and retry up to 2 times. AppFolio's rate limiter is
  // bursty — even within our 2.3s gap we can get throttled if a separate
  // request stream (e.g. trends + snapshot in parallel) was hot.
  if (res.status === 429 && attempt < 2) {
    const backoff = 5000 * (attempt + 1);
    console.warn(`[appfolio] 429 on ${report}, backing off ${backoff}ms (attempt ${attempt + 1})`);
    await new Promise(r => setTimeout(r, backoff));
    return fetchFromAppFolio(report, params, attempt + 1);
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { error: 'Non-JSON response', body: text.slice(0, 500) }; }
  // With paginate_results=false the API returns a bare array — wrap it so
  // the existing frontend transforms (which read `raw.results`) keep working.
  if (Array.isArray(data)) data = { results: data };
  return { status: res.status, data };
}

async function getCachedOrFetch(report, params) {
  const hash = hashParams(params);

  if (params.as_of_date) {
    const snap = await pool.query(
      `SELECT data FROM daily_snapshots
       WHERE report = $1 AND params_hash = $2
       LIMIT 1`,
      [report, hash]
    );
    if (snap.rowCount > 0) {
      return { status: 200, data: snap.rows[0].data, source: 'snapshot' };
    }
  }

  const cached = await pool.query(
    `SELECT data, status, fetched_at FROM api_cache
     WHERE report = $1 AND params_hash = $2`,
    [report, hash]
  );

  if (cached.rowCount > 0) {
    const age = Date.now() - new Date(cached.rows[0].fetched_at).getTime();
    if (age < CACHE_TTL_MS && cached.rows[0].status === 200) {
      return { status: cached.rows[0].status, data: cached.rows[0].data, source: 'cache' };
    }
  }

  let fresh;
  try {
    fresh = await fetchFromAppFolio(report, params);
  } catch (err) {
    // Network blip — if we have ANY cached entry, return it stale rather than
    // failing the whole dashboard.
    if (cached.rowCount > 0 && cached.rows[0].status === 200) {
      console.warn(`[cache] fetch failed for ${report}, serving stale:`, err.message);
      return { status: 200, data: cached.rows[0].data, source: 'stale-cache' };
    }
    throw err;
  }

  // If fresh failed but we have a good cached copy, serve the cached copy.
  if (fresh.status !== 200 && cached.rowCount > 0 && cached.rows[0].status === 200) {
    console.warn(`[cache] fresh ${report} returned ${fresh.status}, serving stale cached copy`);
    return { status: 200, data: cached.rows[0].data, source: 'stale-cache' };
  }

  await pool.query(
    `INSERT INTO api_cache (report, params_hash, params, data, status, fetched_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (report, params_hash) DO UPDATE
     SET data = EXCLUDED.data, status = EXCLUDED.status, fetched_at = EXCLUDED.fetched_at, params = EXCLUDED.params`,
    [report, hash, params, fresh.data, fresh.status]
  );

  if (params.as_of_date && fresh.status === 200) {
    await pool.query(
      `INSERT INTO daily_snapshots (snapshot_date, report, params_hash, params, data)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (snapshot_date, report, params_hash) DO NOTHING`,
      [params.as_of_date, report, hash, params, fresh.data]
    );
  }

  return { ...fresh, source: 'live' };
}

const app = express();

app.get('/healthz', (_req, res) => res.json({ ok: true }));

app.get('/api/appfolio/:report', async (req, res) => {
  const { report } = req.params;
  if (!ALLOWED_REPORTS.has(report)) {
    return res.status(400).json({ error: `Unknown report: ${report}` });
  }
  try {
    const params = { ...req.query };
    const result = await getCachedOrFetch(report, params);
    res.setHeader('X-Cache-Source', result.source);
    res.status(result.status).json(result.data);
  } catch (err) {
    console.error('[api error]', report, err);
    res.status(502).json({ error: err.message });
  }
});

app.get('/api/snapshots/status', async (_req, res) => {
  try {
    const runs = await pool.query(
      `SELECT snapshot_date, started_at, finished_at, status, reports_count, error
       FROM snapshot_runs ORDER BY started_at DESC LIMIT 10`
    );
    const counts = await pool.query(
      `SELECT snapshot_date, COUNT(*) AS reports
       FROM daily_snapshots GROUP BY snapshot_date ORDER BY snapshot_date DESC LIMIT 30`
    );
    res.json({ recent_runs: runs.rows, snapshot_counts: counts.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function requireAdmin(req, res, next) {
  if (!ADMIN_TOKEN) {
    return res.status(503).json({ error: 'ADMIN_TOKEN is not configured; admin endpoints disabled.' });
  }
  const provided = req.get('X-Admin-Token') || req.query.token;
  if (provided !== ADMIN_TOKEN) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

app.post('/api/snapshots/run-now', requireAdmin, express.json(), async (_req, res) => {
  try {
    const result = await runDailySnapshot();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const STATIC_DIR = path.join(__dirname, '..', 'Tiner Dashboard');
app.use(express.static(STATIC_DIR, {
  setHeaders: (res) => {
    if (process.env.NODE_ENV !== 'production') {
      res.setHeader('Cache-Control', 'no-store');
    }
  },
}));

async function runDailySnapshot() {
  const asOf = todayInLA();

  const run = await pool.query(
    `INSERT INTO snapshot_runs (snapshot_date, status) VALUES ($1, 'running') RETURNING id`,
    [asOf]
  );
  const runId = run.rows[0].id;
  console.log(`[snapshot] starting daily snapshot for ${asOf} (run #${runId})`);

  const REPORTS_TO_SNAPSHOT = [
    'delinquency',
    'unit_vacancy',
    'unit_directory',
    'lease_expirations',
    'renewal_offers',
    'work_orders',
    'tenant_directory',
    'rental_applications',
    'property_directory',
  ];

  let success = 0;
  let errors = [];

  for (const report of REPORTS_TO_SNAPSHOT) {
    const params = { as_of_date: asOf, paginate_results: 'false' };
    const hash = hashParams(params);
    try {
      const fresh = await fetchFromAppFolio(report, params);
      if (fresh.status === 200) {
        await pool.query(
          `INSERT INTO daily_snapshots (snapshot_date, report, params_hash, params, data)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (snapshot_date, report, params_hash) DO UPDATE
           SET data = EXCLUDED.data, created_at = NOW()`,
          [asOf, report, hash, params, fresh.data]
        );
        success++;
      } else {
        errors.push(`${report}: HTTP ${fresh.status}`);
      }
    } catch (err) {
      errors.push(`${report}: ${err.message}`);
    }
  }

  const status = errors.length === 0 ? 'success' : (success > 0 ? 'partial' : 'failed');
  await pool.query(
    `UPDATE snapshot_runs SET finished_at = NOW(), status = $1, reports_count = $2, error = $3 WHERE id = $4`,
    [status, success, errors.length ? errors.join('; ') : null, runId]
  );

  console.log(`[snapshot] done: ${success}/${REPORTS_TO_SNAPSHOT.length} reports, status=${status}`);
  return { runId, date: asOf, success, total: REPORTS_TO_SNAPSHOT.length, status, errors };
}

cron.schedule('0 2 * * *', () => {
  runDailySnapshot().catch(err => console.error('[snapshot] failed:', err));
}, { timezone: 'America/Los_Angeles' });

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Tiner Dashboard server listening on http://0.0.0.0:${PORT}`);
  console.log(`AppFolio subdomain: ${APPFOLIO_SUBDOMAIN || '(not set)'}`);
  console.log(`Daily snapshot scheduled for 02:00 America/Los_Angeles`);
});
