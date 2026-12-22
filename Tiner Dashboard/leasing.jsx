/* Tiner — Leasing metrics (ShowMojo)
 *
 * Six cards appended to the single dashboard tab, all fed by ShowMojo's
 * Report Export API (v3) through the proxy (see proxy/showmojo.js):
 *
 *   1. Showings Conversion     rejected rate + no-show rate (last 7 days)
 *   2. Rejected Showings       7-day total, per-day line, worst listing
 *   3. Leads Funnel            total leads -> scheduled -> actual showings
 *   4. Median Days on Market   today's median + a daily trend line
 *   5. Longest on Market       top listings by days_on_market, vs average
 *   6. Agents with Least Showings  upcoming showings per team member
 *
 * ── Data sources ────────────────────────────────────────────────────────
 *
 *   GET {showmojoBase}/reports/detailed_prospect_data?start_date&end_date
 *       One row per prospect/showing: created_at, name, showtime, address,
 *       unit, listing_uid, showing_was_scheduled, showing_method, no_show,
 *       current_status, canceled_by, lead_source, team_member, showing_uid.
 *       ShowMojo caps this report at a ONE WEEK date range, which is exactly
 *       the "last 7 days" window these cards show. We call it twice (last 7
 *       days and next 7 days) and dedupe on showing_uid so "upcoming"
 *       showings are covered regardless of whether ShowMojo filters that
 *       report by created_at or by showtime.
 *
 *   GET {showmojoBase}/reports/detailed_listing_data
 *       One row per listing: address, unit, rent, market_status,
 *       last_on_market, days_on_market, short_url, listing_uid, team_members.
 *
 *   GET {showmojoBase}/listings?status=STATUS_ACTIVE          (optional)
 *       Only used to pull listing photos for the Longest on Market card.
 *       Non-fatal if it fails.
 *
 *   GET {showmojoBase}/dom_history?days=7                     (optional)
 *       Our own daily median-days-on-market snapshots, written by the proxy
 *       cron. ShowMojo has no historical DOM, so the trend line grows one
 *       point per day. Non-fatal if it fails.
 *
 * ── Status matching ─────────────────────────────────────────────────────
 * ShowMojo's current_status values are free text that vary by account
 * configuration. The regexes below are the ones to verify against live data
 * first; everything else is arithmetic on top of them.
 */

const { useState: uSLsg, useEffect: uELsg, useMemo: uMLsg, useCallback: uCLsg } = React;

const LSG_DAYS = 7;
const LSG_DAY_MS = 24 * 60 * 60 * 1000;

// Verify these against the live detailed_prospect_data rows.
const LSG_REJECTED_STATUS  = /reject|declin|denied|disqualif/i;
const LSG_CANCELED_STATUS  = /cancel/i;
const LSG_ON_MARKET_STATUS = /on.?market|active|available/i;
const LSG_OFF_MARKET_STATUS = /off.?market|inactive|rented|leased|deleted/i;

function lsgCfg() {
  const t = (window.TINER_CONFIG && window.TINER_CONFIG.leasing) || {};
  return {
    base: t.showmojoBase || '/api/showmojo',
    rejectedRateTarget: t.rejectedRateTarget != null ? t.rejectedRateTarget : 15,  // red at/above
    noShowRateTarget:   t.noShowRateTarget   != null ? t.noShowRateTarget   : 30,  // red at/above
    longestCount:       t.longestOnMarketCount || 6,
    agentLowSharePct:   t.agentLowSharePct != null ? t.agentLowSharePct : 15,      // red dot under this % of upcoming
    teamUrl:            t.teamUrl || 'https://showmojo.com/settings/team',
  };
}

/* ── small helpers ─────────────────────────────────────────────────── */

const lsgTruthy = (v) => {
  if (v === true || v === 1) return true;
  const s = String(v == null ? '' : v).trim().toLowerCase();
  return s === 'yes' || s === 'true' || s === '1' || s === 'y';
};

