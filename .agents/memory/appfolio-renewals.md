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
