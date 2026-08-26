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
- `work_order`: the status filter is `work_order_statuses` — an array of
  NUMERIC STRING CODES, not status names: 0 New, 1 Estimate Requested,
  2 Estimated, 9 Assigned, 3 Scheduled, 6 Waiting, 8 Work Done,
  12 Ready to Bill, 4 Completed, 5 Canceled, 7 Completed No Need To Bill.
  Default is ["0","1","2","9","3"] (open only) — that's why name-based
  filters appeared "ignored". Also: default status-date window is 3 months
  (status_date_range_from/to, status_date picks which date; "all" disables
  the window — needed or older active WOs are hidden). Guessed param names
  are silently swallowed; `columns` IS honored, which is the control test
  proving the body is parsed.
- `renewal_summary` (renewal_offers): ignores all date params (see
  appfolio-renewals.md).
- `work_order` also IGNORES `from_date`/`to_date` (created-date filtering is
  not possible). `status_date=all` across ALL statuses returns ~49k rows —
  too heavy for the browser. Complete "every WO created in window" coverage
  without the weight: fetch ACTIVE statuses (0,1,2,9,3,6,8,12) with
  status_date=all (small set) PLUS closed statuses (4,5,7) with an explicit
  `status_date_range_from` back to the window start (a WO created in-window
  that's now closed was closed in-window, so its status date is inside the
  window), then merge deduped by `work_order_id`.
- `status_date_range_from`/`status_date_range_to` ARE honored (verified live
  2026-07-13: Jan-1 window returned 3,634 closed WOs vs ~1.9k default). An
  earlier "ignored" finding was the server proxy not forwarding those params
  — any new param must be whitelisted in the proxy's body builder, and the
  proxy caches by exact param hash, so a stale cache entry can mask a param
  change (bust by varying a param).
- `tenant_tickler` ignores date params (current window only — no history).
  To rebuild past move-ins, use `tenant_directory` (`move_in` per tenant,
  dedupe by `occupancy_id`); caveat: it only lists current/notice tenants,
  so past move-ins who already left are invisible.
- Retro-scoring past quarters: turns (unit_turn_detail) and renewals
  (lease_expirations renewal dates) are honestly reconstructable;
  delinquency/vacancy are point-in-time with no history — exclude them from
  past-quarter scoreable totals, never fake them. (New-tenancy WOs KPI was
  retired 2026-07-16 — filter via RETIRED_KPI_IDS in old snapshots.)
  `unit_turn_detail` history starts ~2025-06, so 2025 and earlier can't be
  rebuilt.

- `general_ledger` IGNORES `from_date`/`to_date` but HONORS `posted_on_from`/
  `posted_on_to` and `gl_account_ids` (array of numeric chart_of_accounts ids)
  — the account filter shrinks ~27 MB to a few hundred KB. Ledger is fully
  historical (reaches back ≥2025), so past-period money is always rebuildable.

**How to apply:** before promising any new filter/window on an AppFolio
report, verify live with a control test (e.g. request "Completed" and check
the response actually changes). Params are silently ignored, never rejected.

# Response shape

Some reports return a top-level JSON ARRAY instead of `{results: [...]}` when
called directly. Handle both: `Array.isArray(data) ? data : data.results`.

# Cached report concurrency

Large cached AppFolio reports must be read sequentially, even when PostgreSQL
already has every response. Parallel JSONB reads cause the Node PostgreSQL
driver to materialize several large documents simultaneously and can exhaust
the production VM heap. AppFolio background refreshes must also serialize the
entire request/response/JSON-parse lifecycle; spacing request starts is not
enough because slow responses can still finish together. Split long ledger
windows into quarter-sized cache entries and fetch each report/cache entry one
at a time.

**Why:** Parallel Team Performance cache reads repeatedly pushed the production
process to its heap limit and left Quarterly Merit Pay on an endless loader.

**How to apply:** caching reduces network latency, not JSON expansion memory.
For multi-report screens, queue large cache reads instead of using
`Promise.all`; use bounded date windows for high-volume reports. Inactive tabs
must abort their loaders so two data-heavy screens never compete in the
background.

# Applications source of truth

As of July 2026 the business is OFF Aptly — applications must come from
AppFolio's rental_applications report only; never reintroduce Aptly.