function lsgDate(v) {
  if (!v) return null;
  if (v instanceof Date) return isNaN(v) ? null : v;
  let s = String(v).trim();
  if (!s) return null;
  // ShowMojo format: "27 Oct 2026, 11:02PM  PST" (or date only: "26 Oct 2026").
  // Wall-clock time in the account's zone (America/Los_Angeles); the PST/PDT
  // label is unreliable, so resolve the real offset for that date instead.
  const sm = s.match(/^(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})(?:,?\s+(\d{1,2}):(\d{2})\s*([AaPp][Mm])?)?/);
  if (sm) {
    const mon = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(sm[2].toLowerCase());
    if (mon >= 0) {
      let h = sm[4] ? Number(sm[4]) : 0;
      const ap = sm[6] ? sm[6].toLowerCase() : '';
      if (ap === 'pm' && h < 12) h += 12;
      if (ap === 'am' && h === 12) h = 0;
      const wall = Date.UTC(Number(sm[3]), mon, Number(sm[1]), h, sm[5] ? Number(sm[5]) : 0);
      const laOffsetMin = (t) => {
        const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23',
          year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(t));
        const g = (k) => Number(p.find((x) => x.type === k).value);
        return (Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')) - t) / 60000;
      };
      let t = wall - laOffsetMin(wall) * 60000;
      t = wall - laOffsetMin(t) * 60000;
      return new Date(t);
    }
  }
  // "2026-11-04 14:30:00" and "11/04/2026 2:30 PM" both parse once normalized.
  if (/^\d{4}-\d{2}-\d{2} \d/.test(s)) s = s.replace(' ', 'T');
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

const lsgDayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const lsgIso = (d) => d.toISOString().slice(0, 10);
const lsgShortDay = (d) => `${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()]} ${d.getDate()}`;

