/* Tiner Dashboard — Owner Tally tab
 *
 * Weekly (Mon–Sun) per-owner tally with a per-property breakdown. Reads
 * GET /api/tally/weekly (server/tally.js), which serves rows frozen in the
 * owner_tally_weekly table. Unknown values are NULL and render as "—"; partial
 * weeks are flagged. Definitions come from the API so UI and data can't drift.
 */

/* eslint-disable */

const { useState: useStateTl, useEffect: useEffectTl, useMemo: useMemoTl } = React;

const TL_REASONS = {
  dom_not_recorded: 'Days on market and market status were not recorded for this week (backfilled).',
  dom_listing_not_found: 'Some listings were missing from ShowMojo when days on market was recorded.',
  apps_before_reliable_start: 'Applications are not reliable before the AppFolio-only era (before Jun 29, 2026).',
  apps_snapshot_gap: 'AppFolio snapshots have a gap that hides some of this week\'s applications.',
  available_snapshot_missing: 'No AppFolio vacancy snapshot was close enough to this week\'s end for available dates.',
  owner_not_found: 'A matched unit has no owner in AppFolio.',
};

const tlNum = (v) => (v == null ? '—' : Number(v).toLocaleString());
const tlMonths = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function tlDay(s, withYear) {
  if (!s) return '—';
  const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
  return `${tlMonths[m - 1]} ${d}${withYear ? `, ${y}` : ''}`;
}
const tlWeekLabel = (w) => {
  const e = new Date(`${w}T00:00:00Z`); e.setUTCDate(e.getUTCDate() + 6);
  return `${tlDay(w)} – ${tlDay(e.toISOString().slice(0, 10), true)}`;
};

const TL_TOTAL_FIELDS = ['inquiries', 'showings_scheduled', 'showings_held', 'apps_received', 'apps_approved', 'apps_cancelled', 'apps_declined', 'apps_pending'];
function tlSum(items, f) { let s = 0; for (const i of items) { if (i[f] == null) return null; s += Number(i[f]); } return s; }

function TallyStat({ label, value, sub }) {
  return (
    <div className="appn-stat">
      <div className="appn-stat-label">{label}</div>
      <div className="appn-stat-value">{tlNum(value)}</div>
      {sub ? <div className="appn-stat-sub">{sub}</div> : null}
    </div>
  );
}

function TallyStats({ t }) {
  return (
    <div className="otl-stats">
      <TallyStat label="Inquiries" value={t.inquiries} sub="unique people" />
      <TallyStat label="Showings scheduled" value={t.showings_scheduled} sub="booked this week" />
      <TallyStat label="Showings held" value={t.showings_held} sub="showtime this week" />
      <TallyStat label="Applications" value={t.apps_received} sub="received" />
      <TallyStat label="Approved" value={t.apps_approved} sub={t.apps_pending != null ? `${t.apps_pending} still pending` : null} />
      <TallyStat label="Cancelled" value={t.apps_cancelled} />
      <TallyStat label="Declined" value={t.apps_declined} />
    </div>
  );
}

function PartialBadge({ reasons }) {
  if (!reasons || !reasons.length) return null;
  return <span className="otl-partial" title={reasons.map((r) => TL_REASONS[r] || r).join('\n')}>partial</span>;
}

