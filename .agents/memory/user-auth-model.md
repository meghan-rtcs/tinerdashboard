---
name: Per-user auth model
description: How dashboard sign-in, password reset, and Team tab access work after the 2026-08-11 move from shared passwords to user accounts.
---

Dashboard auth is PER-USER (dashboard_users table: email PK, scrypt hash, role,
sess_version), not the old shared password.

- DASHBOARD_PASSWORD secret is now ONLY used to seed the two initial users
  (meghan@realtimeconsultingservices.com = admin, holly@tiner.com = client);
  seeding never overwrites existing rows.
- TEAM_PERFORMANCE_PASSWORD is retired: any signed-in user exchanges their
  session for a team token at /api/team/login. Both users may view the tab
  (owner-confirmed 2026-08-11).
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