function lsgMedian(arr) {
  const a = arr.filter((n) => Number.isFinite(n)).sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

const lsgAddr = (row) => {
  const a = String(row.address || row.showing_address_and_unit || row['Listing address'] || '').trim();
  const u = String(row.unit || '').trim();
  return u && !a.includes(u) ? `${a} - ${u}` : (a || '—');
};

async function lsgFetch(path, params = {}, { signal } = {}) {
  const base = lsgCfg().base;
  const qs = new URLSearchParams(params);
  const res = await fetch(`${base}/${path}${qs.toString() ? '?' + qs : ''}`, {
    headers: { Accept: 'application/json' },
    credentials: 'include',
    signal,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || body.errors || `ShowMojo ${path} → HTTP ${res.status}`);
  // Proxy returns the bare row array; tolerate the raw ShowMojo envelope too.
  if (Array.isArray(body)) return body;
  if (body.response && Array.isArray(body.response.data)) return body.response.data;
  if (Array.isArray(body.data)) return body.data;
  if (Array.isArray(body.results)) return body.results;
  return [];
}

/* ── Normalizers ───────────────────────────────────────────────────── */

function lsgNormalizeProspect(row) {
  const status = String(row.current_status || row.status || '').trim();
  const showtime = lsgDate(row.showtime);
  const created = lsgDate(row.created_at);
  const scheduled = lsgTruthy(row.showing_was_scheduled) || !!showtime;
  const isCanceled = LSG_CANCELED_STATUS.test(status) || !!String(row.canceled_by || '').trim();
  const isRejected = LSG_REJECTED_STATUS.test(status);
  return {
    id: row.showing_uid || row.uid || `${row.email || row.name}|${row.showtime || row.created_at}`,
    name: row.name || '—',
    address: lsgAddr(row),
    listingUid: row.listing_uid || null,
    status,
    showtime,
    created,
    scheduled,
    isCanceled,
    isRejected,
    noShow: lsgTruthy(row.no_show),
    agent: String(row.team_member || '').trim() || 'Unassigned',
    source: row.lead_source || '',
  };
}

function lsgNormalizeListing(row) {
  const status = String(row.market_status || '').trim();
  const dom = Number(row.days_on_market);
  const onMarket = LSG_ON_MARKET_STATUS.test(status) || (!LSG_OFF_MARKET_STATUS.test(status) && Number.isFinite(dom) && dom > 0);
  return {
    uid: row.listing_uid || row.uid || null,
    code: row.listing_code || null,
    address: lsgAddr(row),
    rent: Number(String(row.rent || '').replace(/[^0-9.]/g, '')) || null,
    dom: Number.isFinite(dom) ? dom : null,
    status,
    onMarket,
    url: row.short_url || null,
    agents: Array.isArray(row.team_members) ? row.team_members.join(', ') : String(row.team_members || ''),
    unit: row.unit || '',
    beds: row.bedrooms ?? null,
    baths: (Number(row.full_bathrooms) || 0) + (Number(row.partial_bathrooms) || 0) * 0.5 || null,
    sqft: Number(String(row.square_feet || '').replace(/[^0-9.]/g, '')) || null,
    lastOnMarket: row.last_on_market || null,
    photo: null,
  };
}

// Pull a usable photo URL out of whatever shape List Listings returns.
function lsgPhotoOf(listing) {
  const photos = listing.photos || listing.images || [];
  const first = Array.isArray(photos) ? photos[0] : null;
  if (!first) return null;
  if (typeof first === 'string') return first;
  return first.medium || first.url || first.large || first.small || first.watermarked || null;
}

/* ── Shared loader ─────────────────────────────────────────────────── */

function useShowMojo() {
  const [state, setState] = uSLsg({ loading: true, error: null, data: null, at: null });

  const load = uCLsg(async (signal) => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const now = new Date();
      const back = new Date(now.getTime() - LSG_DAYS * LSG_DAY_MS);
      const fwd = new Date(now.getTime() + LSG_DAYS * LSG_DAY_MS);

      const [pastRows, futureRows, listingRows, photosRes, histRes, exclRes] = await Promise.all([
        lsgFetch('reports/detailed_prospect_data', { start_date: lsgIso(back), end_date: lsgIso(now) }, { signal }),
        lsgFetch('reports/detailed_prospect_data', { start_date: lsgIso(now), end_date: lsgIso(fwd) }, { signal }).catch(() => []),
        lsgFetch('reports/detailed_listing_data', {}, { signal }),
        lsgFetch('listings', { status: 'STATUS_ACTIVE' }, { signal }).catch(() => null),
        lsgFetch('dom_history', { days: LSG_DAYS }, { signal }).catch(() => null),
        fetch(`${lsgCfg().base}/exclusions`, { headers: { Accept: 'application/json' }, credentials: 'include', signal })
          .then((r) => r.json()).catch(() => ({ exclusions: [] })),
      ]);

      const seen = new Set();
      const prospects = [];
      for (const r of [...pastRows, ...futureRows]) {
        const p = lsgNormalizeProspect(r);
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        prospects.push(p);
      }

      const listings = listingRows.map(lsgNormalizeListing);
      if (Array.isArray(photosRes)) {
        const byUid = new Map();
        const byAddr = new Map();
        for (const l of photosRes) {
          const url = lsgPhotoOf(l);
          if (!url) continue;
          if (l.uid) byUid.set(String(l.uid), url);
          byAddr.set(lsgAddr(l).toLowerCase(), url);
        }
        for (const l of listings) {
          l.photo = (l.uid && byUid.get(String(l.uid))) || byAddr.get(l.address.toLowerCase()) || null;
        }
      }

      const history = Array.isArray(histRes)
        ? histRes.map((h) => ({ date: lsgDate(h.date || h.snapshot_date), median: Number(h.median_dom ?? h.median) }))
                 .filter((h) => h.date && Number.isFinite(h.median))
                 .sort((a, b) => a.date - b.date)
        : [];

      const exclusions = Array.isArray(exclRes?.exclusions) ? exclRes.exclusions : [];
      setState({ loading: false, error: null, data: { prospects, listings, history, exclusions }, at: new Date() });
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      setState({ loading: false, error: err.message || String(err), data: null, at: null });
    }
  }, []);

  uELsg(() => {
    const c = new AbortController();
    load(c.signal);
    const every = (window.TINER_CONFIG && window.TINER_CONFIG.pollIntervalMs) || 0;
    const t = every > 0 ? setInterval(() => load(c.signal), every) : null;
    return () => { c.abort(); if (t) clearInterval(t); };
  }, [load]);

  return { ...state, reload: () => load() };
}

/* ── Metric computations ───────────────────────────────────────────── */