function PropertyTable({ rows, unmatched }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table className="dt-table">
        <thead>
          <tr>
            <th>Property</th><th>Address</th>
            <th className="num">Inquiries</th><th className="num">Scheduled</th><th className="num">Held</th>
            <th className="num">Apps</th><th className="num">Approved</th><th className="num">Cancelled</th><th className="num">Declined</th>
            <th>Available</th><th className="num">DOM</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={(unmatched ? 'u' : 'p') + (p.property_id || p.rentable_uid || p.address)}>
              <td>{p.property_name || (p.unmatched_reason ? <span title={p.unmatched_reason} style={{ color: 'var(--text-muted)' }}>Unmatched</span> : '—')} <PartialBadge reasons={p.partial_reasons} /></td>
              <td>{p.address || '—'}</td>
              <td className="num">{tlNum(p.inquiries)}</td>
              <td className="num">{tlNum(p.showings_scheduled)}</td>
              <td className="num">{tlNum(p.showings_held)}</td>
              <td className="num">{tlNum(p.apps_received)}</td>
              <td className="num">{tlNum(p.apps_approved)}</td>
              <td className="num">{tlNum(p.apps_cancelled)}</td>
              <td className="num">{tlNum(p.apps_declined)}</td>
              <td>{p.available_date ? tlDay(p.available_date, true) : '—'}</td>
              <td className="num" title={p.market_status || ''}>{tlNum(p.dom)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TallySection() {
  const [weeks, setWeeks] = useStateTl(null);
  const [week, setWeek] = useStateTl('');
  const [owner, setOwner] = useStateTl('all');
  const [data, setData] = useStateTl(null);
  const [error, setError] = useStateTl(null);
  const [loading, setLoading] = useStateTl(false);

  useEffectTl(() => {
    let off = false;
    fetch('/api/tally/weeks', { credentials: 'include', headers: { Accept: 'application/json' } })
      .then(async (r) => { const b = await r.json().catch(() => ({})); if (!r.ok) throw new Error(b.error || `HTTP ${r.status}`); return b; })
      .then((b) => { if (off) return; setWeeks(b.weeks); if (b.weeks.length) setWeek(b.weeks[0].week_start); })
      .catch((e) => { if (!off) setError(e.message); });
    return () => { off = true; };
  }, []);

  useEffectTl(() => {
    if (!week) return;
    let off = false;
    const ctl = new AbortController();
    setLoading(true); setError(null);
    fetch(`/api/tally/weekly?week=${week}`, { credentials: 'include', headers: { Accept: 'application/json' }, signal: ctl.signal })
      .then(async (r) => { const b = await r.json().catch(() => ({})); if (!r.ok) throw new Error(b.error || `HTTP ${r.status}`); return b; })
      .then((b) => { if (!off) { setData(b); setLoading(false); } })
      .catch((e) => { if (!off && e.name !== 'AbortError') { setError(e.message); setLoading(false); } });
    return () => { off = true; ctl.abort(); };
  }, [week]);

  // An owner that has no rows in the newly selected week falls back to "all".
  const ownerObj = useMemoTl(() => (data && owner !== 'all' ? data.owners.find((o) => String(o.owner_id) === owner) : null), [data, owner]);
  useEffectTl(() => { if (data && owner !== 'all' && !ownerObj) setOwner('all'); }, [data, owner, ownerObj]);

  const portfolio = useMemoTl(() => {
    if (!data) return null;
    const t = {}; for (const f of TL_TOTAL_FIELDS) t[f] = tlSum(data.owners.map((o) => o.totals), f);
    return t;
  }, [data]);

  const csvHref = week ? `/api/tally/weekly?week=${week}${ownerObj ? `&owner=${encodeURIComponent(ownerObj.owner_id)}` : ''}&format=csv` : null;
  const reasons = data ? data.partial_reasons : [];

  const toolbar = (
    <div className="toolbar" style={{ gap: 8 }}>
      <select className="toolbar-select" value={week} onChange={(e) => setWeek(e.target.value)} disabled={!weeks || !weeks.length}>
        {(weeks || []).map((w) => <option key={w.week_start} value={w.week_start}>{tlWeekLabel(w.week_start)}{w.partial ? ' · partial' : ''}</option>)}
      </select>
      <select className="toolbar-select" value={owner} onChange={(e) => setOwner(e.target.value)} disabled={!data}>
        <option value="all">All owners</option>
        {(data ? data.owners : []).map((o) => <option key={o.owner_id} value={String(o.owner_id)}>{(o.owner_name || o.owner_id).slice(0, 60)}</option>)}
      </select>
      {csvHref ? <a className="lsg-link" href={csvHref}>Download CSV</a> : null}
    </div>
  );

  let body;
  if (error) body = <div className="appn-msg appn-msg-error">{error}</div>;
  else if (!weeks) body = <div className="appn-msg">Loading owner tally…</div>;
  else if (!weeks.length) body = <div className="appn-msg">No tally data yet. The weekly job runs Mondays at 3:00 AM PT.</div>;
  else if (!data || loading) body = <div className="appn-msg">Loading week…</div>;
  else body = (
    <React.Fragment>
      {data.partial ? (
        <div className="otl-banner">
          <strong>Partial week.</strong> Figures shown as “—” could not be recorded and are not zero.
          <ul>{reasons.map((r) => <li key={r}>{TL_REASONS[r] || r}</li>)}</ul>
        </div>
      ) : null}
      <div className="lsg-divider" style={{ borderTop: 'none', marginTop: 0 }}>
        <div className="lsg-divider-title">{ownerObj ? (ownerObj.owner_name || ownerObj.owner_id) : 'All owners'}{ownerObj ? ` · ${ownerObj.totals.properties} propert${ownerObj.totals.properties === 1 ? 'y' : 'ies'}` : ` · ${data.owners.length} owners`}</div>
      </div>
      <TallyStats t={ownerObj ? ownerObj.totals : portfolio} />
      {ownerObj ? (
        <React.Fragment>
          <div className="appn-block-title">Properties</div>
          <PropertyTable rows={ownerObj.properties} />
        </React.Fragment>
      ) : (
        <React.Fragment>
          <div className="appn-block-title">Owners</div>
          <div style={{ overflowX: 'auto' }}>
            <table className="dt-table">
              <thead>
                <tr><th>Owner</th><th className="num">Properties</th><th className="num">Inquiries</th><th className="num">Scheduled</th><th className="num">Held</th>
                  <th className="num">Apps</th><th className="num">Approved</th><th className="num">Cancelled</th><th className="num">Declined</th></tr>
              </thead>
              <tbody>
                {data.owners.map((o) => (
                  <tr key={o.owner_id} style={{ cursor: 'pointer' }} onClick={() => setOwner(String(o.owner_id))}>
                    <td>{o.owner_name || o.owner_id} <PartialBadge reasons={o.partial_reasons} /></td>
                    <td className="num">{o.totals.properties}</td>
                    <td className="num">{tlNum(o.totals.inquiries)}</td>
                    <td className="num">{tlNum(o.totals.showings_scheduled)}</td>
                    <td className="num">{tlNum(o.totals.showings_held)}</td>
                    <td className="num">{tlNum(o.totals.apps_received)}</td>
                    <td className="num">{tlNum(o.totals.apps_approved)}</td>
                    <td className="num">{tlNum(o.totals.apps_cancelled)}</td>
                    <td className="num">{tlNum(o.totals.apps_declined)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </React.Fragment>
      )}
      {data.unmatched.length ? (
        <React.Fragment>
          <div className="appn-block-title" style={{ marginTop: 24 }}>Unmatched — not linked to an AppFolio unit or owner ({data.unmatched.length})</div>
          <PropertyTable rows={data.unmatched} unmatched />
        </React.Fragment>
      ) : null}
      {(data.exclusions || []).length ? (
        <React.Fragment>
          <div className="appn-block-title" style={{ marginTop: 24 }}>Excluded · {(data.exclusions || []).reduce((s, r) => s + (r.count || 0), 0)}</div>
          <div style={{ overflowX: 'auto' }}>
            <table className="dt-table">
              <thead>
                <tr><th>Property</th><th>Address</th><th>Status</th><th>Offboarded</th><th className="num">Count</th></tr>
              </thead>
              <tbody>
                {data.exclusions.map((r) => (
                  <tr key={String(r.property_id || r.address)}>
                    <td>{r.property || '—'}</td>
                    <td>{r.address || '—'}</td>
                    <td>{r.status || '—'}</td>
                    <td>{r.offboarded || '—'}</td>
                    <td className="num">{r.count || 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </React.Fragment>
      ) : null}
      <div className="appn-source" style={{ marginTop: 18 }}>
        Weeks run Monday–Sunday (Pacific). Inquiries: unique people per property, summed across an owner’s properties. Scheduled = showings booked this week; Held = confirmed, not no-show, showtime this week.
        Applications count each application once (co-applicants grouped); outcomes are current status and keep changing for recent weeks. DOM is ShowMojo days on market, frozen when the weekly job ran.
      </div>
    </React.Fragment>
  );

  return (
    <SectionCard title="Owner Tally" action={toolbar}>
      {body}
    </SectionCard>
  );
}

Object.assign(window, { TallySection });
