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

# Renewal RATE (percentage) source of truth (revised 2026-07-15, user-driven)

Do NOT build the rate from `renewal_offers` alone — this client rarely uses the
offer workflow, so an offer-only rate showed "2 expiring / 2 renewed / 100%"
for a month with 60+ real renewals and the user flagged it as wrong.

**Rule:** hybrid rate. Renewed per month comes from
`tenant_directory.last_lease_renewal` (same source + dedupe as the renewals
trend card, so the two cards agree). Non-renewal outcomes (Did Not Renew /
MTM / Pending) can ONLY come from `renewal_offers`, bucketed by
`previous_lease_end` month; skip offer rows with status Renewed (already
counted via tenant_directory — adding them double-counts). Rate =
renewed ÷ (renewed + did_not_renew + mtm); pending shown but excluded;
0 denominator → pct null (n/a).

**Why:** `lease_expirations` cannot produce a historical rate (renewed leases
jump ~12mo forward and leave the report), and offer-only counts violate the
HONEST-data requirement. The hybrid rate is an UPPER BOUND (offer-less
move-outs are invisible) — say so in the UI callout.

**How to apply:**
- Filter to the toolbar period at MONTH granularity (compare YYYY-MM keys, not
  exact days — leases expire month-end, so a "up to today" same-month window
  would drop month-end events). renewal_offers ignores API date params; scope
  client-side.
- Skip undated offers (no `previous_lease_end`).
- UI columns: Month / Renewed / Did not renew / Rate; label "renewed of known
  outcomes".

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

# Retro renewals scoring (user-confirmed policy 2026-07-15)

A lease expiring in a PAST quarter is scored on whether renewal was decided
before expiration, rebuilt from tenant_directory: renewed = existing tenant
(move_in < lease_from) with lease_from in quarter (renewal start ≈ old
expiry); on time when last_lease_renewal <= lease_from. MTM holdovers
(lease_to in quarter, in the past, no newer lease) count AGAINST the score as
undecided — user explicitly chose this over treating MTM as decided or
excluding. Moved-out tenants are absent from the directory and can't be
counted (noted in UI). Live vs retro denominators intentionally differ
(forward-looking 60-day action window vs quarter-expiration reconstruction).