function lsgComputeShowings(prospects) {
  const now = Date.now();
  const back = now - LSG_DAYS * LSG_DAY_MS;
  const inWindow = (d) => d && d.getTime() >= back && d.getTime() <= now;

  // "Showings" = prospects with a showing request in the last 7 days (by showtime,
  // falling back to created_at when a rejected request never got a showtime).
  const requests = prospects.filter((p) => p.scheduled || p.isRejected)
                            .filter((p) => inWindow(p.showtime) || (!p.showtime && inWindow(p.created)));
  const rejected = requests.filter((p) => p.isRejected);
  const held = requests.filter((p) => !p.isRejected && !p.isCanceled && p.showtime && p.showtime.getTime() <= now);
  const noShows = held.filter((p) => p.noShow);

  const rejectedRate = requests.length ? (rejected.length / requests.length) * 100 : 0;
  const noShowRate = held.length ? (noShows.length / held.length) * 100 : 0;

  // Per-day rejected series, oldest -> today
  const labels = [], keys = [], buckets = {};
  for (let i = LSG_DAYS - 1; i >= 0; i--) {
    const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
    const k = lsgDayKey(d); keys.push(k); buckets[k] = 0; labels.push(lsgShortDay(d));
  }
  for (const p of rejected) {
    const d = p.showtime || p.created;
    if (d && buckets[lsgDayKey(d)] !== undefined) buckets[lsgDayKey(d)]++;
  }
  const series = keys.map((k) => buckets[k]);

  // Listing with the most rejections
  const byListing = new Map();
  for (const p of rejected) byListing.set(p.address, (byListing.get(p.address) || 0) + 1);
  let worst = null;
  for (const [address, count] of byListing) if (!worst || count > worst.count) worst = { address, count };
  if (worst) worst.pct = rejected.length ? (worst.count / rejected.length) * 100 : 0;

  // Leads funnel: everyone created in the window -> scheduled -> actually shown
  const leads = prospects.filter((p) => inWindow(p.created) || (!p.created && inWindow(p.showtime)));
  const scheduledLeads = leads.filter((p) => p.scheduled && !p.isRejected);
  const actualLeads = scheduledLeads.filter((p) => !p.isCanceled && !p.noShow && p.showtime && p.showtime.getTime() <= now);

  return {
    requests: requests.length, rejected: rejected.length, held: held.length, noShows: noShows.length,
    rejectedRate, noShowRate, labels, series, worst,
    funnel: { total: leads.length, scheduled: scheduledLeads.length, actual: actualLeads.length },
  };
}

function lsgComputeAgents(prospects) {
  const now = Date.now();
  const upcoming = prospects.filter((p) => p.scheduled && !p.isCanceled && !p.isRejected && p.showtime && p.showtime.getTime() > now);
  const by = new Map();
  for (const p of upcoming) by.set(p.agent, (by.get(p.agent) || 0) + 1);
  const rows = [...by.entries()].map(([agent, count]) => ({ agent, count })).sort((a, b) => a.count - b.count || a.agent.localeCompare(b.agent));
  return { total: upcoming.length, rows };
}

function lsgComputeMarket(listings, history, longestCount) {
  const active = listings.filter((l) => l.onMarket && l.dom != null);
  const doms = active.map((l) => l.dom);
  const median = lsgMedian(doms);
  const avg = doms.length ? doms.reduce((s, n) => s + n, 0) / doms.length : null;
  const longest = [...active].sort((a, b) => b.dom - a.dom).slice(0, longestCount).map((l) => ({
    ...l,
    vsAvgPct: avg ? ((l.dom - avg) / avg) * 100 : null,
  }));

  // Trend: stored history, with today's live median as the last point.
  const todayKey = lsgDayKey(new Date());
  const points = history.filter((h) => lsgDayKey(h.date) !== todayKey);
  if (median != null) points.push({ date: new Date(), median });
  const tail = points.slice(-LSG_DAYS);
  return {
    median, avg, activeCount: active.length, longest,
    trend: { labels: tail.map((h) => lsgShortDay(h.date)), data: tail.map((h) => h.median), points: tail.length },
  };
}

/* ── Presentational bits ───────────────────────────────────────────── */

