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

// ── Dashboard password gate ──────────────────────────────────────────────
// The whole dashboard (static files + API) sits behind a single shared
// password. Auth is a signed, expiring HttpOnly cookie. Secrets:
//   DASHBOARD_PASSWORD — the login password
//   SESSION_SECRET     — random key used to sign the session cookie
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;  // stay logged in for 30 days
const AUTH_COOKIE = 'tiner_auth';

// ── Aptly (getaptly.com) Applications board ──────────────────────────────
// The applications widgets read from a single Aptly board via its core API.
// Token lives in a Replit Secret (never hardcoded). Board id is taken from
// the board URL (https://app.getaptly.com/screening/<BOARD_ID>); override via
// env if it ever changes.
const APTLY_CORE_TOKEN = process.env.APTLY_CORE_TOKEN || '';
const APTLY_BOARD_ID = process.env.APTLY_BOARD_ID || 'zWL2tPF9fdGHnjpdD';
const APTLY_TTL_MS = 60 * 60 * 1000;  // cache the full card list for 1 hour

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const CACHE_TTL_MS = 30 * 60 * 1000;        // serve cached entries up to 30 min old as "fresh"
const CACHE_MAX_STALE_MS = 24 * 60 * 60 * 1000;  // serve stale up to 24h old while refreshing in background

