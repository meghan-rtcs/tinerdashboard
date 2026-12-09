# Tiner Operations Dashboard

Live operations dashboard for Tiner Real Estate Services, sourcing data from
AppFolio's Reports API. Built as a static React app (no build step) plus a
thin server-side proxy that handles AppFolio auth.

## Architecture

```
┌─────────────┐    fetch       ┌──────────────┐   Basic auth   ┌──────────┐
│  Dashboard  │  ───────────▶  │  Your proxy  │  ──────────▶   │ AppFolio │
│  (browser)  │  ◀───────────  │              │  ◀──────────   │ Reports  │
│             │     JSON       │              │     JSON       │   API    │
└─────────────┘                └──────────────┘                └──────────┘
```

The browser bundle never sees AppFolio credentials. All requests go to
`${TINER_CONFIG.apiBase}/<report_name>?<query>` — the proxy attaches the
`Authorization: Basic` header server-side and forwards to AppFolio.

## Project layout

```
.
├── index.html              entry point, loads scripts in order
├── config.js               runtime config (apiBase, thresholds, polling)
├── api.jsx                 AppFolio endpoint map + fetch wrapper + transforms
├── data.jsx                static UI config + empty-state shapes
├── app.jsx                 main React app + async data hook
├── sections.jsx            top-level dashboard cards (Renewals, Delinq, …)
├── drawer.jsx              drill-down side panel
├── components.jsx          shared primitives (StatCard, Icon, fmt, …)
├── charts.jsx              line / area / donut chart components
├── tweaks-panel.jsx        in-page tweaks toolbar (preview-only)
├── styles.css              all styling
└── README.md               you are here
```

## Wiring up AppFolio

### 1. Get AppFolio API credentials

In AppFolio, go to **Settings → Integrations → API Access** and create a
client. Save the `client_id` and `client_secret` and note your subdomain
(e.g. `tiner` in `https://tiner.appfolio.com`).

### 2. Stand up the proxy

The proxy needs to:

1. Listen at `/api/appfolio/<report>?…`
2. Forward to `https://<subdomain>.appfolio.com/api/v0/reports/<report>.json?…`
3. Attach `Authorization: Basic base64(client_id:client_secret)`
4. Return the JSON unchanged

Reference Node implementation:

```js
// proxy/server.js — example
import express from 'express';
import 'dotenv/config';

const app = express();
const AUTH = 'Basic ' + Buffer
  .from(`${process.env.APPFOLIO_CLIENT_ID}:${process.env.APPFOLIO_CLIENT_SECRET}`)
  .toString('base64');

app.get('/api/appfolio/:report', async (req, res) => {
  const url = new URL(
    `https://${process.env.APPFOLIO_SUBDOMAIN}.appfolio.com/api/v0/reports/${req.params.report}.json`
  );
  for (const [k, v] of Object.entries(req.query)) url.searchParams.set(k, v);

  try {
    const r = await fetch(url, { headers: { Authorization: AUTH, Accept: 'application/json' } });
    const text = await r.text();
    res.status(r.status).type('application/json').send(text);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

app.listen(process.env.PORT || 3000);
```

Adapt to your stack of choice (Rails, Lambda, Cloudflare Worker, etc.) —
the contract is just "forward GET with Basic auth".

### 3. Configure the dashboard

Edit `config.js`:

```js
window.TINER_CONFIG = {
  apiBase: '/api/appfolio',   // ← points at your proxy
  pollIntervalMs: 5 * 60 * 1000,
  trendMonths: 12,
  thresholds: { ... },
  user: { initials: 'MR', name: 'Mary Roe' },
};
```

Same-origin (`/api/appfolio`) is recommended so the browser doesn't need
CORS. If the proxy lives on a different host, set `apiBase` to the full
URL and configure CORS on the proxy.

### 4. Serve the static files

Any static host works — Vercel, Netlify, S3 + CloudFront, or your proxy
itself. Just make sure `apiBase` resolves to your proxy.

## AppFolio endpoint mapping

The dashboard maps each section to an AppFolio Reports API endpoint. See
`api.jsx` for the full map and per-report transforms.

| Dashboard section     | AppFolio endpoint        | Notes |
|-----------------------|--------------------------|-------|
| Portfolios dropdown   | `property_directory`     | Grouped by `property_group_name` |
| Lease Renewals        | `lease_expirations`, `renewal_offers` | Priority KPI |
| Delinquencies         | `delinquency`            | Aging buckets + balance ranges |
| Unit Turns            | `work_orders`            | Filtered to `category = "Unit Turn"` |
| Move-Ins              | `tenant_tickler`         | Count of `event = "Move-in"` in the last 30 days |
| Vacancy               | `unit_vacancy`, `unit_directory` | |
| Properties gained/lost| `property_directory`     | Reads `onboarded_at` / `offboarded_at` |

### Field-name customization

AppFolio reports vary by company config. The transforms in `api.jsx`
assume default column names (`total_balance`, `aging_0_30`, etc.). If
your reports use different names, edit the right-hand side of each
property in the transform functions. They're all small (~10 lines each).

### Trend charts

AppFolio reports return current snapshots, not history. For the 12-month
trend charts, `loadTrends()` calls each report once per month-end with
`as_of_date` set. Those responses don't change, so the proxy is a good
place to cache them (e.g. 24h TTL keyed on report + as_of_date).

## Filtering

The portfolio filter passes `property_group_id=<id>` on every request.
The date-range selector passes `from_date` / `to_date`. Both are wired
through `loadDashboard(portfolioId, rangeKey)` in `api.jsx`.

## Configurable thresholds

`config.js → thresholds` drives the red/amber flags:

```js
unitTurnDaysTarget: 14,       // turns over this are flagged red
moveInRushedMinutes: 5,       // under this = suspected click-through
moveInSlowHours: 24,          // over this = "delayed"
delinquencyBabyBalance: 200,  // under = "baby balance"
delinquencyLargeBalance: 1000,// over = "large balance"
```

Change these without touching code.

## Sign-in

Dashboard accounts are per person (email and password). `DASHBOARD_PASSWORD` only seeds the initial view-only account. Team Performance has its own password, seeded once from `TEAM_PERFORMANCE_PASSWORD`. `ADMIN_TOKEN` protects the snapshot run-now endpoint. `SESSION_SECRET` signs session cookies.

Optional RTCS staff sign-in: set `RTCS_STAFF_PASSWORD` in the server environment (never commit it). The sign-in page then shows a Username field. Username `rtcs` plus that password opens a full session — every tab and action, including Team Performance and admin features — without a database user. If `RTCS_STAFF_PASSWORD` is unset or empty, staff sign-in is disabled and the sign-in page stays email and password only.

After deploy, add `RTCS_STAFF_PASSWORD` to `.env` on the server, then `git pull`, `npm install` inside `server/`, and restart the process.

## Local development

```bash
# Terminal 1 — proxy
cd proxy
cp .env.example .env   # fill in AppFolio creds
npm install
npm start              # listens on :3000

# Terminal 2 — static server (anything works)
cd "Tiner Dashboard"
npx serve -p 5173      # browse http://localhost:5173
```

If the static server and proxy run on different ports, point `apiBase`
at the proxy's full URL and enable CORS on the proxy.

## What's not in this repo

- The proxy itself (above is a reference — drop it into `proxy/` or your
  preferred stack).
- AppFolio credentials. Use `.env` files; see `.env.example`.
