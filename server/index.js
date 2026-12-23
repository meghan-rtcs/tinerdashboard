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

// ── Dashboard auth ────────────────────────────────────────────────────────
// Per-user accounts (dashboard_users table) with email + scrypt-hashed
// password. Auth is a signed, expiring HttpOnly cookie carrying the email.
//   DASHBOARD_PASSWORD — legacy shared password, used only to SEED the two
//                        initial users' passwords (they change them in-app)
//   SESSION_SECRET     — random key used to sign the session cookie
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;  // stay logged in for 30 days
const AUTH_COOKIE = 'tiner_auth';

// Optional staff sign-in (server/lib/rtcsStaff.js). Username "rtcs" plus
// RTCS_STAFF_PASSWORD. Unset or empty disables it and leaves email login as
// it was. The staff cookie uses this same cookie name and SESSION_SECRET as
// the salt, with a different token, so existing sessions stay valid. Loaded
// during startServer; a staff session also skips Team Performance and the
// admin-token gate.
let rtcsStaff = null;
function staffApi() {
  if (!rtcsStaff) throw new Error('RTCS staff module is not loaded');
  return rtcsStaff;
}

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
  property_group_directory: 'property_group_directory',
  general_ledger:       'general_ledger',
};
const ALLOWED_REPORTS = new Set(Object.keys(REPORT_MAP));