function LsgRing({ pct, label, color, sub }) {
  const safe = Math.max(0, Math.min(100, pct || 0));
  return (
    <div className="lsg-ring">
      <div className="lsg-ring-wrap">
        <Donut size={150} stroke={14} segments={[{ value: safe, color }, { value: 100 - safe, color: '#eceae6' }]}/>
        <div className="lsg-ring-center">{Math.round(safe)}<span>%</span></div>
      </div>
      <div className="lsg-ring-label">{label}</div>
      {sub && <div className="lsg-ring-sub">{sub}</div>}
    </div>
  );
}

function LsgMessage({ children, error }) {
  return <div className={`appn-msg ${error ? 'appn-msg-error' : ''}`}>{children}</div>;
}

function LsgCard({ title, accent, action, children, loading, error, empty, emptyText, source }) {
  return (
    <SectionCard title={title} accent={accent} action={action}>
      {loading ? <LsgMessage>Loading from ShowMojo…</LsgMessage>
        : error ? <LsgMessage error><div style={{ fontWeight: 600, marginBottom: 4 }}>Couldn't load leasing data</div><div style={{ fontSize: 12 }}>{error}</div></LsgMessage>
        : empty ? <LsgMessage>{emptyText || 'No data in the last 7 days.'}</LsgMessage>
        : children}
      {source && <div className="appn-source">{source}</div>}
    </SectionCard>
  );
}

/* ── Cards ─────────────────────────────────────────────────────────── */

function ShowingsConversionCard({ sm, s }) {
  const cfg = lsgCfg();
  return (
    <LsgCard title="Showings Conversion" accent={C.blue} loading={sm.loading && !sm.data} error={sm.error}
      empty={!s || s.requests === 0} emptyText="No showing requests in the last 7 days."
      action={<span className="lsg-window">Last {LSG_DAYS} days</span>}
      source="Source: ShowMojo detailed prospect data. Rejected rate = rejected requests ÷ all showing requests. No-show rate = no-shows ÷ showings that were held (not canceled, showtime in the past).">
      {s && (
        <div className="lsg-ring-row">
          <LsgRing pct={s.rejectedRate} label="Rejected Rate" color={s.rejectedRate >= cfg.rejectedRateTarget ? C.red : C.blue} sub={`${s.rejected} of ${s.requests} requests`}/>
          <LsgRing pct={s.noShowRate} label="No-Show Rate" color={s.noShowRate >= cfg.noShowRateTarget ? C.red : C.blue} sub={`${s.noShows} of ${s.held} held showings`}/>
        </div>
      )}
    </LsgCard>
  );
}

function RejectedShowingsCard({ sm, s }) {
  return (
    <LsgCard title="Rejected Showings" accent={C.red} loading={sm.loading && !sm.data} error={sm.error}
      empty={!s} action={<a className="lsg-link" href="https://showmojo.com/leads" target="_blank" rel="noopener">Review Leads</a>}
      source="Source: ShowMojo detailed prospect data, bucketed by showtime (or request date when no showtime was set). ShowMojo caps this report at one week, so there is no prior-period comparison.">
      {s && (
        <React.Fragment>
          <div className="lsg-head-row">
            <div>
              <div className="lsg-big">{s.rejected}</div>
              <div className="appn-stat-sub">rejected · last {LSG_DAYS} days</div>
            </div>
            {s.worst ? (
              <div className="lsg-worst">
                <div className="lsg-worst-addr">{s.worst.address}</div>
                <div className="appn-stat-sub">{s.worst.count} rejected {s.worst.count === 1 ? 'showing' : 'showings'} ({Math.round(s.worst.pct)}% of all rejections)</div>
              </div>
            ) : <div className="appn-stat-sub">No rejections this week.</div>}
          </div>
          {s.rejected > 0 ? (
            <LineChart labels={s.labels} height={170} yFormat={(v) => Math.round(v)} minOverride={0}
              series={[{ name: 'Rejected', color: C.red, data: s.series, area: true }]}/>
          ) : (
            <div className="appn-msg" style={{ border: '1px dashed var(--border)', borderRadius: 8 }}>Nothing to chart.</div>
          )}
        </React.Fragment>
      )}
    </LsgCard>
  );
}

