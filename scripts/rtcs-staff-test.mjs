// Staff sign-in, against the real Express app. Env is set before the server
// loads. A temporary Postgres database is created and removed at the end.
//
//   node scripts/rtcs-staff-test.mjs
//
// Covers: password set / unset / wrong, constant-time helper, existing user
// cookie and email login, Team Performance and admin-token locks, and the
// staff session seeing every property-group route. Runs every check, then
// exits non-zero if any failed.

import crypto from "crypto";
import { execFileSync } from "child_process";
import http from "http";
import { createRequire } from "module";

const require = createRequire(new URL("../server/package.json", import.meta.url));
const { Client } = require("pg");

const DB_PASS = "localdbpass";
const DB_USER = "rtcs_staff_test";
const DB_NAME = "rtcs_staff_" + process.pid;
const SESSION_SECRET = "staff-test-session-secret";
const COOKIE_NAME = "tiner_auth";
const CLIENT_EMAIL = "info@tiner.com";
const ADMIN_EMAIL = "admin@example.com";
const CLIENT_PASSWORD = "owner-password-test-value";
const ADMIN_PASSWORD = "admin-password-test-value";
const STAFF_PASSWORD = "staff-password-test-value";
const TEAM_PASSWORD = "team-password-test-value";
const ADMIN_TOKEN = "admin-token-test-value";
const SECRETS = [CLIENT_PASSWORD, ADMIN_PASSWORD, STAFF_PASSWORD, TEAM_PASSWORD, ADMIN_TOKEN, SESSION_SECRET];

function psql(sql, db = "postgres") {
  execFileSync("sudo", ["-u", "postgres", "psql", "-d", db, "-v", "ON_ERROR_STOP=1", "-c", sql], {
    stdio: ["ignore", "pipe", "pipe"],
  });
}

psql(`DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${DB_USER}') THEN
    CREATE ROLE ${DB_USER} LOGIN PASSWORD '${DB_PASS}';
  END IF;
END $$;`);
psql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${DB_NAME}' AND pid <> pg_backend_pid()`);
psql(`DROP DATABASE IF EXISTS ${DB_NAME}`);
psql(`CREATE DATABASE ${DB_NAME} OWNER ${DB_USER}`);

process.env.NODE_ENV = "test";
process.env.DASHBOARD_NO_LISTEN = "1";
process.env.DATABASE_URL = `postgres://${DB_USER}:${DB_PASS}@127.0.0.1:5432/${DB_NAME}`;
process.env.DASHBOARD_PASSWORD = CLIENT_PASSWORD;
process.env.RTCS_STAFF_PASSWORD = STAFF_PASSWORD;
process.env.TEAM_PERFORMANCE_PASSWORD = TEAM_PASSWORD;
process.env.ADMIN_TOKEN = ADMIN_TOKEN;
process.env.SESSION_SECRET = SESSION_SECRET;
process.env.APPFOLIO_CLIENT_ID = "";
process.env.APPFOLIO_CLIENT_SECRET = "";
process.env.APPFOLIO_SUBDOMAIN = "";
process.env.SHOWMOJO_TOKEN = "";
process.env.PORT = "0";