// Translate the GET query params (from the legacy frontend) into the
// nested JSON body the v2 API expects.
function buildV2Body(params) {
  const body = { paginate_results: false };
  if (params.as_of_date)  body.as_of_to = params.as_of_date;
  if (params.from_date)   body.from_date = params.from_date;
  if (params.to_date)     body.to_date = params.to_date;

  // work_order report: status filter uses numeric string codes
  // (0 New, 1 Estimate Requested, 2 Estimated, 9 Assigned, 3 Scheduled,
  //  6 Waiting, 8 Work Done, 12 Ready to Bill, 4 Completed, 5 Canceled,
  //  7 Completed No Need To Bill). Default is the 5 open codes, so the
  // frontend passes the full active set explicitly. status_date="all"
  // disables the report's default 3-month status-date window.
  if (params.work_order_statuses) {
    body.work_order_statuses = String(params.work_order_statuses)
      .split(',').map(s => s.trim()).filter(Boolean);
  }
  if (params.status_date) body.status_date = String(params.status_date);
  // Explicit status-date window (overrides the report's default 3-month
  // window) — used by the Team tab to reach closed WOs from earlier quarters.
  if (params.status_date_range_from) body.status_date_range_from = String(params.status_date_range_from);
  if (params.status_date_range_to)   body.status_date_range_to = String(params.status_date_range_to);

  // general_ledger: posted-date window + GL account filter (verified live
  // 2026-07-13 — from_date/to_date are IGNORED by this report, but
  // posted_on_from/to and gl_account_ids work; the account filter shrinks
  // the response from ~27 MB to a few hundred KB).
  if (params.posted_on_from) body.posted_on_from = String(params.posted_on_from);
  if (params.posted_on_to)   body.posted_on_to = String(params.posted_on_to);
  if (params.gl_account_ids) {
    body.gl_account_ids = String(params.gl_account_ids)
      .split(',').map(s => Number(s.trim())).filter(n => Number.isFinite(n));
  }

  // property_directory / unit_directory default to active-only. Hidden rows
  // are requested explicitly so offboarded properties can be matched and
  // excluded from ShowMojo metrics without entering active dashboards.
  if (params.property_visibility) body.property_visibility = String(params.property_visibility);
  if (params.unit_visibility) body.unit_visibility = String(params.unit_visibility);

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

// Serialize the full AppFolio request lifecycle, including response parsing.
// Merely spacing request start times still allows several large responses to
// finish and JSON.parse concurrently, which can exhaust the production heap.
let appFolioRequestChain = Promise.resolve();
function fetchFromAppFolio(report, params, attempt = 0) {
  const request = appFolioRequestChain.then(
    () => fetchFromAppFolioNow(report, params, attempt)
  );
  appFolioRequestChain = request.catch(() => {});
  return request;
}

async function fetchFromAppFolioNow(report, params, attempt = 0) {
  await throttle();
  const v2Name = REPORT_MAP[report] || report;
  const url = `https://${APPFOLIO_SUBDOMAIN}.appfolio.com/api/v2/reports/${v2Name}.json`;
  const body = buildV2Body(params);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60000);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: AUTH_HEADER,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error(`AppFolio ${report} timed out after 60 seconds`);
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
  // On 429 back off and retry up to 2 times. AppFolio's rate limiter is
  // bursty — even within our 2.3s gap we can get throttled if a separate
  // request stream (e.g. trends + snapshot in parallel) was hot.
  if (res.status === 429 && attempt < 2) {
    const backoff = 5000 * (attempt + 1);
    console.warn(`[appfolio] 429 on ${report}, backing off ${backoff}ms (attempt ${attempt + 1})`);
    await new Promise(r => setTimeout(r, backoff));
    return fetchFromAppFolioNow(report, params, attempt + 1);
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
  const ledgerJobs = [];
  for (let year = today.getUTCFullYear() - 1; year <= today.getUTCFullYear(); year++) {
    const lastQuarter = year === today.getUTCFullYear()
      ? Math.floor(today.getUTCMonth() / 3) + 1
      : 4;
    for (let quarter = 1; quarter <= lastQuarter; quarter++) {
      const startMonth = (quarter - 1) * 3;
      const from = `${year}-${String(startMonth + 1).padStart(2, '0')}-01`;
      const to = iso(new Date(Date.UTC(year, startMonth + 3, 0)));
      ledgerJobs.push([
        'general_ledger',
        { ...PAGINATE, posted_on_from: from, posted_on_to: to, gl_account_ids: '25,23,57,106,114' },
      ]);
    }
  }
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
    // Team Performance tab shapes (team.jsx :: useTeamData). Cache keys hash
    // the exact param set, so these MUST match what the browser sends or the
    // team tab pays ~6 cold AppFolio calls behind the 2.3s throttle.
    ['property_group_directory', { ...PAGINATE }],
    ['unit_vacancy',       { ...PAGINATE }],
    ['delinquency',        { ...PAGINATE }],
    ['lease_expirations',  { ...PAGINATE }],
    ['tenant_directory',   { ...PAGINATE }],
    // Quarter-sized ledger windows keep peak JSON parsing memory bounded.
    ...ledgerJobs,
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

// Session token payload is `exp|email|version` (email base64url'd). The
// version is checked against dashboard_users.sess_version on every request,
// so bumping that column revokes ALL of a user's outstanding sessions
// (done automatically on password change/reset).
function makeSessionToken(email, sessVersion) {
  const payload = `${Date.now() + SESSION_TTL_MS}|${Buffer.from(email).toString('base64url')}|${sessVersion}`;
  return `${payload}.${signSession(payload)}`;
}

// Returns { email, ver } if the signature/expiry are valid, else null.
// (Callers that need revocation safety must also check ver against the DB.)
function verifySessionToken(token) {
  if (!token) return null;
  const dot = token.lastIndexOf('.');
  if (dot < 0) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = signSession(payload);
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  const [expStr, emailB64, verStr] = payload.split('|');
  if (!expStr || !emailB64 || !verStr) return null;
  const exp = parseInt(expStr, 10);
  if (!Number.isFinite(exp) || exp <= Date.now()) return null;
  const ver = parseInt(verStr, 10);
  if (!Number.isFinite(ver)) return null;
  try {
    const email = Buffer.from(emailB64, 'base64url').toString('utf8');
    return email ? { email, ver } : null;
  } catch { return null; }
}

// ── User accounts ─────────────────────────────────────────────────────────
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64, SCRYPT_OPTS);
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  try {
    const [scheme, saltHex, hashHex] = String(stored || '').split(':');
    if (scheme !== 'scrypt') return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(String(password || ''), Buffer.from(saltHex, 'hex'), expected.length, SCRYPT_OPTS);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch { return false; }
}

const SEED_USERS = [
  { email: 'meghan@realtimeconsultingservices.com', role: 'admin' },
  { email: 'holly@tiner.com', role: 'admin' },
  { email: 'info@tiner.com', role: 'client' },
];

async function ensureUsersTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS dashboard_users (
      email         TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      role          TEXT NOT NULL DEFAULT 'client',
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  await pool.query(`ALTER TABLE dashboard_users ADD COLUMN IF NOT EXISTS sess_version INTEGER NOT NULL DEFAULT 1`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS password_resets (
      token_hash TEXT PRIMARY KEY,
      email      TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at    TIMESTAMPTZ
    )`);
  // Both original users are admins (owner decision 2026-08-11); fix up any
  // row created before that decision. Passwords are never touched here.
  await pool.query(`UPDATE dashboard_users SET role = 'admin' WHERE email = 'holly@tiner.com' AND role <> 'admin'`);
  // Seed missing users. Never overwrites an existing row, so password
  // changes always stick. DASHBOARD_PASSWORD applies ONLY to the view-only
  // info@ account (owner decision 2026-08-11); admins are seeded with a
  // random unguessable placeholder and set their own password via the
  // "Forgot password" email link.
  for (const u of SEED_USERS) {
    const seedPw = u.email === 'info@tiner.com'
      ? DASHBOARD_PASSWORD
      : crypto.randomBytes(32).toString('hex');
    if (!seedPw) continue;  // info@ is skipped if DASHBOARD_PASSWORD is unset
    await pool.query(
      `INSERT INTO dashboard_users (email, password_hash, role) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO NOTHING`,
      [u.email, hashPassword(seedPw), u.role]
    );
  }
}

// ── Team Performance password (shared, DB-backed, changeable in-app) ──────
// Separate from the per-user dashboard passwords. Seeded once from the
// TEAM_PERFORMANCE_PASSWORD secret; after that the DB value is authoritative.
async function ensureSettingsTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  const seed = process.env.TEAM_PERFORMANCE_PASSWORD || '';
  if (seed) {
    await pool.query(
      `INSERT INTO app_settings (key, value) VALUES ('team_password_hash', $1)
       ON CONFLICT (key) DO NOTHING`,
      [hashPassword(seed)]
    );
  }
  await pool.query(
    `INSERT INTO app_settings (key, value) VALUES ('team_password_ver', '1')
     ON CONFLICT (key) DO NOTHING`
  );
}

// Returns { hash, ver }. ver is bumped on every team-password change so all
// outstanding team tokens (which embed it) are revoked at once.
async function getTeamAuth() {
  const { rows } = await pool.query(
    `SELECT key, value FROM app_settings WHERE key IN ('team_password_hash', 'team_password_ver')`
  );
  const map = Object.fromEntries(rows.map(r => [r.key, r.value]));
  return {
    hash: map.team_password_hash || null,
    ver: parseInt(map.team_password_ver || '1', 10) || 1,
  };
}

async function setTeamPassword(password) {
  await pool.query(
    `INSERT INTO app_settings (key, value) VALUES ('team_password_hash', $1)
     ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now()`,
    [hashPassword(password)]
  );
  await pool.query(
    `UPDATE app_settings SET value = (value::int + 1)::text, updated_at = now()
     WHERE key = 'team_password_ver'`
  );
}

async function getUser(email) {
  const norm = String(email || '').trim().toLowerCase();
  if (!norm) return null;
  const { rows } = await pool.query('SELECT email, password_hash, role, sess_version FROM dashboard_users WHERE email = $1', [norm]);
  return rows[0] || null;
}

// Updates the password AND bumps sess_version, revoking every outstanding
// session for that user. Returns the new version.
async function setUserPassword(email, password) {
  const { rows } = await pool.query(
    'UPDATE dashboard_users SET password_hash = $2, updated_at = now(), sess_version = sess_version + 1 WHERE email = $1 RETURNING sess_version',
    [email, hashPassword(password)]
  );
  return rows.length ? rows[0].sess_version : null;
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

// ── Forgot password: emails the password to the owner's own Gmail inbox ──
// The Gmail connection can only send to itself (see server/mailer.js), so
// this cannot be abused to exfiltrate the password to a stranger — but it is
// still rate-limited hard: one email per scope per 5 minutes, globally.
const { sendEmail } = require('./mailer');
const { mountShowMojo, recordDomSnapshot } = require('./showmojo');
const { mountTally, ensureTallyTable, runLastFullWeek } = require('./tally');
const { mountNewAccounts } = require('./newaccounts');
const { mountLeadSimple } = require('./leadsimple');
const FORGOT_COOLDOWN_MS = 5 * 60 * 1000;
const RESET_TTL_MS = 30 * 60 * 1000;  // reset links live 30 minutes, single use

// Cooldown is enforced in Postgres (atomic conditional upsert) so it survives
// restarts and holds across multiple server instances.
async function ensureForgotTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS forgot_password_sends (
      scope   TEXT PRIMARY KEY,
      sent_at TIMESTAMPTZ NOT NULL
    )`);
}
// Atomically claims the cooldown slot for a scope. Returns true if claimed.
async function claimForgotSlot(scope) {
  const { rowCount } = await pool.query(`
    INSERT INTO forgot_password_sends (scope, sent_at) VALUES ($1, now())
    ON CONFLICT (scope) DO UPDATE SET sent_at = now()
    WHERE forgot_password_sends.sent_at < now() - ($2 || ' milliseconds')::interval
  `, [scope, FORGOT_COOLDOWN_MS]);
  return rowCount > 0;
}
async function releaseForgotSlot(scope) {
  await pool.query('DELETE FROM forgot_password_sends WHERE scope = $1', [scope]).catch(() => {});
}

// Canonical app origin for links in emails. NEVER derived from request
// headers (Host / X-Forwarded-Host are attacker-controlled and would let a
// forged forgot-password request route a victim's reset token to an
// attacker's domain). REPLIT_DOMAINS holds the dev domain in the workspace
// and the published domain in deployments; APP_BASE_URL overrides if set.
function appOrigin() {
  if (process.env.APP_BASE_URL) return process.env.APP_BASE_URL.replace(/\/$/, '');
  const domain = String(process.env.REPLIT_DOMAINS || '').split(',')[0].trim();
  return domain ? `https://${domain}` : null;
}

const sha256hex = (s) => crypto.createHash('sha256').update(s).digest('hex');

// POST /api/forgot-password { email } — emails a single-use reset link to
// that user's own address. The externally visible response is IDENTICAL for
// every account state (exists, unknown, cooldown, delivery failure) so the
// endpoint cannot be used to probe for valid emails; failures are only logged.
app.post('/api/forgot-password', express.json(), async (req, res) => {
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  if (!email) return res.status(400).json({ error: 'Enter your email address first.' });
  const generic = { ok: true, message: 'If that email has an account, a reset link is on its way.' };
  try {
    // Claim the cooldown slot for ANY submitted address (known or not) so
    // timing/response differences don't leak whether the account exists.
    const claimed = await claimForgotSlot('user:' + email);
    const user = claimed ? await getUser(email) : null;
    if (user) {
      const origin = appOrigin();
      if (!origin) throw new Error('No canonical app origin configured (APP_BASE_URL / REPLIT_DOMAINS)');
      const token = crypto.randomBytes(32).toString('base64url');
      await pool.query(
        `INSERT INTO password_resets (token_hash, email, expires_at) VALUES ($1, $2, now() + ($3 || ' milliseconds')::interval)`,
        [sha256hex(token), user.email, RESET_TTL_MS]
      );
      await sendEmail(
        user.email,
        'Reset your Tiner Operations Dashboard password',
        `Someone requested a password reset for ${user.email} on the Tiner Operations Dashboard.\r\n\r\n` +
        `Set a new password here (link expires in 30 minutes, works once):\r\n\r\n    ${origin}/reset?token=${token}\r\n\r\n` +
        `If this wasn't you, you can ignore this email — your password is unchanged.`
      );
      console.log(`[auth] password reset email sent for ${user.email}`);
    }
    res.json(generic);
  } catch (err) {
    console.error('[auth] forgot-password failed:', err.message || err);
    res.json(generic);  // same response — never reveal internal outcome
  }
});

// Small server-rendered page for setting a new password from a reset link.
function resetPage(token, error) {
  return authShell('Set a new password', `
    <h1>Set a new password</h1>
    <p class="hint">Choose a new password for your account.</p>
    ${error ? `<div class="err">${error}</div>` : ''}
    <form method="POST" action="/api/reset-password">
      <input type="hidden" name="token" value="${token.replace(/[^A-Za-z0-9_-]/g, '')}"/>
      <label for="password">New password (at least 8 characters)</label>
      <input id="password" name="password" type="password" autocomplete="new-password" minlength="8" autofocus required/>
      <label for="confirm" style="margin-top:12px">Confirm new password</label>
      <input id="confirm" name="confirm" type="password" autocomplete="new-password" minlength="8" required/>
      <button type="submit">Save password</button>
    </form>`);
}

app.get('/reset', (req, res) => {
  const token = String(req.query.token || '');
  res.set('Cache-Control', 'no-store');
  if (!token) return res.status(400).type('html').send(authShell('Invalid link', '<h1>Invalid link</h1><p class="hint">This reset link is malformed. Request a new one from the sign-in page.</p>'));
  res.type('html').send(resetPage(token, null));
});

app.post('/api/reset-password', express.urlencoded({ extended: false }), async (req, res) => {
  const token = String((req.body && req.body.token) || '');
  const password = String((req.body && req.body.password) || '');
  const confirm = String((req.body && req.body.confirm) || '');
  if (!token) return res.status(400).type('html').send(resetPage('', 'Missing reset token.'));
  if (password.length < 8) return res.status(400).type('html').send(resetPage(token, 'Password must be at least 8 characters.'));
  if (password !== confirm) return res.status(400).type('html').send(resetPage(token, 'Passwords do not match.'));
  try {
    const team = await getTeamAuth();
    if (team.hash && verifyPassword(password, team.hash)) {
      return res.status(400).type('html').send(resetPage(token, 'Your sign-in password must be different from the Team Performance password.'));
    }
    // Atomically consume the token: only one UPDATE can win.
    const { rows } = await pool.query(
      `UPDATE password_resets SET used_at = now()
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
       RETURNING email`,
      [sha256hex(token)]
    );
    if (!rows.length) {
      return res.status(400).type('html').send(authShell('Link expired', '<h1>Link expired</h1><p class="hint">This reset link is invalid, expired, or already used. Request a new one from the sign-in page.</p><a href="/login" style="font-size:14px;color:var(--maroon)">Back to sign in</a>'));
    }
    await setUserPassword(rows[0].email, password);
    console.log(`[auth] password reset completed for ${rows[0].email}`);
    res.type('html').send(authShell('Password updated', '<h1>Password updated</h1><p class="hint">Your new password is saved. You can sign in now.</p><a href="/login" style="font-size:14px;color:var(--maroon)">Go to sign in</a>'));
  } catch (err) {
    console.error('[auth] reset-password failed:', err.message || err);
    res.status(503).type('html').send(resetPage(token, 'Something went wrong. Please try again.'));
  }
});

// Shared shell for the small server-rendered auth pages (sign-in, reset).
function authShell(title, inner) {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Tiner Operations Dashboard — ${title}</title>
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
  <div class="card">
    <div class="brand">TINER</div>
    <div class="sub">Real Estate Services</div>
    ${inner}
  </div>
</body></html>`;
}

function loginPage(error) {
  // Username field only when staff login is enabled. No hint text. A blank
  // username still submits email + password exactly as before.
  const staffOn = staffApi().staffLoginEnabled();
  const usernameField = staffOn ? `
      <label for="u">Username</label>
      <input id="u" name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false"/>
  ` : '';
  const usernameScript = staffOn ? `
  <script>
    (function () {
      var u = document.getElementById('u');
      var email = document.getElementById('email');
      var btn = document.querySelector('form button[type="submit"]');
      function sync() { email.required = !String(u.value || '').trim(); }
      u.addEventListener('input', sync);
      if (btn) btn.addEventListener('click', sync);
    })();
  </script>` : '';
  return authShell('Sign in', `
    <h1>Operations Dashboard</h1>
    <p class="hint">Sign in with your email and password.</p>
    ${error === 'locked'
      ? '<div class="err">Too many attempts. Please wait a minute and try again.</div>'
      : (error ? '<div class="err">Incorrect email or password. Please try again.</div>' : '')}
    <form method="POST" action="/api/login">
      ${usernameField}
      <label for="email"${staffOn ? ' style="margin-top:12px"' : ''}>Email</label>
      <input id="email" name="email" type="email" autocomplete="${staffOn ? 'email' : 'username'}" autofocus required/>
      <label for="password" style="margin-top:12px">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required/>
      <button type="submit">Sign in</button>
    </form>
    <div style="margin-top:14px;text-align:center">
      <a href="#" id="forgot" style="font-size:13px;color:var(--maroon);text-decoration:none">Forgot password?</a>
      <div id="forgot-msg" style="font-size:12px;color:var(--muted);margin-top:6px"></div>
    </div>
  <script>
    document.getElementById('forgot').addEventListener('click', async (e) => {
      e.preventDefault();
      const msg = document.getElementById('forgot-msg');
      const email = document.getElementById('email').value.trim();
      if (!email) { msg.textContent = 'Enter your email above first.'; return; }
      msg.textContent = 'Sending…';
      try {
        const r = await fetch('/api/forgot-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
        const b = await r.json().catch(() => ({}));
        msg.textContent = r.ok ? (b.message || 'Reset link sent — check your inbox.') : (b.error || 'Could not send the email.');
      } catch { msg.textContent = 'Could not send the email.'; }
    });
  </script>
  ${usernameScript}`);
}

app.get('/login', (req, res) => {
  const cookie = getCookie(req, AUTH_COOKIE);
  if (verifySessionToken(cookie) || staffApi().isStaffSession(cookie, SESSION_SECRET)) {
    return res.redirect('/');
  }
  res.set('Cache-Control', 'no-store');
  const code = req.query.error === 'locked' ? 'locked' : (req.query.error === '1' ? 'bad' : null);
  res.status(200).type('html').send(loginPage(code));
});

function loginWantsJson(req) {
  return (req.get('content-type') || '').includes('application/json');
}

app.post('/api/login', express.json(), express.urlencoded({ extended: false }), async (req, res) => {
  if (!SESSION_SECRET) {
    return res.status(503).type('html').send('Login is not configured. Set SESSION_SECRET.');
  }
  const ip = req.ip || 'unknown';
  const body = req.body || {};
  const wantsJson = loginWantsJson(req);
  // Staff username is checked only when RTCS_STAFF_PASSWORD is set. Otherwise
  // the username is ignored and email + password below is the whole login.
  // Staff failures use the module's own limit and do not count toward the
  // email-login lock.
  const staffResult = staffApi().authenticateStaff(body.username, body.password, SESSION_SECRET, ip);
  if (staffResult.status === 'limited') {
    console.warn(`[auth] staff login limited for ${ip}`);
    if (wantsJson) return res.status(429).json({ error: 'Too many attempts. Try again later.' });
    return res.redirect('/login?error=locked');
  }
  if (staffResult.status === 'reject') {
    console.warn(`[auth] failed staff login from ${ip}`);
    if (wantsJson) return res.status(401).json({ error: 'Incorrect password.' });
    return res.redirect('/login?error=1');
  }
  if (staffResult.status === 'ok') {
    setAuthCookie(res, staffResult.token, Math.floor(SESSION_TTL_MS / 1000));
    if (wantsJson) return res.json({ ok: true });
    return res.redirect('/');
  }
  if (loginLockRemaining(ip) > 0) {
    console.warn(`[auth] login locked for ${ip}`);
    if (wantsJson) return res.status(429).json({ error: 'Too many attempts. Try again later.' });
    return res.redirect('/login?error=locked');
  }
  try {
    const user = await getUser(body.email);
    if (user && verifyPassword(body.password, user.password_hash)) {
      clearLoginFails(ip);
      setAuthCookie(res, makeSessionToken(user.email, user.sess_version), Math.floor(SESSION_TTL_MS / 1000));
      if (wantsJson) return res.json({ ok: true });
      return res.redirect('/');
    }
  } catch (err) {
    console.error('[auth] login failed:', err.message || err);
    return res.status(503).type('html').send('Sign-in is temporarily unavailable. Please try again.');
  }
  recordLoginFail(ip);
  console.warn(`[auth] failed login from ${ip}`);
  if (wantsJson) return res.status(401).json({ error: 'Incorrect email or password.' });
  return res.redirect('/login?error=1');
});

app.post('/api/logout', (req, res) => {
  setAuthCookie(res, '', 0);
  res.json({ ok: true });
});

async function requireAuth(req, res, next) {
  if (!SESSION_SECRET) {
    return res.status(503).json({ error: 'Auth not configured: set SESSION_SECRET.' });
  }
  const cookie = getCookie(req, AUTH_COOKIE);
  // Staff token is not a user session. Checked first so it is never mistaken
  // for one, and so no database user is required.
  if (staffApi().isStaffSession(cookie, SESSION_SECRET)) {
    req.staff = true;
    req.userEmail = 'rtcs';
    req.userRole = 'admin';
    return next();
  }
  const sess = verifySessionToken(cookie);
  if (sess) {
    // Revocation check: the token's version must match the user's current
    // sess_version (bumped on every password change/reset).
    try {
      const user = await getUser(sess.email);
      if (user && user.sess_version === sess.ver) {
        req.userEmail = user.email;
        req.userRole = user.role;
        return next();
      }
    } catch (err) {
      console.error('[auth] session check failed:', err.message || err);
      return res.status(503).json({ error: 'Please try again later.' });
    }
  }
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Unauthorized' });
  return res.redirect('/login');
}

// Everything registered below this line requires a valid session.
app.use(requireAuth);

// Admin-only guard (runs after requireAuth, so req.userRole is set).
// Normal users cannot change passwords or reach Team Performance.
function requireAdminUser(req, res, next) {
  if (req.userRole === 'admin') return next();
  if (req.path.startsWith('/api/')) return res.status(403).json({ error: 'Admin access required.' });
  return res.redirect('/');
}

// ── Account: who am I + change password ──────────────────────────────────
app.get('/api/me', async (req, res) => {
  // staff: true is the only addition, and only for a staff session. The
  // page reads it and skips the Team Performance password prompt.
  if (req.staff) return res.json({ email: 'rtcs', role: 'admin', staff: true });
  try {
    const user = await getUser(req.userEmail);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    res.json({ email: user.email, role: user.role });
  } catch (err) {
    res.status(503).json({ error: 'Please try again later.' });
  }
});

app.post('/api/change-password', requireAdminUser, express.json(), async (req, res) => {
  const current = String((req.body && req.body.current) || '');
  const next = String((req.body && req.body.next) || '');
  if (next.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  try {
    const user = await getUser(req.userEmail);
    if (!user || !verifyPassword(current, user.password_hash)) {
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }
    const team = await getTeamAuth();
    if (team.hash && verifyPassword(next, team.hash)) {
      return res.status(400).json({ error: 'Your sign-in password must be different from the Team Performance password.' });
    }
    const newVer = await setUserPassword(user.email, next);
    // All other sessions are now revoked; rotate THIS one so the user stays in.
    setAuthCookie(res, makeSessionToken(user.email, newVer), Math.floor(SESSION_TTL_MS / 1000));
    console.log(`[auth] password changed for ${user.email}`);
    res.json({ ok: true });
  } catch (err) {
    console.error('[auth] change-password failed:', err.message || err);
    res.status(503).json({ error: 'Please try again later.' });
  }
});

// Simple server-rendered account page (linked from the dashboard header).
app.get('/account', requireAdminUser, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.type('html').send(authShell('Account', `
    <h1>Account</h1>
    <p class="hint">Signed in as <strong>${req.userEmail}</strong></p>
    <div id="msg"></div>
    <form id="pwform">
      <label for="current">Current password</label>
      <input id="current" type="password" autocomplete="current-password" required/>
      <label for="next" style="margin-top:12px">New password (at least 8 characters)</label>
      <input id="next" type="password" autocomplete="new-password" minlength="8" required/>
      <label for="confirm" style="margin-top:12px">Confirm new password</label>
      <input id="confirm" type="password" autocomplete="new-password" minlength="8" required/>
      <button type="submit">Change password</button>
    </form>
    <h1 style="margin-top:28px;font-size:17px">Team Performance password</h1>
    <p class="hint">Shared password for the Team Performance tab. It must be different from dashboard sign-in passwords.</p>
    <div id="tmsg"></div>
    <form id="teamform">
      <label for="tcurrent">Current Team Performance password</label>
      <input id="tcurrent" type="password" autocomplete="off" required/>
      <label for="tnext" style="margin-top:12px">New password (at least 8 characters)</label>
      <input id="tnext" type="password" autocomplete="off" minlength="8" required/>
      <label for="tconfirm" style="margin-top:12px">Confirm new password</label>
      <input id="tconfirm" type="password" autocomplete="off" minlength="8" required/>
      <button type="submit">Change Team Performance password</button>
    </form>
    <div style="margin-top:14px;text-align:center">
      <a href="/" style="font-size:13px;color:var(--maroon);text-decoration:none">← Back to dashboard</a>
    </div>
  <script>
    document.getElementById('teamform').addEventListener('submit', async (e) => {
      e.preventDefault();
      const msg = document.getElementById('tmsg');
      const next = document.getElementById('tnext').value;
      if (next !== document.getElementById('tconfirm').value) {
        msg.innerHTML = '<div class="err">Passwords do not match.</div>'; return;
      }
      msg.textContent = '';
      try {
        const r = await fetch('/api/change-team-password', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ current: document.getElementById('tcurrent').value, next }) });
        const b = await r.json().catch(() => ({}));
        if (r.ok) {
          msg.innerHTML = '<div style="background:#eefaf0;color:#1e7a34;border:1px solid #bfe6c8;border-radius:8px;padding:9px 11px;font-size:13px;margin-bottom:16px">Team Performance password updated.</div>';
          e.target.reset();
        } else {
          msg.innerHTML = '<div class="err">' + (b.error || 'Could not change the password.') + '</div>';
        }
      } catch { msg.innerHTML = '<div class="err">Could not change the password.</div>'; }
    });
    document.getElementById('pwform').addEventListener('submit', async (e) => {
      e.preventDefault();
      const msg = document.getElementById('msg');
      const next = document.getElementById('next').value;
      if (next !== document.getElementById('confirm').value) {
        msg.innerHTML = '<div class="err">Passwords do not match.</div>'; return;
      }
      msg.textContent = '';
      try {
        const r = await fetch('/api/change-password', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ current: document.getElementById('current').value, next }) });
        const b = await r.json().catch(() => ({}));
        if (r.ok) {
          msg.innerHTML = '<div style="background:#eefaf0;color:#1e7a34;border:1px solid #bfe6c8;border-radius:8px;padding:9px 11px;font-size:13px;margin-bottom:16px">Password updated.</div>';
          e.target.reset();
        } else {
          msg.innerHTML = '<div class="err">' + (b.error || 'Could not change the password.') + '</div>';
        }
      } catch { msg.innerHTML = '<div class="err">Could not change the password.</div>'; }
    });
  </script>`));
});

// ── Team Performance: separate shared password + quarterly snapshots ──────
// The tab has its own password, stored (hashed) in app_settings and
// changeable from /account. A successful login returns a short-lived signed
// token which the frontend keeps in sessionStorage and sends on every
// /api/team request. Requires a dashboard session too (routes sit behind
// requireAuth).
const TEAM_TTL_MS = 12 * 60 * 60 * 1000;  // browser-session-ish: 12h max

function signTeam(payload) {
  return crypto.createHmac('sha256', SESSION_SECRET).update('team.' + payload).digest('hex');
}
// Team token payload is `exp|email|teamVer` (email base64url'd). Binding the
// user prevents replay by another account; the version check revokes every
// outstanding token whenever the team password changes.
function makeTeamToken(email, teamVer) {
  const payload = `${Date.now() + TEAM_TTL_MS}|${Buffer.from(email).toString('base64url')}|${teamVer}`;
  return `${payload}.${signTeam(payload)}`;
}
// Returns { email, ver } if signature/expiry are valid, else null.
function verifyTeamToken(token) {
  if (!token) return null;
  const dot = token.lastIndexOf('.');
  if (dot < 0) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = signTeam(payload);
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  const [expStr, emailB64, verStr] = payload.split('|');
  const exp = parseInt(expStr, 10);
  const ver = parseInt(verStr, 10);
  if (!Number.isFinite(exp) || exp <= Date.now() || !Number.isFinite(ver)) return null;
  try {
    const email = Buffer.from(emailB64 || '', 'base64url').toString('utf8');
    return email ? { email, ver } : null;
  } catch { return null; }
}

app.post('/api/team/login', requireAdminUser, express.json(), async (req, res) => {
  const lockKey = `team:${req.ip || 'unknown'}`;
  if (loginLockRemaining(lockKey) > 0) {
    return res.status(429).json({ error: 'Too many attempts. Please wait a few minutes and try again.' });
  }
  try {
    const team = await getTeamAuth();
    if (!team.hash) return res.status(503).json({ error: 'Team Performance password is not configured.' });
    if (!verifyPassword(String((req.body && req.body.password) || ''), team.hash)) {
      recordLoginFail(lockKey);
      console.warn(`[auth] failed team-password attempt by ${req.userEmail}`);
      return res.status(401).json({ error: 'Incorrect password.' });
    }
    clearLoginFails(lockKey);
    return res.json({ ok: true, token: makeTeamToken(req.userEmail, team.ver) });
  } catch (err) {
    console.error('[auth] team login failed:', err.message || err);
    return res.status(503).json({ error: 'Please try again later.' });
  }
});

// Change the shared Team Performance password. Requires the current team
// password, and the new one must differ from every dashboard sign-in
// password so the two layers stay independent.
app.post('/api/change-team-password', requireAdminUser, express.json(), async (req, res) => {
  const current = String((req.body && req.body.current) || '');
  const next = String((req.body && req.body.next) || '');
  if (next.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  const lockKey = `team:${req.ip || 'unknown'}`;
  if (loginLockRemaining(lockKey) > 0) {
    return res.status(429).json({ error: 'Too many attempts. Please wait a few minutes and try again.' });
  }
  try {
    const { hash } = await getTeamAuth();
    if (!hash || !verifyPassword(current, hash)) {
      recordLoginFail(lockKey);
      return res.status(401).json({ error: 'Current Team Performance password is incorrect.' });
    }
    clearLoginFails(lockKey);
    const { rows } = await pool.query('SELECT password_hash FROM dashboard_users');
    if (rows.some(r => verifyPassword(next, r.password_hash))) {
      return res.status(400).json({ error: 'The Team Performance password must be different from dashboard sign-in passwords.' });
    }
    await setTeamPassword(next);
    console.log(`[auth] team password changed by ${req.userEmail}`);
    res.json({ ok: true });
  } catch (err) {
    console.error('[auth] change-team-password failed:', err.message || err);
    res.status(503).json({ error: 'Please try again later.' });
  }
});

async function requireTeam(req, res, next) {
  // Staff is already unlocked. Do not require the team token, and do not
  // issue one — sign-out must not leave a team unlock behind.
  if (req.staff) return next();
  if (req.userRole !== 'admin') return res.status(403).json({ error: 'Admin access required.' });
  const tok = verifyTeamToken(req.get('X-Team-Token'));
  // Token must belong to THIS signed-in user and match the current team
  // password version (bumped on change → all old tokens die immediately).
  if (tok && tok.email === req.userEmail) {
    try {
      const team = await getTeamAuth();
      if (tok.ver === team.ver) return next();
    } catch (err) {
      console.error('[auth] team check failed:', err.message || err);
      return res.status(503).json({ error: 'Please try again later.' });
    }
  }
  return res.status(401).json({ error: 'Team authorization required.' });
}

// Quarter derivation is SERVER-side (America/Los_Angeles) so a client can only
// ever upsert the live current quarter — past quarters are frozen forever.
function currentQuarterLA() {
  const [y, m] = todayInLA().split('-').map(Number);
  return { year: y, quarter: Math.floor((m - 1) / 3) + 1 };
}

async function ensureTeamPerfTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS team_perf_snapshots (
      year       INT NOT NULL,
      quarter    INT NOT NULL,
      payload    JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (year, quarter)
    )
  `);
  // Per-EPM (property group) merit percentage override. Default is 4%;
  // the owner can raise a group to 5% for a given quarter to recognize
  // exceptional performance. Keyed by group + quarter so past quarters
  // keep whatever rate was awarded then.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS team_merit_rates (
      group_id   TEXT NOT NULL,
      year       INT NOT NULL,
      quarter    INT NOT NULL,
      rate       NUMERIC NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (group_id, year, quarter)
    )
  `);

  // ── Year-end bonus ────────────────────────────────────────────────────
  // Separate from quarterly merit pay: this is the annual discretionary
  // bonus for ALL staff, scored subjectively by a manager rather than
  // computed from AppFolio. Roster is maintained by hand here because
  // AppFolio has no employee record for non-EPM staff (accounting, HR,
  // maintenance coordinators, VAs).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bonus_employees (
      id              SERIAL PRIMARY KEY,
      name            TEXT NOT NULL,
      role            TEXT,
      hire_date       DATE,
      target_amount   NUMERIC,
      spot_bonus_paid NUMERIC NOT NULL DEFAULT 0,
      active          BOOLEAN NOT NULL DEFAULT TRUE,
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  // One row per employee per year. payload = {scores, comments, note,
  // eligibilityOverride}. JSONB rather than a column per category so the
  // rubric can change without a migration.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bonus_scores (
      year        INT NOT NULL,
      employee_id INT NOT NULL REFERENCES bonus_employees(id) ON DELETE CASCADE,
      payload     JSONB NOT NULL,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (year, employee_id)
    )
  `);
  // Per-year settings: model, pool amount, tenure tiers, eligibility rules,
  // finalizedAt. Keyed by year so last year's rules stay as they were.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bonus_config (
      year       INT PRIMARY KEY,
      payload    JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