// Maps the report keys used by the frontend (legacy v0 names) to the
// actual AppFolio v2 Reports API endpoint names. See attached API docs.
const REPORT_MAP = {
  property_directory:   'property_directory',
  delinquency:          'delinquency',
  unit_vacancy:         'unit_vacancy',
  unit_directory:       'unit_directory',
  lease_expirations:    'lease_expiration_detail',
  lease_expiration_detail: 'lease_expiration_detail',
  renewal_offers:       'renewal_summary',
  renewal_summary:      'renewal_summary',
  work_orders:          'work_order',
  unit_turn_detail:     'unit_turn_detail',
  tenant_directory:     'tenant_directory',
  tenant_tickler:       'tenant_tickler',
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

// Tracks in-flight background refreshes so we don't kick off duplicate fetches.
const refreshing = new Set();

async function writeCache(report, hash, params, fresh) {
  await pool.query(
    `INSERT INTO api_cache (report, params_hash, params, data, status, fetched_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (report, params_hash) DO UPDATE
     SET data = EXCLUDED.data, status = EXCLUDED.status, fetched_at = EXCLUDED.fetched_at, params = EXCLUDED.params`,
    [report, hash, params, fresh.data, fresh.status]
  );
  // Note: daily_snapshots is written ONLY by the cron (runDailySnapshot).
  // We used to opportunistically write here when as_of_date was set, but
  // AppFolio's `as_of_to` parameter is ignored by several reports (delinquency,
  // vacancy, lease_expirations) — they always return current data. Writing
  // those into daily_snapshots under a historical date produced bogus history.
}

// Fire-and-forget background refresh; updates cache when done.
function refreshInBackground(report, hash, params) {
  const key = `${report}:${hash}`;
  if (refreshing.has(key)) return;
  refreshing.add(key);
  (async () => {
    try {
      const fresh = await fetchFromAppFolio(report, params);
      if (fresh.status === 200) await writeCache(report, hash, params, fresh);
    } catch (err) {
      console.warn(`[bg-refresh] ${report} failed:`, err.message);
    } finally {
      refreshing.delete(key);
    }
  })();
}

async function getCachedOrFetch(report, params) {
  const hash = hashParams(params);

  if (params.as_of_date) {
    const snap = await pool.query(
      `SELECT data FROM daily_snapshots WHERE report = $1 AND params_hash = $2 LIMIT 1`,
      [report, hash]
    );
    if (snap.rowCount > 0) {
      return { status: 200, data: snap.rows[0].data, source: 'snapshot' };
    }
  }

  const cached = await pool.query(
    `SELECT data, status, fetched_at FROM api_cache WHERE report = $1 AND params_hash = $2`,
    [report, hash]
  );

  // Stale-while-revalidate: if we have a successful cached copy, return it
  // immediately. If it's older than TTL but still within the max-stale window,
  // also kick off a background refresh so the next caller gets fresh data.
  if (cached.rowCount > 0 && cached.rows[0].status === 200) {
    const age = Date.now() - new Date(cached.rows[0].fetched_at).getTime();
    if (age < CACHE_TTL_MS) {
      return { status: 200, data: cached.rows[0].data, source: 'cache' };
    }
    if (age < CACHE_MAX_STALE_MS) {
      refreshInBackground(report, hash, params);
      return { status: 200, data: cached.rows[0].data, source: 'stale-cache' };
    }
  }

  // No usable cache — must fetch synchronously.
  let fresh;
  try {
    fresh = await fetchFromAppFolio(report, params);
  } catch (err) {
    if (cached.rowCount > 0 && cached.rows[0].status === 200) {
      console.warn(`[cache] fetch failed for ${report}, serving stale:`, err.message);
      return { status: 200, data: cached.rows[0].data, source: 'stale-cache' };
    }
    throw err;
  }
  if (fresh.status !== 200 && cached.rowCount > 0 && cached.rows[0].status === 200) {
    console.warn(`[cache] fresh ${report} returned ${fresh.status}, serving stale cached copy`);
    return { status: 200, data: cached.rows[0].data, source: 'stale-cache' };
  }

  await writeCache(report, hash, params, fresh);

  return { ...fresh, source: 'live' };
}

// Warm the cache on startup so the first browser request renders instantly.
// We pre-fetch the 8 reports the dashboard needs at boot (silently, in the
// background) — by the time the user loads the page they hit warm cache.
async function warmCacheOnBoot() {
  // Must match the param shapes the dashboard actually sends (cache key
  // includes a SHA-256 hash of params). Any drift here means cold AppFolio
  // calls behind the 2.3s throttle on the user's first page load.
  // Source of truth: Tiner Dashboard/api.jsx :: loadDashboard()
  const iso = (d) => d.toISOString().slice(0, 10);
  const today = new Date();
  const back = (n) => { const d = new Date(today); d.setDate(d.getDate() - n); return d; };
  // Toolbar default range = 'last_15'.
  const ranged = { from_date: iso(back(15)), to_date: iso(today) };
  // Renewals + lease expirations use a wider window (13 months back → 6 months
  // forward) so the renewal-cycle KPIs aren't empty. MUST match api.jsx.
  const back13mo    = new Date(today.getFullYear(), today.getMonth() - 12, 1);
  const fwd6moEnd   = new Date(today.getFullYear(), today.getMonth() + 6, 0);
  const renewalRng  = { from_date: iso(back13mo), to_date: iso(fwd6moEnd) };

  // Browser always sends paginate_results=false (see api.jsx :: fetchReport),
  // and the cache key hashes the full param object. Must include it here or
  // every "warm" entry sits unreachable in cache while the user pays cold.
  const PAGINATE = { paginate_results: 'false' };
  const JOBS = [
    // Param-less endpoints
    ['property_directory', { ...PAGINATE }],
    ['unit_directory',     { ...PAGINATE }],
    ['tenant_tickler',     { ...PAGINATE }],
    ['unit_turn_detail',   { ...PAGINATE }],
    // Toolbar-ranged endpoints
    ['delinquency',        { ...PAGINATE, ...ranged }],
    ['unit_vacancy',       { ...PAGINATE, ...ranged }],
    // Renewal-window endpoints (13mo back → 6mo forward)
    ['lease_expirations',  { ...PAGINATE, ...renewalRng }],
    ['renewal_offers',     { ...PAGINATE, ...renewalRng }],
  ];

  console.log('[warm] pre-fetching snapshot reports…');
  for (const [report, params] of JOBS) {
    try {
      const r = await getCachedOrFetch(report, params);
      console.log(`[warm] ${report}: ${r.source}`);
    } catch (err) {
      console.warn(`[warm] ${report} failed:`, err.message);
    }
  }
  console.log('[warm] snapshot warmup done');
}

// In-memory cache of the full Aptly card list (1-hour TTL). All applications
// metrics are computed client-side from this list.
let aptlyCache = { at: 0, cards: null, count: 0 };
let aptlyInflight = null;

async function fetchAptlyPage(page, pageSize, attempt = 0) {
  const url = `https://core-api.getaptly.com/api/board/${APTLY_BOARD_ID}`
    + `?page=${page}&pageSize=${pageSize}&includeArchived=true`;
  try {
    const res = await fetch(url, {
      headers: { 'x-token': APTLY_CORE_TOKEN, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { error: { message: text.slice(0, 300) } }; }
    if (!res.ok) {
      const msg = (data && data.error && data.error.message) || `HTTP ${res.status}`;
      const err = new Error(`Aptly: ${msg}`);
      err.status = res.status;
      throw err;
    }
    return data;
  } catch (err) {
    // Retry a page once on timeout / transient network failure.
    const transient = err.name === 'TimeoutError' || err.name === 'AbortError' || /fetch failed|network|timeout/i.test(err.message || '');
    if (attempt < 1 && transient) {
      await sleep(800);
      return fetchAptlyPage(page, pageSize, attempt + 1);
    }
    throw err;
  }
}

// Page through the board until every card is collected, then return the list.
async function fetchAllAptlyCards() {
  const pageSize = 100;
  let page = 0;
  let all = [];
  let count = Infinity;
  // Hard cap on pages as a safety valve against an unbounded loop.
  while (all.length < count && page < 200) {
    const data = await fetchAptlyPage(page, pageSize);
    const batch = Array.isArray(data.data) ? data.data : [];
    if (typeof data.count === 'number') count = data.count;
    all = all.concat(batch);
    if (batch.length < pageSize) break;  // last page
    page += 1;
    await sleep(300);  // be gentle on the Aptly API between pages
  }
  return { cards: all, count: all.length };
}

async function getAptlyCards(forceRefresh) {
  const fresh = aptlyCache.cards && (Date.now() - aptlyCache.at) < APTLY_TTL_MS;
  if (!forceRefresh && fresh) return { ...aptlyCache, source: 'cache' };
  if (aptlyInflight) return aptlyInflight;
  aptlyInflight = (async () => {
    try {
      const { cards, count } = await fetchAllAptlyCards();
      aptlyCache = { at: Date.now(), cards, count };
      return { ...aptlyCache, source: 'live' };
    } finally {
      aptlyInflight = null;
    }
  })();
  return aptlyInflight;
}

const app = express();
app.set('trust proxy', true);  // behind Replit's proxy; needed for real client IP

app.get('/healthz', (_req, res) => res.json({ ok: true }));

// ── Auth: login gate over everything below ───────────────────────────────
function getCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

function signSession(payload) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
}

function makeSessionToken() {
  const exp = String(Date.now() + SESSION_TTL_MS);
  return `${exp}.${signSession(exp)}`;
}

function verifySessionToken(token) {
  if (!token) return false;
  const dot = token.lastIndexOf('.');
  if (dot < 0) return false;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = signSession(payload);
  if (sig.length !== expected.length) return false;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
  const exp = parseInt(payload, 10);
  return Number.isFinite(exp) && exp > Date.now();
}

function passwordMatches(provided) {
  if (!DASHBOARD_PASSWORD) return false;
  const a = Buffer.from(String(provided || ''));
  const b = Buffer.from(DASHBOARD_PASSWORD);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function setAuthCookie(res, value, maxAgeSec) {
  const secure = process.env.NODE_ENV === 'production';
  const parts = [
    `${AUTH_COOKIE}=${value}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAgeSec}`,
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

// In-memory per-IP brute-force throttle for the login endpoint. After
// MAX_FAILS consecutive failures an IP is locked out with escalating backoff.
const loginAttempts = new Map();
const MAX_FAILS = 5;
const MAX_LOCK_MS = 15 * 60 * 1000;

function loginLockRemaining(ip) {
  const e = loginAttempts.get(ip);
  if (!e) return 0;
  return e.lockUntil > Date.now() ? e.lockUntil - Date.now() : 0;
}
function recordLoginFail(ip) {
  const e = loginAttempts.get(ip) || { fails: 0, lockUntil: 0 };
  e.fails += 1;
  if (e.fails >= MAX_FAILS) {
    const over = e.fails - MAX_FAILS;
    e.lockUntil = Date.now() + Math.min(MAX_LOCK_MS, 30 * 1000 * Math.pow(2, over));
  }
  loginAttempts.set(ip, e);
}
function clearLoginFails(ip) { loginAttempts.delete(ip); }

setInterval(() => {
  const now = Date.now();
  for (const [ip, e] of loginAttempts) {
    if ((e.lockUntil || 0) < now) loginAttempts.delete(ip);
  }
}, 10 * 60 * 1000).unref();

function loginPage(error) {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Tiner Operations Dashboard — Sign in</title>
<style>
  :root { --maroon:#7a1f2b; --ink:#1d1d1f; --muted:#6b6b70; --line:#e5e3e0; --bg:#f5f4f2; }
  * { box-sizing:border-box; }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
    background:var(--bg); font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; color:var(--ink); }
  .card { background:#fff; border:1px solid var(--line); border-radius:14px; padding:36px 32px;
    width:100%; max-width:360px; box-shadow:0 10px 40px rgba(0,0,0,.06); }
  .brand { font-weight:800; letter-spacing:.14em; color:var(--maroon); font-size:22px; }
  .sub { color:var(--muted); font-size:12px; letter-spacing:.12em; text-transform:uppercase; margin-top:4px; }
  h1 { font-size:16px; margin:24px 0 4px; }
  p.hint { color:var(--muted); font-size:13px; margin:0 0 20px; }
  label { display:block; font-size:12px; color:var(--muted); margin-bottom:6px; }
  input { width:100%; padding:11px 12px; border:1px solid var(--line); border-radius:9px; font-size:15px; outline:none; }
  input:focus { border-color:var(--maroon); box-shadow:0 0 0 3px rgba(122,31,43,.12); }
  button { width:100%; margin-top:16px; padding:11px 12px; border:0; border-radius:9px; background:var(--maroon);
    color:#fff; font-size:15px; font-weight:600; cursor:pointer; }
  button:hover { background:#681a24; }
  .err { background:#fdecee; color:#9b1c2b; border:1px solid #f6c7cd; border-radius:8px;
    padding:9px 11px; font-size:13px; margin-bottom:16px; }
</style></head>
<body>
  <form class="card" method="POST" action="/api/login">
    <div class="brand">TINER</div>
    <div class="sub">Real Estate Services</div>
    <h1>Operations Dashboard</h1>
    <p class="hint">Enter the password to continue.</p>
    ${error === 'locked'
      ? '<div class="err">Too many attempts. Please wait a minute and try again.</div>'
      : (error ? '<div class="err">Incorrect password. Please try again.</div>' : '')}
    <input type="text" name="username" value="tiner" autocomplete="username" hidden readonly/>
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" autofocus required/>
    <button type="submit">Sign in</button>
  </form>
</body></html>`;
}

app.get('/login', (req, res) => {
  if (verifySessionToken(getCookie(req, AUTH_COOKIE))) return res.redirect('/');
  res.set('Cache-Control', 'no-store');
  const code = req.query.error === 'locked' ? 'locked' : (req.query.error === '1' ? 'bad' : null);
  res.status(200).type('html').send(loginPage(code));
});

app.post('/api/login', express.urlencoded({ extended: false }), (req, res) => {
  if (!DASHBOARD_PASSWORD || !SESSION_SECRET) {
    return res.status(503).type('html').send('Login is not configured. Set DASHBOARD_PASSWORD and SESSION_SECRET.');
  }
  const ip = req.ip || 'unknown';
  if (loginLockRemaining(ip) > 0) {
    console.warn(`[auth] login locked for ${ip}`);
    return res.redirect('/login?error=locked');
  }
  if (passwordMatches(req.body && req.body.password)) {
    clearLoginFails(ip);
    setAuthCookie(res, makeSessionToken(), Math.floor(SESSION_TTL_MS / 1000));
    return res.redirect('/');
  }
  recordLoginFail(ip);
  console.warn(`[auth] failed login from ${ip}`);
  return res.redirect('/login?error=1');
});

app.post('/api/logout', (req, res) => {
  setAuthCookie(res, '', 0);
  res.json({ ok: true });
});

function requireAuth(req, res, next) {
  if (!DASHBOARD_PASSWORD || !SESSION_SECRET) {
    return res.status(503).json({ error: 'Auth not configured: set DASHBOARD_PASSWORD and SESSION_SECRET.' });
  }
  if (verifySessionToken(getCookie(req, AUTH_COOKIE))) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Unauthorized' });
  return res.redirect('/login');
}

// Everything registered below this line requires a valid session.
app.use(requireAuth);

// Applications board (Aptly). Returns { count, cards }. `?refresh=1` forces a
// re-fetch, bypassing the 1-hour cache.
app.get('/api/applications', async (req, res) => {
  if (!APTLY_CORE_TOKEN) {
    return res.status(503).json({ error: 'APTLY_CORE_TOKEN is not configured.' });
  }
  try {
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    const r = await getAptlyCards(force);
    res.setHeader('X-Aptly-Source', r.source);
    res.json({ count: r.count, cards: r.cards });
  } catch (err) {
    console.error('[aptly] failed:', err.message);
    res.status(502).json({ error: err.message });
  }
});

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

// Trend history — returned from our own daily_snapshots, since AppFolio's
// reports don't honor historical `as_of_to`. The cron populates this table
// once per day; over time the trend chart builds out a true history.
const HISTORY_ALLOWED_REPORTS = new Set([
  'delinquency', 'unit_vacancy', 'renewal_offers', 'work_orders',
  'lease_expirations', 'unit_turn_detail', 'tenant_tickler',
]);
app.get('/api/history/:report', async (req, res) => {
  const { report } = req.params;
  if (!HISTORY_ALLOWED_REPORTS.has(report)) {
    return res.status(404).json({ error: 'report not available via history' });
  }
  const days = Math.min(400, Math.max(1, parseInt(req.query.days || '365', 10)));
  try {
    // IMPORTANT: only return the "all properties" variant of each snapshot.
    // The snapshot writer historically stored both an unfiltered call AND a
    // `property_group_id=23` variant. The frontend does its own portfolio
    // filtering, so the group-filtered rows would just create phantom monthly
    // diversity in the trend (October's picked snapshot could be the group-23
    // variant while May's is the all-properties variant — same data, different
    // fingerprints, fake trend).
    const r = await pool.query(
      `SELECT snapshot_date, data FROM daily_snapshots
       WHERE report = $1
         AND snapshot_date >= CURRENT_DATE - ($2 || ' days')::interval
         AND NOT (params ? 'property_group_id')
       ORDER BY snapshot_date ASC`,
      [report, days]
    );
    res.json({
      snapshots: r.rows.map(row => ({
        date: row.snapshot_date.toISOString().slice(0, 10),
        results: (row.data && row.data.results) || [],
      })),
    });
  } catch (err) {
    console.error('[/api/history] failed:', err);
    res.status(500).json({ error: String(err.message || err) });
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
    'unit_turn_detail',
    'tenant_tickler',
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
  // Kick off cache warm-up in the background; don't block boot.
  setTimeout(() => warmCacheOnBoot().catch(err => console.warn('[warm] failed:', err)), 1000);
  // Also ensure we have a snapshot for today so trend charts have at least
  // one real data point. Skipped if today is already captured.
  setTimeout(() => ensureTodaySnapshot().catch(err => console.warn('[snapshot] today failed:', err)), 90 * 1000);
});

async function ensureTodaySnapshot() {
  const today = todayInLA();  // match the cron's timezone
  // We consider "today" captured only if EVERY report we snapshot has a row.
  // A partial earlier run (e.g. rate-limited) shouldn't block a re-run.
  const REPORTS_TO_SNAPSHOT_COUNT = 11;  // keep in sync with runDailySnapshot
  const existing = await pool.query(
    `SELECT COUNT(DISTINCT report)::int AS n FROM daily_snapshots WHERE snapshot_date = $1`,
    [today]
  );
  if (existing.rows[0].n >= REPORTS_TO_SNAPSHOT_COUNT) {
    console.log('[snapshot] today fully captured');
    return;
  }
  console.log(`[snapshot] today incomplete (${existing.rows[0].n}/${REPORTS_TO_SNAPSHOT_COUNT}) — running snapshot now`);
  await runDailySnapshot();
}