function LeadsFunnelCard({ sm, s }) {
  const f = s && s.funnel;
  const pct = (a, b) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—');
  return (
    <LsgCard title="Leads Funnel" accent={C.blue} loading={sm.loading && !sm.data} error={sm.error}
      empty={!f || f.total === 0} emptyText="No new leads in the last 7 days."
      action={<span className="lsg-window">Last {LSG_DAYS} days</span>}
      source="Source: ShowMojo detailed prospect data. Total = prospects created in the window. Scheduled = those with a showing booked (rejected requests excluded). Actual = scheduled showings that were held and attended.">
      {f && (
        <div className="lsg-funnel">
          {[
            { label: 'Total', value: f.total, pct: null, color: C.blue },
            { label: 'Scheduled', value: f.scheduled, pct: pct(f.scheduled, f.total), color: '#4f8bcc' },
            { label: 'Actual', value: f.actual, pct: pct(f.actual, f.scheduled), color: '#8db5de' },
          ].map((b) => (
            <div className="lsg-funnel-col" key={b.label}>
              <div className="lsg-funnel-barwrap">
                {b.pct && <span className="lsg-funnel-pct">{b.pct}</span>}
                <div className="lsg-funnel-bar" style={{ height: `${f.total ? Math.max(4, (b.value / f.total) * 100) : 4}%`, background: b.color }}/>
              </div>
              <div className="lsg-funnel-value">{b.value}</div>
              <div className="lsg-funnel-label">{b.label}</div>
            </div>
          ))}
        </div>
      )}
    </LsgCard>
  );
}

function MedianDomCard({ sm, m }) {
  return (
    <LsgCard title="Median Days on Market" accent={C.warn} loading={sm.loading && !sm.data} error={sm.error}
      empty={!m || m.median == null} emptyText="No active listings with days-on-market data."
      action={<span className="lsg-window">Last {LSG_DAYS} days</span>}
      source="Source: ShowMojo detailed listing data (active listings). ShowMojo has no DOM history, so the trend is built from our own daily snapshot and grows one point per day.">
      {m && (
        <React.Fragment>
          <div className="lsg-head-row">
            <div>
              <div className="lsg-big">{Math.round(m.median)}<span className="lsg-big-unit">days</span></div>
              <div className="appn-stat-sub">median today · {m.activeCount} active listings · avg {m.avg != null ? Math.round(m.avg) : '—'} days</div>
            </div>
          </div>
          {m.trend.points >= 2 ? (
            <LineChart labels={m.trend.labels} height={170} yFormat={(v) => Math.round(v)} minOverride={0}
              series={[{ name: 'Median DOM', color: C.warn, data: m.trend.data, area: true }]}/>
          ) : (
            <div className="appn-msg" style={{ border: '1px dashed var(--border)', borderRadius: 8 }}>
              Trend line appears once at least two daily snapshots exist.
            </div>
          )}
        </React.Fragment>
      )}
    </LsgCard>
  );
}