/* ── Year-end bonus endpoints ──────────────────────────────────────────
 * All behind requireTeam (same password as Team Performance) because this
 * is compensation data. A year with finalizedAt set is read-only: writes
 * are rejected server-side, not just hidden in the UI. */

function bonusYearParam(v) {
  const y = Number(v);
  if (!Number.isInteger(y) || y < 2020 || y > 2100) return null;
  return y;
}

async function bonusYearFinalized(year) {
  const r = await pool.query(`SELECT payload FROM bonus_config WHERE year = $1`, [year]);
  return !!(r.rows[0] && r.rows[0].payload && r.rows[0].payload.finalizedAt);
}

// Everything the tab needs for one year in a single round trip.
app.get('/api/team/bonus', requireTeam, async (req, res) => {
  try {
    const year = bonusYearParam(req.query.year) || currentQuarterLA().year;
    const emps = await pool.query(
      `SELECT id, name, role, to_char(hire_date, 'YYYY-MM-DD') AS hire_date,
              target_amount, spot_bonus_paid, active
         FROM bonus_employees
        ORDER BY name ASC`
    );
    const sc = await pool.query(
      `SELECT employee_id, payload FROM bonus_scores WHERE year = $1`, [year]
    );
    const cfg = await pool.query(`SELECT payload FROM bonus_config WHERE year = $1`, [year]);
    const scores = {};
    for (const row of sc.rows) scores[row.employee_id] = row.payload;
    res.json({
      year,
      employees: emps.rows.map(e => ({
        ...e,
        target_amount: e.target_amount == null ? null : Number(e.target_amount),
        spot_bonus_paid: Number(e.spot_bonus_paid || 0),
      })),
      scores,
      config: cfg.rows[0] ? cfg.rows[0].payload : null,
    });
  } catch (err) {
    console.error('[bonus get] failed:', err);
    res.status(500).json({ error: err.message });
  }
});

