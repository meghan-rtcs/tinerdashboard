---
name: EPM bonus = 4% fee-revenue commission
description: Bonus semantics for the Team Performance tab — commission is the bonus; KPIs are only a report card.
---

The EPM quarterly bonus IS a 4% commission on fee revenue — KPI scores are a
report card and never change the dollar amount. Never reintroduce dollar
payouts per KPI.

Fee accounts (chart_of_accounts, verified live 2026-07-13): 4120 Late Fee
(income), 4020 Leasing Fee Income (income), 6300 Leasing Fee Expense,
6310 Lease Renewal Fee, 6090 Discounts Taken (preferred-vendor) — the
expense accounts sit on the PROPERTY's books, so company revenue =
debit − credit for those; income accounts = credit − debit.

**Why:** owner clarified the 4% commission replaces the $1,000/quarter
placeholder; KPI-tied dollars would be dishonest.

**How to apply:** any bonus/commission math must come from general_ledger
rows for those accounts filtered by post_date + property group. Old quarter
snapshots (pre-2026-07-14) stored earned/possible in DOLLARS; new ones store
score POINTS — only the earned/possible RATIO is comparable across eras.
