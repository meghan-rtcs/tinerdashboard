# Tiner Dashboard — Formulas Reference

Every number shown on the dashboard, with the exact calculation and the AppFolio field(s) it comes from.

## Configurable thresholds (`config.js`)

| Constant | Value | Used by |
|---|---|---|
| `unitTurnDaysTarget` | **14 days** | Unit Turns: flag any turn open more than this |
| `moveInRushedMinutes` | **5 min** | Move-Ins: under this = suspected click-through |
| `moveInSlowHours` | **24 hr** | Move-Ins: over this = delayed |
| `delinquencyBabyBalance` | **$200** | Delinquency: balances under this = "baby" |
| `delinquencyLargeBalance` | **$1,000** | Delinquency: balances at/above this = "large" |

---

## Lease Renewals
Source: AppFolio `renewal_offers` (last 12 months) + `lease_expirations`.

| Metric | Formula |
|---|---|
| `renewed` | count of offers where `status = "Renewed"` |
| `m2m_authorized` | count of offers where `status` matches `month to month` |
| `did_not_renew` | count of offers where `status` matches `did not renew` |
| `outstanding` (pending) | count of offers where `status` matches `pending` |
| `retained` | `renewed + m2m_authorized` |
| `decided` | `retained + did_not_renew`  *(pending excluded so in-flight offers don't drag the rate down)* |
| **Renewal rate** | `retained / decided × 100` |
| `prior_renewal_rate` | same formula on the prior period's offers |
| `expiring` | total offers issued in the window |
| `notice_given` | count of `lease_expirations` rows where `move_out` is set; falls back to `did_not_renew` count if AppFolio's `move_out` field isn't populated |

---

## Delinquencies
Source: AppFolio `delinquency` report. `delinquent_rent` excludes not-yet-due charges.

| Metric | Formula |
|---|---|
| `total_amount` (headline $) | sum of `delinquent_rent` across all rows |
| `total_tenants` | row count |
| `prior_total_amount` | prior period's `total_amount` (for the % delta) |
| `d0_30`, `d30_60`, `d60_90`, `d90` | sum of `00_to30`, `30_to60`, `60_to90`, `90_plus` columns |
| `baby_count` / `baby_amount` | rows where `0 < delinquent_rent < $200` — count and $ sum |
| `large_count` / `large_amount` | rows where `delinquent_rent ≥ $1,000` — count and $ sum |
| `evictions_count` / `eviction_amount` | rows where `in_collections` is yes/true/1 *(AppFolio doesn't expose eviction status — `in_collections` is the closest proxy)* |
| `subsidy_amount` | sum of `delinquent_subsidy_amount` across rows where it's > 0 |
| **Net (Pursuing) Delinquency** | `total_amount − eviction_amount − subsidy_amount` |
| `payment_plan_mtd` | count of rows where `payment_plan > 0` |
| `paid_in_full_mtd`, `partial_mtd`, `resolved_mtd` | not exposed by AppFolio — currently shown as 0 |

**Top-strip delta:** `(total_amount − prior_total_amount) / prior_total_amount × 100` (inverted: down is green).

---

## Unit Turns
Source: AppFolio `work_orders`, filtered to `work_order_type` containing "unit turn" (or non-null `unit_turn_id`).

A work order is:
- **Active** = no `completed_on` / `work_completed_on` / `canceled_on`
- **Completed** = `completed_on` (or `work_completed_on`) is set and not canceled

| Metric | Formula |
|---|---|
| `days_active` (per turn) | `today − created_at` (days, rounded) |
| `days_completed` (per turn) | `completed_on − created_at` |
| `in_progress` | count of active turns |
| `avg_days_active` | average of `days_active` over active turns |
| `completed_30d` | count of completed turns |
| **Avg Days Completed** | average of `days_completed` over completed turns |
| `over_14_count` | active turns where `days_active > 14` |
| `over_14_pct_completed` | `(completed turns where days_completed > 14) / completed_30d × 100` |

**Section flagged red** when `avg_days_completed > 14`.

---

## Move-Ins
*(Currently shown as "Coming soon — Aptly API". Numbers below are the formulas the section will use once the Aptly feed is wired up.)*

| Metric | Formula |
|---|---|
| `avg_minutes` | average of `(completed_at − started_at)` in minutes, over move-ins in the last 30 days |
| `completed_30d` | count of completed move-ins in the window |
| `rushed_count` (click-through) | move-ins under **5 minutes** start → completion |
| `under_2h` | move-ins from 5 min to 2 hr (healthy) |
| `between_2_24h` | 2 – 24 hr (slow) |
| `slow_count` (over_24h) | over **24 hr** (delayed) |

---

## Vacancy
Source: AppFolio `unit_vacancy` + `unit_directory`.

Predicates per unit:
- `isUnrented` = `unit_status` contains "Unrented"
- `isRented` = `unit_status` contains "Rented"
- `isReady` = `rent_ready = "Yes"`
- `isPosted` = `posted_to_website = "Yes"`
- `days_vacant` from the `days_vacant` field

| Metric | Formula |
|---|---|
| `total_units` | count of directory units where `rentable ≠ "No"` |
| `unrented` | count where `isUnrented` |
| `ready` | count where `isReady AND isUnrented` |
| `ready_30` | `isReady AND isUnrented AND days_vacant > 30` |
| `unrented_60` | `isUnrented AND days_vacant > 60` (flagged) |
| `rented_vacant` | count where `isRented` (leased but not yet moved in) |
| `posted_to_website` | count where `isPosted AND isUnrented` |
| `avg_days_vacant_ready` | average of `days_vacant` across rent-ready unrented units |
| **Occupancy %** | `(total_units − unrented) / total_units × 100` |

---

## Top-strip deltas (% change vs prior period)

| KPI | Delta formula | Direction |
|---|---|---|
| Lease Renewals | `renewal_rate − prior_renewal_rate` (percentage points) | up = good |
| Delinquency | `(total_amount − prior_total_amount) / prior_total_amount × 100` | down = good |
| Unit Turns | sparkline only (no point-in-time delta) | flagged when avg > 14 days |
| Move-Ins | sparkline only | flagged when `rushed_count ≥ 2` |

---

## Trend charts (12 months)

All trends now come from **our own `daily_snapshots` table** (written by the 2 AM PT cron), not from historical AppFolio queries — AppFolio's delinquency, vacancy, and lease-expiration reports ignore `as_of_to` and would return today's numbers 12 times.

For each rolling month, the chart uses the **latest snapshot whose date falls in that calendar month**. Months with no snapshot show as null/empty. The history grows by one real data point per day going forward.