function LongestOnMarketCard({ sm, m }) {
  return (
    <LsgCard title="Longest on Market Listings" accent={C.charcoal} loading={sm.loading && !sm.data} error={sm.error}
      empty={!m || !m.longest.length} emptyText="No active listings."
      action={<a className="lsg-link" href="https://showmojo.com/listings" target="_blank" rel="noopener">See All</a>}
      source="Source: ShowMojo detailed listing data. Percentage compares each listing to the average days on market across all active listings.">
      {m && (
        <div style={{ overflowX: 'auto' }}>
          <table className="dt-table">
            <thead>
              <tr>
                <th>Address</th><th>Unit</th><th>Rent</th><th>Bd/Ba</th><th>Sq Ft</th>
                <th>Days on Market</th><th>vs Avg</th><th>On Market Since</th><th>Agents</th>
              </tr>
            </thead>
            <tbody>
              {m.longest.map((l) => (
                <tr key={l.uid || l.address}>
                  <td>{l.url ? <a href={l.url} target="_blank" rel="noopener">{l.address}</a> : l.address}</td>
                  <td>{l.unit || '—'}</td>
                  <td>{l.rent ? `${fmt.money(l.rent)}/mo` : '—'}</td>
                  <td>{l.beds ?? '—'} / {l.baths ?? '—'}</td>
                  <td>{l.sqft ? l.sqft.toLocaleString() : '—'}</td>
                  <td><strong>{l.dom}</strong></td>
                  <td>{l.vsAvgPct != null ? <Delta value={l.vsAvgPct} inverted/> : '—'}</td>
                  <td>{l.lastOnMarket ? l.lastOnMarket : '—'}</td>
                  <td>{l.agents || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </LsgCard>
  );
}

function AgentsLeastShowingsCard({ sm, a }) {
  const cfg = lsgCfg();
  return (
    <LsgCard title="Agents with Least Showings" accent={C.neutral} loading={sm.loading && !sm.data} error={sm.error}
      empty={!a || a.total === 0} emptyText="No upcoming showings on the calendar."
      action={<a className="lsg-link" href={cfg.teamUrl} target="_blank" rel="noopener">See All</a>}
      source="Source: ShowMojo detailed prospect data. Upcoming = scheduled showings with a future showtime that are not canceled or rejected, grouped by team member. Red dot = under the low-share threshold in config.js.">
      {a && (
        <div className="lsg-agents">
          {a.rows.map((r) => {
            const share = a.total ? (r.count / a.total) * 100 : 0;
            return (
              <div className="lsg-agent" key={r.agent}>
                <span className="lsg-agent-dot" style={{ background: share < cfg.agentLowSharePct ? C.red : C.good }}/>
                <span className="lsg-agent-name">{r.agent}</span>
                <span className="lsg-agent-count">{r.count}/{a.total} upcoming</span>
                <span className="lsg-agent-pct">{Math.round(share)}%</span>
              </div>
            );
          })}
        </div>
      )}
    </LsgCard>
  );
}

/* ── Block mounted in app.jsx ──────────────────────────────────────── */

function LeasingExclusionsCard({ exclusions }) {
  const rows = exclusions || [];
  if (!rows.length) return null;
  const count = rows.reduce((s, r) => s + (r.count || 0), 0);
  return (
    <SectionCard title="Excluded" accent={C.neutral} action={<span className="lsg-window">{count}</span>}>
      <div style={{ overflowX: 'auto' }}>
        <table className="dt-table">
          <thead>
            <tr><th>Property</th><th>Address</th><th>Status</th><th>Offboarded</th><th>Count</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={String(r.property_id || r.address)}>
                <td>{r.property || '—'}</td>
                <td>{r.address || '—'}</td>
                <td>{r.status || '—'}</td>
                <td>{r.offboarded || '—'}</td>
                <td>{r.count || 0}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </SectionCard>
  );
}

function LeasingSections() {
  const sm = useShowMojo();
  const cfg = lsgCfg();
  const showings = uMLsg(() => (sm.data ? lsgComputeShowings(sm.data.prospects) : null), [sm.data]);
  const agents = uMLsg(() => (sm.data ? lsgComputeAgents(sm.data.prospects) : null), [sm.data]);
  const market = uMLsg(() => (sm.data ? lsgComputeMarket(sm.data.listings, sm.data.history, cfg.longestCount) : null), [sm.data, cfg.longestCount]);

  return (
    <React.Fragment>
      <div className="span-2 lsg-divider">
        <span className="lsg-divider-title">Leasing · ShowMojo</span>
        <span className="lsg-divider-meta">
          {sm.at ? `synced ${fmt.relativeTime(sm.at)}` : ''}
          <button className="icon-btn" title="Refresh leasing data" onClick={sm.reload}>{Icon.refresh()}</button>
        </span>
      </div>
      <ShowingsConversionCard sm={sm} s={showings}/>
      <RejectedShowingsCard sm={sm} s={showings}/>
      <LeadsFunnelCard sm={sm} s={showings}/>
      <MedianDomCard sm={sm} m={market}/>
      <div className="span-2"><LongestOnMarketCard sm={sm} m={market}/></div>
      <div className="span-2"><AgentsLeastShowingsCard sm={sm} a={agents}/></div>
      {sm.data && sm.data.exclusions && sm.data.exclusions.length ? (
        <div className="span-2"><LeasingExclusionsCard exclusions={sm.data.exclusions}/></div>
      ) : null}
    </React.Fragment>
  );
}

Object.assign(window, { LeasingSections });
