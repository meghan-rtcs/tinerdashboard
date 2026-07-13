---
name: AppFolio renewals tracking
description: Why renewal trends come from last_lease_renewal, not renewal_offers
---

# Renewal tracking source of truth

Track lease renewals per month from the `tenant_directory` report's
`last_lease_renewal` field (ISO `YYYY-MM-DD`), bucketed by month. Do NOT use
`lease_expirations` or `renewal_offers` for renewal trends.

**Why:**
- `lease_expirations` (lease_expiration_detail) only returns leases expiring in
  the next ~7 months and IGNORES `from_date`/`to_date` entirely (same rows for
  1-month, 6-month, and 24-month windows). A recently renewed lease gets a new
  expiry ~12 months out and drops out of the report, so recent months
  undercount ~90% (a systematic decaying-tail artifact: older months look fine
  because their renewals now expire inside the window).
- `tenant_directory` carries `last_lease_renewal` + `occupancy_id` +
  `property_id` for EVERY current tenant (statuses Current/Notice), no
  expiration window. Its monthly counts agree with lease_expirations for older
  months and stay honest for recent ones.
- Known bias (documented in UI): it is a current-state report, so a renewal by
  a tenant who later moved out disappears from history (survivorship bias) —
  acceptable vs the severe undercount.
- This client does not reliably send renewal offer letters, so offer-based
  counts undercount real renewals. The operator wants HONEST data.
- AppFolio's `renewal_offers` report ignores BOTH `as_of_date` AND
  `from_date`/`to_date` — it returns the same rows regardless of params, so you
  cannot build a real point-in-time or windowed trend from it.
- The operator explicitly chose to show renewal COUNTS per month and drop the
  renewal rate % entirely.

**How to apply:**
- Dedupe leases by `occupancy_id` (fallback `tenant_id|unit_id|last_lease_renewal`).
- Gate the renewals chart on its OWN month count (distinct months with
  renewals > 0), NOT the shared snapshot `history_months`. Renewals come from a
  single snapshot's dates, not accumulated daily history, so they must not
  inflate the gate that hides delinquency/vacancy/turn charts.

# Renewal RATE (percentage) source of truth

A per-month renewal PERCENTAGE can ONLY be built from `renewal_offers`
(`previous_lease_end` = came-due month, `status` = Renewed / Did Not Renew /
Pending / Month To Month). `lease_expirations` CANNOT produce a rate: when a
lease renews, its `lease_expires` jumps ~12 months forward, so a given month's
expiring set (forward-looking) and its renewed set (historical
`last_lease_renewal`) never line up — same-month renewed÷expiring is garbage
(future months ~0% renewed, past months ~0 expiring).

**How to apply (rate):**
- Bucket offers by `previous_lease_end` month; rate = Renewed ÷ expiring, where
  expiring = Renewed + Did Not Renew + MTM + Pending (all that came due that
  month). MTM and undecided count as non-renewals. expiring===0 → pct null (n/a).
- Filter client-side to the toolbar-selected period, but at MONTH granularity
  (compare YYYY-MM keys, not exact days). Leases expire on the last day of a
  month, so a same-month "up to today" window (current_month = e.g. Jul 1–6)
  would wrongly drop a Jul 30/31 expiration and leave the card empty by default.
  renewal_offers ignores API date params, so the fetch returns a wide window and
  the transform must scope it. The task spec requires "for the selected period."
- Skip undated offers (no `previous_lease_end`) — in practice ~26/64 offers are
  undated and all Pending offers were undated, so the rate reflects a small
  dated sample.
- Caveat to surface in UI: offer-less (informal) renewals are undercounted.
- NOTE: code review enforces the literal spec (renewed÷expiring, period-scoped,
  columns Expiring/Renewed/Rate) — do not substitute a "decided" denominator.

# lease_expirations `status` semantics (verified live 2026-07-13)

Observed values: `Eligible` (vast majority = no renewal action yet),
`Pending` (offer sent), `Renewed`, `Notice Given`, `Not Eligible`.
Month-to-month rows have `lease_expires` = null (`lease_expires_month` =
"Month-To-Month") so they never enter a date-window filter.

**How to apply (forward-looking "renewals decided" KPI):** for leases expiring
in the next N days, decided = status Renewed/Pending/Notice Given or
`move_out` set; exclude `Not Eligible` from the denominator. Renewed leases
drop out of the window naturally (new expiry ~12mo out), so the metric reads
"expiring leases with action underway" — denominator shrinks as work is done.
This is honest forward-looking; do NOT use it for historical rates (see above).
