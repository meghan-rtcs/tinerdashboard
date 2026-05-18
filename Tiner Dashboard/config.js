/* Runtime config for the Tiner Dashboard.
 *
 * This file is loaded BEFORE the React app and sets window.TINER_CONFIG.
 * It is the single place to point the dashboard at your AppFolio proxy.
 *
 * For local dev: edit the values below directly.
 * For deploys:   replace this file at build/deploy time, or have your
 *                hosting layer rewrite the values.
 *
 * Why a proxy?  The AppFolio Reports API uses HTTP Basic auth with a
 * client_id / client_secret pair. Those credentials must never ship to
 * the browser. Stand up a tiny server (Node/Rails/Lambda/Cloudflare
 * Worker — anything) that:
 *
 *   1. Listens at  ${apiBase}/<endpoint>
 *   2. Forwards to https://<subdomain>.appfolio.com/api/v0/reports/<endpoint>.json
 *      with Authorization: Basic base64(client_id:client_secret)
 *   3. Returns the JSON response untouched.
 *
 * See README.md for a reference Node proxy.
 */
window.TINER_CONFIG = {
  // Base URL of YOUR AppFolio proxy. The dashboard calls
  //   `${apiBase}/<endpoint>?...query...`
  // for every report.
  apiBase: '/api/appfolio',

  // How often to refresh data automatically (ms). Set to 0 to disable.
  pollIntervalMs: 5 * 60 * 1000,

  // Number of months of history to load for trend charts.
  trendMonths: 12,

  // Thresholds used by the UI (also used by the data hygiene flags).
  thresholds: {
    unitTurnDaysTarget: 14,       // turns over this are flagged red
    moveInRushedMinutes: 5,       // under this = suspected click-through
    moveInSlowHours: 24,          // over this = delayed
    delinquencyBabyBalance: 200,  // under = "baby balance"
    delinquencyLargeBalance: 1000,// over = "large balance"
  },

  // Optional: pin which user is viewing — used for the avatar chip.
  user: { initials: 'MR', name: 'Mary Roe' },
};
