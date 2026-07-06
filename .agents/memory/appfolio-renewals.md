---
name: AppFolio renewals tracking
description: Why renewal trends come from last_lease_renewal, not renewal_offers
---

# Renewal tracking source of truth

Track lease renewals per month from the `lease_expirations` report's
`last_lease_renewal` field (ISO `YYYY-MM-DD`), bucketed by month. Do NOT use
the `renewal_offers` report for renewal trends.

**Why:**
- This client does not reliably send renewal offer letters, so offer-based
  counts undercount real renewals. The operator wants HONEST data.
- AppFolio's `renewal_offers` report ignores BOTH `as_of_date` AND
  `from_date`/`to_date` — it returns the same rows regardless of params, so you
  cannot build a real point-in-time or windowed trend from it.
- `lease_expirations` is already snapshotted daily by cron; `last_lease_renewal`
  is populated on ~roughly half the rows and shows real month-to-month variation.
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
