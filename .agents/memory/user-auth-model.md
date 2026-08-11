---
name: Per-user auth model
description: How dashboard sign-in, password reset, and Team tab access work after the 2026-08-11 move from shared passwords to user accounts.
---

Dashboard auth is PER-USER (dashboard_users table: email PK, scrypt hash, role,
sess_version), not the old shared password.

- Roles (owner decision 2026-08-11): meghan + holly are BOTH admin; a third
  "normal" user (role client, email TBD from Holly) sees only the Dashboard
  tab — no Account page/password change, no Team Performance (enforced
  server-side via requireAdminUser + requireTeam role check, and hidden in UI
  from /api/me role). NOTE: a plain `requireAdmin` already exists for
  ADMIN_TOKEN endpoints — don't reuse that name.

- DASHBOARD_PASSWORD secret is now ONLY used to seed the two initial users
  (meghan@realtimeconsultingservices.com = admin, holly@tiner.com = client);
  seeding never overwrites existing rows.
- Team Performance keeps its OWN shared password (owner requirement,
  2026-08-11): stored scrypt-hashed in app_settings (team_password_hash +
  team_password_ver), seeded once from TEAM_PERFORMANCE_PASSWORD, changeable
  from /account. Team tokens embed user email + team version — bound to the
  user and revoked when the team password changes. Team password must differ
  from dashboard passwords, enforced on BOTH sides (team change and dashboard
  change/reset). Team login shares the per-IP brute-force throttle.
- Session cookies embed `exp|email|sess_version`; sess_version is checked in
  the DB on every request and bumped on any password change/reset, revoking
  all outstanding sessions. Never make session validation purely stateless.
- Forgot-password emails a single-use 30-min reset link via the Gmail
  connection. Link origin must come from APP_BASE_URL/REPLIT_DOMAINS, never
  request Host headers (host-header injection steals reset tokens). Responses
  are identical for known/unknown emails (no enumeration).

**Why:** architect review flagged host-header injection, session
non-revocation, and enumeration on the first pass — keep these guarantees
when touching auth.