const leaks = [];
for (const method of ["log", "info", "warn", "error", "debug"]) {
  const orig = console[method].bind(console);
  console[method] = (...args) => {
    const text = args.map((a) => {
      if (typeof a === "string") return a;
      try { return JSON.stringify(a); } catch { return String(a); }
    }).join(" ");
    if (SECRETS.some((secret) => text.includes(secret))) leaks.push(method);
    orig(...args);
  };
}

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) {
    passed++;
    console.log("  ok  " + name);
  } else {
    failed++;
    console.error("  FAIL " + name + (extra ? " — " + extra : ""));
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt:${salt.toString("hex")}:${hash.toString("hex")}`;
}

function userToken(email, ver = 1) {
  const payload = `${Date.now() + 30 * 24 * 60 * 60 * 1000}|${Buffer.from(email).toString("base64url")}|${ver}`;
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

function request(port, { method = "GET", path: reqPath = "/", body = null, form = null, cookie = "", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    let data = null;
    const hdrs = { ...headers };
    if (body != null) {
      data = JSON.stringify(body);
      hdrs["Content-Type"] = "application/json";
      hdrs["Content-Length"] = Buffer.byteLength(data);
    } else if (form != null) {
      data = new URLSearchParams(form).toString();
      hdrs["Content-Type"] = "application/x-www-form-urlencoded";
      hdrs["Content-Length"] = Buffer.byteLength(data);
    }
    if (cookie) hdrs.Cookie = cookie;
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      method,
      path: reqPath,
      headers: hdrs,
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({
        status: res.statusCode,
        headers: res.headers,
        text: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

function cookiePair(res) {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const line = list.find((c) => c.startsWith(COOKIE_NAME + "="));
  return line ? line.split(";")[0] : "";
}

function pastLock(res) {
  return res.status !== 401 && res.status !== 403;
}

const staff = await import("../server/lib/rtcsStaff.js");

// ── Module ──────────────────────────────────────────────────────────────────
check("enabled when the env var is set", staff.staffLoginEnabled());
{
  const token = staff.staffSessionToken(SESSION_SECRET);
  const owner = userToken(CLIENT_EMAIL);
  check("token is stable and not a user token", token && token === staff.staffSessionToken(SESSION_SECRET) && token !== owner);
  check("staff cookie matches that token", staff.isStaffSession(token, SESSION_SECRET));
  check("user cookie is not a staff session", !staff.isStaffSession(owner, SESSION_SECRET));
  check("equal strings match", staff.constantTimeEqual("abc", "abc"));
  check("different lengths do not match", !staff.constantTimeEqual("a", "abcdef"));
  check("different values do not match", !staff.constantTimeEqual(STAFF_PASSWORD, CLIENT_PASSWORD));
}

{
  const ok = staff.authenticateStaff("  RTCS ", STAFF_PASSWORD, SESSION_SECRET, "unit-ok");
  check("username rtcs is case-insensitive and trimmed", ok.status === "ok" && ok.token === staff.staffSessionToken(SESSION_SECRET));
  const wrong = staff.authenticateStaff("rtcs", STAFF_PASSWORD + " ", SESSION_SECRET, "unit-wrong");
  check("password is not trimmed and a mismatch is rejected", wrong.status === "reject");
  const other = staff.authenticateStaff("someone@example.com", STAFF_PASSWORD, SESSION_SECRET, "unit-other");
  check("any other username leaves the existing login in charge", other.status === "disabled");
  const blank = staff.authenticateStaff("", STAFF_PASSWORD, SESSION_SECRET, "unit-blank");
  check("blank username leaves the existing login in charge", blank.status === "disabled");
}

{
  const key = "unit-limit";
  let last = null;
  for (let i = 0; i < staff.STAFF_FAILURE_LIMIT; i++) {
    last = staff.authenticateStaff("rtcs", "nope", SESSION_SECRET, key);
  }
  check("failures under the limit are rejects", last && last.status === "reject");
  const limited = staff.authenticateStaff("rtcs", STAFF_PASSWORD, SESSION_SECRET, key);
  check("the next attempt is limited even with the right password", limited.status === "limited");
  staff.resetStaffFailures();
}

{
  const prev = process.env.RTCS_STAFF_PASSWORD;
  process.env.RTCS_STAFF_PASSWORD = "";
  check("empty env disables staff login", !staff.staffLoginEnabled());
  check("empty env does not mint a token", staff.staffSessionToken(SESSION_SECRET) === "");
  check("empty env ignores the staff username", staff.authenticateStaff("rtcs", STAFF_PASSWORD, SESSION_SECRET, "unit-off").status === "disabled");
  delete process.env.RTCS_STAFF_PASSWORD;
  check("unset env disables staff login", !staff.staffLoginEnabled());
  check("unset env ignores the staff username", staff.authenticateStaff("rtcs", CLIENT_PASSWORD, SESSION_SECRET, "unit-off2").status === "disabled");
  process.env.RTCS_STAFF_PASSWORD = prev;
  check("restoring the env re-enables staff login", staff.staffLoginEnabled());
}

staff.resetStaffFailures();

// ── HTTP ────────────────────────────────────────────────────────────────────
const { app, ready } = await import("../server/index.js");
await ready;

const adminDb = new Client({ connectionString: process.env.DATABASE_URL });
await adminDb.connect();
await adminDb.query(
  `INSERT INTO dashboard_users (email, password_hash, role, sess_version)
   VALUES ($1, $2, 'admin', 1)
   ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'admin', sess_version = 1`,
  [ADMIN_EMAIL, hashPassword(ADMIN_PASSWORD)]
);
await adminDb.end();

const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const port = server.address().port;
const call = (opts) => request(port, opts);

try {
  const pageOn = await call({ path: "/login" });
  check("sign-in page shows a username field when staff login is on", pageOn.status === 200 && pageOn.text.includes('id="u"') && pageOn.text.includes(">Username<"));
  check("sign-in page keeps the existing hint and no staff hint", pageOn.text.includes("Sign in with your email and password.") && !/rtcs/i.test(pageOn.text) && !pageOn.text.includes(STAFF_PASSWORD));
  check("sign-in page still has email, password, and forgot password", pageOn.text.includes('id="email"') && pageOn.text.includes('id="password"') && pageOn.text.includes("Forgot password?"));

  const lockedPage = await call({ path: "/login?error=locked" });
  check("locked sign-in page keeps the existing rate-limit copy", lockedPage.text.includes("Too many attempts. Please wait a minute and try again."));

  const bad = await call({ method: "POST", path: "/api/login", body: { username: "rtcs", password: "wrong-password" } });
  check("wrong staff password is rejected", bad.status === 401 && !cookiePair(bad));
  check("wrong staff password response does not echo it", !bad.text.includes("wrong-password"));

  const clientAsStaff = await call({
    method: "POST", path: "/api/login",
    body: { username: "rtcs", email: CLIENT_EMAIL, password: CLIENT_PASSWORD },
  });
  check("staff username does not accept the client password", clientAsStaff.status === 401 && !cookiePair(clientAsStaff));

  const staffRes = await call({ method: "POST", path: "/api/login", body: { username: "rtcs", password: STAFF_PASSWORD } });
  const staffCookie = cookiePair(staffRes);
  check("staff login sets the staff token", staffRes.status === 200 && staffCookie === COOKIE_NAME + "=" + staff.staffSessionToken(SESSION_SECRET));
  check("staff cookie header does not contain the password", !JSON.stringify(staffRes.headers["set-cookie"] || "").includes(STAFF_PASSWORD));

  const clientRes = await call({ method: "POST", path: "/api/login", body: { email: CLIENT_EMAIL, password: CLIENT_PASSWORD } });
  const clientCookie = cookiePair(clientRes);
  check("email login still works", clientRes.status === 200 && clientCookie.startsWith(COOKIE_NAME + "=") && !clientCookie.endsWith(staff.staffSessionToken(SESSION_SECRET)));

  const adminRes = await call({ method: "POST", path: "/api/login", body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  const adminCookie = cookiePair(adminRes);
  check("admin email login still works", adminRes.status === 200 && adminCookie.startsWith(COOKIE_NAME + "="));

  const namedClient = await call({
    method: "POST", path: "/api/login",
    body: { username: "someone", email: CLIENT_EMAIL, password: CLIENT_PASSWORD },
  });
  check("a non-staff username still signs in with email", cookiePair(namedClient).startsWith(COOKIE_NAME + "=") && namedClient.status === 200);

  const blankUser = await call({
    method: "POST", path: "/api/login",
    body: { username: "", email: CLIENT_EMAIL, password: CLIENT_PASSWORD },
  });
  check("a blank username still signs in with email", cookiePair(blankUser).startsWith(COOKIE_NAME + "=") && blankUser.status === 200);

  const blankStaffPw = await call({
    method: "POST", path: "/api/login",
    body: { username: "", email: CLIENT_EMAIL, password: STAFF_PASSWORD },
  });
  check("a blank username does not accept the staff password", blankStaffPw.status === 401);

  const formClient = await call({
    method: "POST", path: "/api/login",
    form: { email: CLIENT_EMAIL, password: CLIENT_PASSWORD },
  });
  check("the browser form still redirects a client sign-in", formClient.status === 302 && (formClient.headers.location || "").endsWith("/") && cookiePair(formClient).startsWith(COOKIE_NAME + "="));

  const formStaff = await call({
    method: "POST", path: "/api/login",
    form: { username: "rtcs", password: STAFF_PASSWORD },
  });
  check("the browser form signs staff in and redirects", formStaff.status === 302 && cookiePair(formStaff) === COOKIE_NAME + "=" + staff.staffSessionToken(SESSION_SECRET));

  const formBad = await call({
    method: "POST", path: "/api/login",
    form: { username: "rtcs", password: "wrong-password" },
  });
  check("a wrong staff password on the form returns to the sign-in page", formBad.status === 302 && (formBad.headers.location || "").includes("/login?error=1") && !cookiePair(formBad));

  const prior = COOKIE_NAME + "=" + userToken(CLIENT_EMAIL, 1);
  const priorMe = await call({ path: "/api/me", cookie: prior });
  const priorBody = JSON.parse(priorMe.text);
  check("a previously issued user cookie is still accepted", priorMe.status === 200 && priorBody.email === CLIENT_EMAIL && priorBody.role === "client" && priorBody.staff !== true);

  const staffMe = await call({ path: "/api/me", cookie: staffCookie });
  const staffBody = JSON.parse(staffMe.text);
  check("staff session is signed in as admin and flagged staff", staffMe.status === 200 && staffBody.staff === true && staffBody.role === "admin" && staffBody.email === "rtcs");

  const clientMe = await call({ path: "/api/me", cookie: clientCookie });
  const clientBody = JSON.parse(clientMe.text);
  check("client session is not flagged staff", clientMe.status === 200 && clientBody.staff !== true && clientBody.role === "client");

  const adminMe = await call({ path: "/api/me", cookie: adminCookie });
  check("admin session is not flagged staff", adminMe.status === 200 && JSON.parse(adminMe.text).staff !== true && JSON.parse(adminMe.text).role === "admin");

  const staffPage = await call({ path: "/", cookie: staffCookie });
  check("staff session is served the dashboard", staffPage.status === 200 && staffPage.text.includes('id="root"') && !staffPage.text.includes(STAFF_PASSWORD), "status " + staffPage.status);
  const staffApp = await call({ path: "/app.jsx", cookie: staffCookie });
  check("staff dashboard reads the staff flag", staffApp.status === 200 && staffApp.text.includes("setStaff(!!b.staff)") && staffApp.text.includes("staff={staff}"));
  const staffTeam = await call({ path: "/team.jsx", cookie: staffCookie });
  check("team tab skips its password gate for staff", staffTeam.status === 200 && staffTeam.text.includes("if (!staff && !unlocked)"));
  const staffBonus = await call({ path: "/bonus.jsx", cookie: staffCookie });
  check("bonus tab skips its password gate for staff", staffBonus.status === 200 && staffBonus.text.includes("if (!staff && !unlocked)"));
  const clientPage = await call({ path: "/", cookie: clientCookie });
  check("client session is still served the dashboard", clientPage.status === 200 && clientPage.text.includes('id="root"'));
  const anonPage = await call({ path: "/" });
  check("anonymous page still redirects to sign-in", anonPage.status === 302 && (anonPage.headers.location || "").includes("/login"));

  const staffLoginRedirect = await call({ path: "/login", cookie: staffCookie });
  check("a staff session skips the sign-in page", staffLoginRedirect.status === 302);

  const teamRoutes = [
    ["/api/team/bonus", "GET"],
    ["/api/team/snapshots", "GET"],
    ["/api/team/merit-rates", "GET"],
    ["/api/team/month-ends", "GET"],
    ["/api/team/vacancy-first-seen", "GET"],
  ];
  for (const [reqPath] of teamRoutes) {
    const res = await call({ path: reqPath, cookie: staffCookie });
    check("staff can open " + reqPath + " without the team password", pastLock(res), "status " + res.status);
    const blocked = await call({ path: reqPath, cookie: clientCookie });
    check("client is still blocked from " + reqPath, blocked.status === 403, "status " + blocked.status);
    const needsToken = await call({ path: reqPath, cookie: adminCookie });
    check("admin without the team token is still blocked from " + reqPath, needsToken.status === 401, "status " + needsToken.status);
  }

  const teamLogin = await call({
    method: "POST", path: "/api/team/login", cookie: adminCookie,
    body: { password: TEAM_PASSWORD },
  });
  const teamToken = teamLogin.status === 200 ? JSON.parse(teamLogin.text).token : "";
  check("admin can still unlock Team Performance with its password", teamLogin.status === 200 && !!teamToken);
  const teamBad = await call({
    method: "POST", path: "/api/team/login", cookie: adminCookie,
    body: { password: "nope" },
  });
  check("a wrong team password is still rejected", teamBad.status === 401);
  const teamWithToken = await call({
    path: "/api/team/bonus", cookie: adminCookie,
    headers: { "X-Team-Token": teamToken },
  });
  check("admin team token still opens Team Performance", teamWithToken.status === 200);

  const clientTeam = await call({
    method: "POST", path: "/api/team/login", cookie: clientCookie,
    body: { password: TEAM_PASSWORD },
  });
  check("a client still cannot call team login", clientTeam.status === 403);

  const merit = await call({
    method: "PUT", path: "/api/team/merit-rate", cookie: staffCookie,
    body: { groupId: "g1", year: 2026, quarter: 1, rate: 0.05 },
  });
  check("staff can edit a merit rate", merit.status === 200 && JSON.parse(merit.text).ok === true);
  const snap = await call({
    method: "POST", path: "/api/team/snapshot", cookie: staffCookie,
    body: { payload: { groups: {} } },
  });
  check("staff can save a team snapshot", snap.status === 200 && JSON.parse(snap.text).ok === true);
  const bonusEmp = await call({
    method: "PUT", path: "/api/team/bonus/employee", cookie: staffCookie,
    body: { name: "Test Person" },
  });
  check("staff can edit bonus data", bonusEmp.status === 200 && JSON.parse(bonusEmp.text).ok === true);
  const empId = bonusEmp.status === 200 ? JSON.parse(bonusEmp.text).employee.id : "";
  if (empId) {
    const del = await call({ method: "DELETE", path: "/api/team/bonus/employee/" + empId, cookie: staffCookie });
    check("staff can delete the bonus row just created", del.status === 200);
  }

  const clientMerit = await call({
    method: "PUT", path: "/api/team/merit-rate", cookie: clientCookie,
    body: { groupId: "g1", year: 2026, quarter: 1, rate: 0.04 },
  });
  check("client still cannot edit a merit rate", clientMerit.status === 403);

  const staffAccount = await call({ path: "/account", cookie: staffCookie });
  check("staff can open the account page", staffAccount.status === 200 && staffAccount.text.includes("Team Performance password"));
  const clientAccount = await call({ path: "/account", cookie: clientCookie });
  check("client is still redirected away from the account page", clientAccount.status === 302 && (clientAccount.headers.location || "") === "/");

  const staffPwChange = await call({
    method: "POST", path: "/api/change-team-password", cookie: staffCookie,
    body: { current: "nope", next: "another-password-value" },
  });
  check("changing the team password still requires the current one", staffPwChange.status === 401);

  const anonRun = await call({ method: "POST", path: "/api/snapshots/run-now", body: {} });
  check("anonymous snapshot run is still rejected", anonRun.status === 401);
  const clientRun = await call({ method: "POST", path: "/api/snapshots/run-now", cookie: clientCookie, body: {} });
  check("client snapshot run is still rejected", clientRun.status === 401);
  const adminRun = await call({ method: "POST", path: "/api/snapshots/run-now", cookie: adminCookie, body: {} });
  check("admin session without the admin token is still rejected", adminRun.status === 401);
  const tokenRun = await call({
    method: "POST", path: "/api/snapshots/run-now", cookie: adminCookie,
    headers: { "X-Admin-Token": ADMIN_TOKEN },
    body: {},
  });
  check("admin token still gets past the admin gate", pastLock(tokenRun), "status " + tokenRun.status);
  const staffRun = await call({ method: "POST", path: "/api/snapshots/run-now", cookie: staffCookie, body: {} });
  check("staff session passes the admin-token gate", pastLock(staffRun) && !/Unauthorized/.test(staffRun.text), "status " + staffRun.status);

  const groups = await call({ path: "/api/appfolio/property_group_directory", cookie: staffCookie });
  check("staff can request property groups", pastLock(groups), "status " + groups.status);
  const clientGroups = await call({ path: "/api/appfolio/property_group_directory", cookie: clientCookie });
  check("client can still request property groups", pastLock(clientGroups), "status " + clientGroups.status);
  const anonGroups = await call({ path: "/api/appfolio/property_group_directory" });
  check("anonymous property groups are still rejected", anonGroups.status === 401);

  const dom = await call({ path: "/api/showmojo/dom_history", cookie: staffCookie });
  check("staff can open leasing history", pastLock(dom), "status " + dom.status);

  const anonDash = await call({ path: "/api/me" });
  check("anonymous session check is still rejected", anonDash.status === 401);

  const loggedOut = await call({ method: "POST", path: "/api/logout", cookie: staffCookie, body: {} });
  const cleared = JSON.stringify(loggedOut.headers["set-cookie"] || "");
  check("logout still expires the session cookie", loggedOut.status === 200 && cleared.includes(COOKIE_NAME + "="));
  const clientAfter = await call({ path: "/api/me", cookie: clientCookie });
  check("logout does not invalidate the client session", clientAfter.status === 200 && JSON.parse(clientAfter.text).email === CLIENT_EMAIL);

  process.env.RTCS_STAFF_PASSWORD = "";
  const pageOff = await call({ path: "/login" });
  check("with the env empty, the sign-in page has no username field", pageOff.status === 200 && !pageOff.text.includes('id="u"') && !pageOff.text.includes(">Username<") && pageOff.text.includes("Sign in with your email and password."));
  const disabledStaff = await call({ method: "POST", path: "/api/login", body: { username: "rtcs", password: STAFF_PASSWORD } });
  check("with the env empty, the staff password is rejected", disabledStaff.status === 401 && !cookiePair(disabledStaff));
  const disabledClient = await call({
    method: "POST", path: "/api/login",
    body: { username: "rtcs", email: CLIENT_EMAIL, password: CLIENT_PASSWORD },
  });
  check("with the env empty, email login still signs in", cookiePair(disabledClient).startsWith(COOKIE_NAME + "=") && disabledClient.status === 200);
  const staffCookieWhileOff = await call({ path: "/api/me", cookie: staffCookie });
  check("with the env empty, a staff cookie is no longer accepted", staffCookieWhileOff.status === 401);
  const clientWhileOff = await call({ path: "/api/me", cookie: prior });
  check("with the env empty, the user cookie is still accepted", clientWhileOff.status === 200);

  delete process.env.RTCS_STAFF_PASSWORD;
  const unsetStaff = await call({ method: "POST", path: "/api/login", body: { username: "rtcs", password: STAFF_PASSWORD } });
  check("with the env unset, the staff password is rejected", unsetStaff.status === 401);
  const unsetClient = await call({
    method: "POST", path: "/api/login",
    body: { username: "rtcs", email: CLIENT_EMAIL, password: CLIENT_PASSWORD },
  });
  check("with the env unset, email login still signs in", cookiePair(unsetClient).startsWith(COOKIE_NAME + "=") && unsetClient.status === 200);

  process.env.RTCS_STAFF_PASSWORD = STAFF_PASSWORD;
  const staffAgain = await call({ method: "POST", path: "/api/login", body: { username: "Rtcs", password: STAFF_PASSWORD } });
  check("restoring the env makes staff login work again", cookiePair(staffAgain) === COOKIE_NAME + "=" + staff.staffSessionToken(SESSION_SECRET));

  staff.resetStaffFailures();
  let limitedStatus = 0;
  for (let i = 0; i < staff.STAFF_FAILURE_LIMIT + 1; i++) {
    const res = await call({ method: "POST", path: "/api/login", body: { username: "rtcs", password: "nope-" + i } });
    limitedStatus = res.status;
    if (i < staff.STAFF_FAILURE_LIMIT) {
      check("staff failure " + (i + 1) + " is a 401", res.status === 401, "status " + res.status);
    }
  }
  check("further staff failures are rate-limited", limitedStatus === 429);
  const limitedRight = await call({ method: "POST", path: "/api/login", body: { username: "rtcs", password: STAFF_PASSWORD } });
  check("the right staff password stays limited", limitedRight.status === 429 && !cookiePair(limitedRight));
  const clientDuringLimit = await call({
    method: "POST", path: "/api/login",
    body: { email: CLIENT_EMAIL, password: CLIENT_PASSWORD },
  });
  check("email login is not rate-limited by staff failures", clientDuringLimit.status === 200 && cookiePair(clientDuringLimit).startsWith(COOKIE_NAME + "="));
  for (let i = 0; i < 3; i++) {
    const res = await call({ method: "POST", path: "/api/login", body: { email: CLIENT_EMAIL, password: "client-miss-" + i } });
    check("client failure " + (i + 1) + " is still a plain 401", res.status === 401);
  }

  check("passwords were not logged", leaks.length === 0, leaks.length + " console call(s)");
} finally {
  await new Promise((resolve) => server.close(resolve));
  try {
    psql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${DB_NAME}' AND pid <> pg_backend_pid()`);
    psql(`DROP DATABASE IF EXISTS ${DB_NAME}`);
  } catch { /* temp database */ }
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