// Upsert one employee. Omit id to create.
app.put('/api/team/bonus/employee', requireTeam, express.json(), async (req, res) => {
  try {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ error: 'name is required' });
    if (b.hire_date && !/^\d{4}-\d{2}-\d{2}$/.test(String(b.hire_date))) {
      return res.status(400).json({ error: 'hire_date must be YYYY-MM-DD' });
    }
    const num = (v) => (v == null || v === '' ? null : Number(v));
    const target = num(b.target_amount);
    const spot = num(b.spot_bonus_paid) || 0;
    if (target != null && (!Number.isFinite(target) || target < 0)) {
      return res.status(400).json({ error: 'target_amount must be a positive number' });
    }
    if (!Number.isFinite(spot) || spot < 0) {
      return res.status(400).json({ error: 'spot_bonus_paid must be a positive number' });
    }
    const vals = [name, b.role || null, b.hire_date || null, target, spot, b.active !== false];
    const r = b.id
      ? await pool.query(
          `UPDATE bonus_employees
              SET name = $1, role = $2, hire_date = $3, target_amount = $4,
                  spot_bonus_paid = $5, active = $6, updated_at = NOW()
            WHERE id = $7
        RETURNING id, name, role, to_char(hire_date, 'YYYY-MM-DD') AS hire_date,
                  target_amount, spot_bonus_paid, active`,
          [...vals, Number(b.id)]
        )
      : await pool.query(
          `INSERT INTO bonus_employees (name, role, hire_date, target_amount, spot_bonus_paid, active)
           VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, name, role, to_char(hire_date, 'YYYY-MM-DD') AS hire_date,
                  target_amount, spot_bonus_paid, active`,
          vals
        );
    if (!r.rows[0]) return res.status(404).json({ error: 'employee not found' });
    const e = r.rows[0];
    res.json({
      ok: true,
      employee: {
        ...e,
        target_amount: e.target_amount == null ? null : Number(e.target_amount),
        spot_bonus_paid: Number(e.spot_bonus_paid || 0),
      },
    });
  } catch (err) {
    console.error('[bonus employee] failed:', err);
    res.status(500).json({ error: err.message });
  }
});

