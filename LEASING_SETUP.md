# Leasing metrics (ShowMojo) — setup notes

## What changed

| File | Change |
|---|---|
| `leasing.jsx` | New. All six leasing cards + the shared ShowMojo loader. |
| `proxy/showmojo.js` | New. Express routes under `/api/showmojo`, token stays server-side, 5 min cache, daily median-DOM snapshot. |
| `index.html` | Loads `leasing.jsx` after `addresses.jsx`. |
| `app.jsx` | Mounts `<LeasingSections/>` after the Applications card, before All Properties. |
| `config.js` | New `leasing` block (base URL, red thresholds, listing count, team link). |
| `styles.css` | `.lsg-*` block appended at the end. |

## Proxy wiring

1. Add to `.env`: `SHOWMOJO_TOKEN=<token from ShowMojo Settings > Listing Import>`
2. In the proxy entry file:

```js
import { mountShowMojo, recordDomSnapshot } from './showmojo.js';
mountShowMojo(app);   // after express() setup, before listen
```

3. Add the DOM snapshot to the existing 2 AM PT cron so the Median Days on Market trend grows one point per day:

```js
cron.schedule('5 2 * * *', recordDomSnapshot, { timezone: 'America/Los_Angeles' });
```

History defaults to `data/showmojo_dom_history.json`. If it should live in the `daily_snapshots` table instead, swap `readHistory()` and `writeHistory()` in `showmojo.js` and keep the route shape (`[{ date, median_dom }]`).

4. Prime the trend and confirm the token works: `curl -X POST http://localhost:3000/api/showmojo/dom_history/snapshot`

## ShowMojo API facts that shaped this

- The import doc we had only covers `POST /listings`. Reads come from the Report Export API: `POST https://showmojo.com/api/v3/reports/<report>` with `start_date` and `end_date`, header `Authorization: Token <token>`. Response is `{ response: { status, data: [rows] } }`.
- `detailed_prospect_data` is capped at a one week date range. That is the whole reason every card is "last 7 days". The loader calls it twice (past 7 and next 7 days) and dedupes on `showing_uid`, so upcoming showings are covered either way ShowMojo applies the date filter.
- `listing_performance` ignores dates and `high_level_metrics` is just totals, so neither is used.
- There is no historical days-on-market in ShowMojo. The trend is our own snapshot.
- Basic auth (login/password) is deprecated and stops working 2027-01-19. Token only.
- Photos come from `GET /api/v3/listings?status=STATUS_ACTIVE`, joined on `listing_uid` then address. If that call fails the card still renders, just without photos.

## Verify against live data before trusting the numbers

The status strings in `detailed_prospect_data` are account-specific. Pull one week of rows and check these regexes at the top of `leasing.jsx`:

```js
LSG_REJECTED_STATUS  = /reject|declin|denied|disqualif/i   // current_status
LSG_CANCELED_STATUS  = /cancel/i                           // current_status, also canceled_by non-empty
LSG_ON_MARKET_STATUS = /on.?market|active|available/i      // market_status in detailed_listing_data
```

Quick way: `curl "http://localhost:3000/api/showmojo/reports/detailed_prospect_data?start_date=2026-10-28&end_date=2026-11-04" | jq '[.[] | .current_status] | unique'`

## Formulas (add to FORMULAS.md)

Source: ShowMojo `detailed_prospect_data`, last 7 days.

| Metric | Formula |
|---|---|
| `requests` | rows with `showing_was_scheduled` yes or a `showtime`, plus rejected rows; showtime (or created_at) within last 7 days |
| `rejected` | requests where `current_status` matches rejected |
| `held` | requests not rejected, not canceled, `showtime` in the past |
| `no_shows` | held where `no_show` is yes |
| **Rejected rate** | `rejected / requests × 100` |
| **No-show rate** | `no_shows / held × 100` |
| Rejected per day | rejected bucketed by `showtime` date (fallback `created_at`) |
| Worst listing | address with most rejections, share = count / rejected |
| Funnel Total | rows with `created_at` in the last 7 days |
| Funnel Scheduled | Total with a showing booked and not rejected |
| Funnel Actual | Scheduled, not canceled, not no-show, showtime in the past |
| Agent upcoming | scheduled, not canceled/rejected, `showtime` in the future, grouped by `team_member`; sorted ascending; red dot when share < `agentLowSharePct` |

Source: ShowMojo `detailed_listing_data`, active listings only.

| Metric | Formula |
|---|---|
| **Median DOM** | median of `days_on_market` across on-market listings |
| Avg DOM | mean of the same |
| Longest on market | top N by `days_on_market`; badge = `(dom − avg) / avg × 100` |
| DOM trend | one stored median per day from the cron, plus today's live value |

No prior-period deltas on the 7-day cards: ShowMojo's one week cap on the prospect report means there is no week before to compare against.
