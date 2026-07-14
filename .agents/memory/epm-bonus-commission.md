---
name: EPM bonus = 4% fee-revenue commission
description: Bonus semantics for the Team Performance tab — 4% commission pool, gated by KPI targets (each hit unlocks an equal share).
---

The EPM bonus POOL is a 4% commission on quarterly fee revenue. Each KPI
that FULLY hits its target (Best tier, score 3 — lower tiers do not count)
unlocks an equal share of the pool (hit 3 of 5 → 3/5 of the commission).
KPIs with no data are excluded from the share denominator; if nothing is
scoreable (e.g. 2025 quarters) the unlocked amount is honestly null while
the pool still shows. Never reintroduce fixed dollar payouts per KPI.

Fee accounts (chart_of_accounts, verified live 2026-07-13): 4120 Late Fee
(income), 4020 Leasing Fee Income (income), 6300 Leasing Fee Expense,
6310 Lease Renewal Fee, 6090 Discounts Taken (preferred-vendor) — the
expense accounts sit on the PROPERTY's books, so company revenue =
debit − credit for those; income accounts = credit − debit.

**Why:** owner clarified (2026-07-14) the 4% commission replaces the
$1,000/quarter placeholder, and that KPIs gate it: each target hit unlocks
a share, only the top tier counts.

**How to apply:** any bonus/commission math must come from general_ledger
rows for those accounts filtered by post_date + property group. Old quarter
snapshots (pre-2026-07-14) stored earned/possible in DOLLARS; new ones store
score POINTS — only the earned/possible RATIO is comparable across eras.
