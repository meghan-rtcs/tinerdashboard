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
(DEBIT side only — see below), 4020 Leasing Fee Income (income), 6300
Leasing Fee Expense, 6310 Lease Renewal Fee, 6090 Discounts Taken
(preferred-vendor) — the expense accounts sit on the PROPERTY's books, so
company revenue = debit − credit for those; income accounts = credit − debit.

4120 exception (verified vs Q2 2026 merit-pay spreadsheets, exact to the
penny for all 3 PMs): tenant late fees are credited to the property, then
swept to Tiner as a debit — company take = DEBIT total only; credit − debit
nets to ~$0 and is WRONG for this account.

Discounts (6090) can never exactly match the printed merit-pay sheets:
sheets use the cash-basis income statement (re-dates bill discounts to
payment date) while the API only honors posted_on filters — no cash-basis
param exists on general_ledger or income_statement_date_range (probed
2026-07-15). Gap is quarter-boundary timing only (~2–11% in Q2 2026).

**Why:** owner clarified (2026-07-14) the 4% commission replaces the
$1,000/quarter placeholder, and that KPIs gate it: each target hit unlocks
a share, only the top tier counts.

**How to apply:** any bonus/commission math must come from general_ledger
rows for those accounts filtered by post_date + property group. Old quarter
snapshots (pre-2026-07-14) stored earned/possible in DOLLARS; new ones store
score POINTS — only the earned/possible RATIO is comparable across eras.
