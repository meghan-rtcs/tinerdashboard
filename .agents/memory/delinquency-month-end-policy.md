---
name: Delinquency month-end scoring policy
description: How the Team Performance delinquency KPI is scored from month-end snapshots and why
---

Delinquency KPI is the paid-on-time % at each MONTH-END in the quarter, averaged. Target range labeled 80–90% but scored as a gte-80 floor (user policy text supports floor).

**Why:** AppFolio has no historical "as of" API (all as-of/date params are ignored), so month-end figures must come from our own `daily_snapshots` table (history began 2026-05-18).

**How to apply:**
- Server picks the nearest complete snapshot ≤7 days before each month-end; months without a close-enough snapshot are omitted (never fabricated) and listed as missing in the UI.
- Client applies the same filters as the live path: group filter + non-revenue-unit exclusion (`rentable: No`), occupied = units − unrented − vacant-rented, 3-day move-in grace against the snapshot's own date.
- Quarters with no snapshots: retro shows "can't be scored honestly"; live quarter falls back to today's figure, clearly labeled (fetch failure vs no month-end closed are distinguished).

## Vacancy days-on-market estimates
AppFolio `days_vacant` counts from last move-out, so never-occupied units (new onboardings, `last_move_out` null) report 0. The vacancy KPI estimates days for those from max(first date seen Vacant-Unrented in own snapshot history, days since `available_on`), shown with a `~` prefix. Units WITH a past move-out and 0 days are honest (just turned vacant) — never estimate those. Notice-Unrented (tenant still in place) shows no days.