// Removes the person and (via ON DELETE CASCADE) every year of their scores.
app.delete('/api/team/bonus/employee/:id', requireTeam, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'valid id is required' });
    await pool.query(`DELETE FROM bonus_employees WHERE id = $1`, [id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('[bonus employee delete] failed:', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/team/bonus/score', requireTeam, express.json({ limit: '256kb' }), async (req, res) => {
  try {
    const year = bonusYearParam(req.body && req.body.year);
    const employeeId = Number(req.body && req.body.employeeId);
    const entry = req.body && req.body.entry;
    if (year == null) return res.status(400).json({ error: 'valid year is required' });
    if (!Number.isInteger(employeeId)) return res.status(400).json({ error: 'valid employeeId is required' });
    if (!entry || typeof entry !== 'object') return res.status(400).json({ error: 'entry (object) is required' });
    if (await bonusYearFinalized(year)) {
      return res.status(409).json({ error: `${year} is finalized. Unlock the year before changing scores.` });
    }
    // Only accept 0/1/2/null per category — no free-form values reaching the math.
    const scores = {};
    for (const [k, v] of Object.entries(entry.scores || {})) {
      if (v === null || v === 0 || v === 1 || v === 2) scores[k] = v;
    }
    const comments = {};
    for (const [k, v] of Object.entries(entry.comments || {})) {
      comments[k] = String(v || '').slice(0, 2000);
    }
    const clean = {
      scores, comments,
      note: String(entry.note || '').slice(0, 4000),
      eligibilityOverride: entry.eligibilityOverride === true ? true
        : entry.eligibilityOverride === false ? false : null,
    };
    await pool.query(
      `INSERT INTO bonus_scores (year, employee_id, payload, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (year, employee_id) DO UPDATE
       SET payload = EXCLUDED.payload, updated_at = NOW()`,
      [year, employeeId, clean]
    );
    res.json({ ok: true, entry: clean });
  } catch (err) {
    console.error('[bonus score] failed:', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/team/bonus/config', requireTeam, express.json({ limit: '256kb' }), async (req, res) => {
  try {
    const year = bonusYearParam(req.body && req.body.year);
    const config = req.body && req.body.config;
    if (year == null) return res.status(400).json({ error: 'valid year is required' });
    if (!config || typeof config !== 'object') return res.status(400).json({ error: 'config (object) is required' });
    // A finalized year accepts exactly one change: clearing finalizedAt.
    if (await bonusYearFinalized(year) && config.finalizedAt) {
      return res.status(409).json({ error: `${year} is finalized. Unlock the year before changing settings.` });
    }
    if (config.model !== 'pool' && config.model !== 'target') {
      return res.status(400).json({ error: "model must be 'pool' or 'target'" });
    }
    if (!Array.isArray(config.tiers) || config.tiers.length === 0) {
      return res.status(400).json({ error: 'at least one tenure tier is required' });
    }
    await pool.query(
      `INSERT INTO bonus_config (year, payload, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (year) DO UPDATE
       SET payload = EXCLUDED.payload, updated_at = NOW()`,
      [year, config]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('[bonus config] failed:', err);
    res.status(500).json({ error: err.message });
  }
});

// Merit rate overrides: GET returns all of them (client indexes by
// group/year/quarter); PUT sets one. Only 0.04 and 0.05 are accepted —
// this is a recognition toggle, not a free-form rate editor.
app.get('/api/team/merit-rates', requireTeam, async (_req, res) => {
  try {
    const r = await pool.query(
      `SELECT group_id, year, quarter, rate FROM team_merit_rates`
    );
    res.json({ rates: r.rows.map(x => ({ groupId: x.group_id, year: x.year, quarter: x.quarter, rate: Number(x.rate) })) });
  } catch (err) {
    console.error('[team merit-rates] failed:', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/team/merit-rate', requireTeam, express.json(), async (req, res) => {
  try {
    const { groupId, year, quarter, rate } = req.body || {};
    const y = Number(year), q = Number(quarter), r = Number(rate);
    if (!groupId || typeof groupId !== 'string') return res.status(400).json({ error: 'groupId is required' });
    if (!Number.isInteger(y) || y < 2020 || y > 2100) return res.status(400).json({ error: 'valid year is required' });
    if (!Number.isInteger(q) || q < 1 || q > 4) return res.status(400).json({ error: 'quarter must be 1-4' });
    if (r !== 0.04 && r !== 0.05) return res.status(400).json({ error: 'rate must be 0.04 or 0.05' });
    await pool.query(
      `INSERT INTO team_merit_rates (group_id, year, quarter, rate, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (group_id, year, quarter) DO UPDATE
       SET rate = EXCLUDED.rate, updated_at = NOW()`,
      [groupId, y, q, r]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('[team merit-rate] failed:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/team/snapshot', requireTeam, express.json({ limit: '2mb' }), async (req, res) => {
  try {
    const payload = req.body && req.body.payload;
    if (!payload || typeof payload !== 'object') {
      return res.status(400).json({ error: 'payload (object) is required' });
    }
    const { year, quarter } = currentQuarterLA();
    await pool.query(
      `INSERT INTO team_perf_snapshots (year, quarter, payload, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (year, quarter) DO UPDATE
       SET payload = EXCLUDED.payload, updated_at = NOW()`,
      [year, quarter, payload]
    );
    res.json({ ok: true, year, quarter });
  } catch (err) {
    console.error('[team snapshot] failed:', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/team/snapshots', requireTeam, async (_req, res) => {
  try {
    const r = await pool.query(
      `SELECT year, quarter, payload, updated_at FROM team_perf_snapshots
       ORDER BY year ASC, quarter ASC`
    );
    res.json({ snapshots: r.rows });
  } catch (err) {
    console.error('[team snapshots] failed:', err);
    res.status(500).json({ error: err.message });
  }
});

// Month-end snapshot packages for the Team Performance delinquency KPI.
// AppFolio's API ignores every "as of" date param (verified 2026-07-15), so
// month-end delinquency comes from OUR daily_snapshots history. For each
// month-end of the current year we pick the nearest snapshot on/before it
// (within 7 days — beyond that the figure isn't honestly "month-end").
// Rows are trimmed to the fields the KPI math needs to keep payloads small.
app.get('/api/team/month-ends', requireTeam, async (_req, res) => {
  const REPORTS = ['delinquency', 'unit_vacancy', 'unit_directory'];
  const TOLERANCE_DAYS = 7;
  try {
    const today = todayInLA();
    const year = Number(today.slice(0, 4));
    const currentMonth = Number(today.slice(5, 7));
    const r = await pool.query(
      `WITH month_ends AS (
         SELECT (make_date($1::int, m, 1) + interval '1 month - 1 day')::date AS month_end
         FROM generate_series(1, $2::int) AS m
       ),
       complete_dates AS (
         SELECT snapshot_date
         FROM daily_snapshots
         WHERE report = ANY($4)
           AND NOT (params ? 'property_group_id')
         GROUP BY snapshot_date
         HAVING COUNT(DISTINCT report) = cardinality($4)
       ),
       picks AS (
         SELECT me.month_end,
                (SELECT MAX(cd.snapshot_date)
                   FROM complete_dates cd
                  WHERE cd.snapshot_date BETWEEN me.month_end - $3::int AND me.month_end
                ) AS snapshot_date
         FROM month_ends me
       ),
       chosen AS (
         SELECT p.month_end, p.snapshot_date, rep.report, snap.data
         FROM picks p
         CROSS JOIN unnest($4::text[]) AS rep(report)
         CROSS JOIN LATERAL (
           SELECT ds.data
           FROM daily_snapshots ds
           WHERE ds.snapshot_date = p.snapshot_date
             AND ds.report = rep.report
             AND NOT (ds.params ? 'property_group_id')
           ORDER BY ds.created_at DESC
           LIMIT 1
         ) snap
         WHERE p.snapshot_date IS NOT NULL
       )
       SELECT month_end, snapshot_date, report,
         CASE report
           WHEN 'delinquency' THEN (
             SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'property_id', x->'property_id',
               'delinquent_rent', x->'delinquent_rent',
               'tenant_status', x->'tenant_status',
               'move_in', x->'move_in',
               'name', x->'name',
               'unit', x->'unit'
             )), '[]'::jsonb)
             FROM jsonb_array_elements(COALESCE(data->'results', '[]'::jsonb)) x
           )
           WHEN 'unit_vacancy' THEN (
             SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'property_id', x->'property_id',
               'unit_status', x->'unit_status'
             )), '[]'::jsonb)
             FROM jsonb_array_elements(COALESCE(data->'results', '[]'::jsonb)) x
           )
           WHEN 'unit_directory' THEN (
             SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'property_id', x->'property_id',
               'rentable', x->'rentable'
             )), '[]'::jsonb)
             FROM jsonb_array_elements(COALESCE(data->'results', '[]'::jsonb)) x
           )
         END AS trimmed_rows
       FROM chosen
       ORDER BY month_end, report`,
      [year, currentMonth, TOLERANCE_DAYS, REPORTS]
    );
    const byMonthEnd = new Map();
    for (const row of r.rows) {
      const me = row.month_end.toISOString().slice(0, 10);
      if (!byMonthEnd.has(me)) {
        byMonthEnd.set(me, {
          monthEnd: me,
          snapshotDate: row.snapshot_date.toISOString().slice(0, 10),
        });
      }
      byMonthEnd.get(me)[row.report] = row.trimmed_rows || [];
    }
    const monthEnds = [...byMonthEnd.values()]
      .filter(pack => REPORTS.every(rep => Array.isArray(pack[rep])))
      .map(pack => ({
        monthEnd: pack.monthEnd,
        snapshotDate: pack.snapshotDate,
        delinquency: pack.delinquency,
        vacancy: pack.unit_vacancy,
        units: pack.unit_directory,
      }));
    res.json({ monthEnds });
  } catch (err) {
    console.error('[team month-ends] failed:', err);
    res.status(500).json({ error: err.message });
  }
});

// First date each unit was seen "Vacant-Unrented" in our snapshot history.
// AppFolio reports days_vacant = 0 for units that have never had a move-out
// (newly onboarded properties), which understates days on market. Our own
// daily snapshots give an honest lower bound: the unit has been vacant at
// least since the first snapshot that saw it vacant.
app.get('/api/team/vacancy-first-seen', requireTeam, async (_req, res) => {
  try {
    const r = await pool.query(
      `SELECT elem->>'unit_id' AS unit_id, MIN(snapshot_date)::text AS first_seen
       FROM daily_snapshots, jsonb_array_elements(data->'results') elem
       WHERE report = 'unit_vacancy'
         AND NOT (params ? 'property_group_id')
         AND lower(trim(elem->>'unit_status')) = 'vacant-unrented'
       GROUP BY 1`
    );
    const firstSeen = {};
    for (const row of r.rows) {
      if (row.unit_id) firstSeen[row.unit_id] = row.first_seen;
    }
    res.json({ firstSeen, historyStart: '2026-05-18' });
  } catch (err) {
    console.error('[team vacancy-first-seen] failed:', err);
    res.status(500).json({ error: err.message });
  }
});

// ShowMojo leasing metrics (token stays server-side; behind requireAuth).
mountShowMojo(app, '/api/showmojo', { pool, todayInLA });

// Weekly owner tally (behind requireAuth; POST /api/tally/run is session-admin only).
mountTally(app, { pool, requireAdminUser, todayInLA });

// New Accounts (time to market / time to rent) and LeadSimple Owner Leads (read-only). Both behind requireAuth.
mountNewAccounts(app, { pool, todayInLA });
mountLeadSimple(app, { requireAdminUser, todayInLA });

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
  if (req.staff) return next();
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
    'property_group_directory',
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

// Re-warm the cache daily after the snapshot: date-based param shapes (e.g.
// the team tab's quarter-to-date tickler window) change every day, and a
// changed param set is a brand-new cache key — without this, the first page
// load of the day pays cold AppFolio calls behind the 2.3s throttle.
cron.schedule('30 2 * * *', () => {
  warmCacheOnBoot().catch(err => console.error('[warm] daily re-warm failed:', err));
}, { timezone: 'America/Los_Angeles' });

// ShowMojo median days-on-market snapshot, 15 min after the 2:00 daily snapshot.
cron.schedule('15 2 * * *', () => {
  recordDomSnapshot().catch(err => console.error('[showmojo] dom snapshot failed:', err.message));
}, { timezone: 'America/Los_Angeles' });

// Weekly owner tally: Mondays 03:00 PT, an hour after the 02:00 daily snapshot (it reads applications and
// vacancy from that snapshot). Freezes the just-ended Mon–Sun week's DOM / market status.
cron.schedule('0 3 * * 1', () => {
  runLastFullWeek(pool, { todayLA: todayInLA() }).catch(err => console.error('[tally] weekly run failed:', err.message));
}, { timezone: 'America/Los_Angeles' });

async function startServer() {
  rtcsStaff = await import('./lib/rtcsStaff.js');
  // API routes must not race the tables they depend on after a deployment restart.
  await Promise.all([
    ensureTeamPerfTable(),
    ensureForgotTable(),
    ensureUsersTable(),
    ensureSettingsTable(),
    ensureTallyTable(pool),
  ]);
  // Production always listens. Skip the bind only when the test runner sets
  // NODE_ENV=test, or when an embed sets DASHBOARD_NO_LISTEN=1 and binds the
  // exported app itself. The warm and snapshot timers stay inside the listen
  // callback, so they do not run in that case either.
  if (process.env.NODE_ENV !== 'test' && process.env.DASHBOARD_NO_LISTEN !== '1') {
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
  }
}

const ready = startServer().catch(err => {
  console.error('[startup] failed:', err);
  if (process.env.NODE_ENV !== 'test' && process.env.DASHBOARD_NO_LISTEN !== '1') {
    process.exit(1);
  }
  throw err;
});

module.exports = { app, ready };

async function ensureTodaySnapshot() {
  const today = todayInLA();  // match the cron's timezone
  // We consider "today" captured only if EVERY report we snapshot has a row.
  // A partial earlier run (e.g. rate-limited) shouldn't block a re-run.
  const REPORTS_TO_SNAPSHOT_COUNT = 12;  // keep in sync with runDailySnapshot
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
