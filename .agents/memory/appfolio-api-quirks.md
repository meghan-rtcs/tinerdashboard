---
name: AppFolio v2 report API quirks
description: Reports that ignore parameters or expose only partial data — verified live.
---

# Reports that ignore request parameters (verified 2026-07-07)

- `rental_applications`: IGNORES from_date/to_date entirely. Always returns a
  fixed rolling window of roughly the last 30 days (by `received`). No prior-
  period comparison or >30d trend is possible from this report. Date row
  field is `received` (ISO timestamp); statuses observed: New, Info Needed,
  In Review, In Screening, Decision Pending, Approved, Converting, Converted,
  Denied, Canceled.
- `work_order`: 15+ body shapes tested (statuses:[...] in Title/snake case,
  filters.statuses, filters.status, wo_status, status string, statuses:"all",
  statuses:["all"], US + ISO date ranges, even a bogus param) — ALL return the
  identical 479-row payload of open WOs in exactly 5 statuses: New, Assigned,
  Scheduled, Estimate Requested, Estimated. The endpoint silently accepts any
  body and applies a server-side hidden filter (open statuses only) that no
  parameter overrides. Fields like completed_on/work_completed_on exist on the
  rows, so the underlying report supports completed WOs — the lock is in
  AppFolio's API-side report config, possibly changeable by the account admin
  or AppFolio support, not via the request.
- `renewal_summary` (renewal_offers): ignores all date params (see
  appfolio-renewals.md).

**How to apply:** before promising any new filter/window on an AppFolio
report, verify live with a control test (e.g. request "Completed" and check
the response actually changes). Params are silently ignored, never rejected.

# Response shape

Some reports return a top-level JSON ARRAY instead of `{results: [...]}` when
called directly. Handle both: `Array.isArray(data) ? data : data.results`.

# Applications source of truth

As of July 2026 the business is OFF Aptly — applications must come from
AppFolio's rental_applications report only; never reintroduce Aptly.
