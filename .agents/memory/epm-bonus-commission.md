---
name: EPM merit pay = 4-5% fee-revenue commission
description: Merit-pay semantics for the Team Performance tab — 4% commission on fee revenue earned regardless of KPIs; owner can award 5% per group per quarter.
---

EPM merit pay is a commission on quarterly fee revenue, earned REGARDLESS
of KPI results (owner reframed 2026-07-16: KPI scores are a report card
only, never a payout gate — do not reintroduce KPI gating or fixed dollar
payouts per KPI). Base rate 4%; the owner can award 5% for exceptional
performance per group per quarter (team_merit_rates table; rate values
restricted to 0.04/0.05). The retired "work orders in first 30 days" KPI
is filtered from old snapshots via RETIRED_KPI_IDS when recomputing scores.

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
$1,000/quarter placeholder; on 2026-07-16 the owner clarified it is merit
pay earned regardless of KPIs, with a per-quarter 5% award option.

**How to apply:** any bonus/commission math must come from general_ledger
rows for those accounts filtered by post_date + property group. Old quarter
snapshots (pre-2026-07-14) stored earned/possible in DOLLARS; new ones store
score POINTS — only the earned/possible RATIO is comparable across eras.
