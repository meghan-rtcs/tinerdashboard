/* Tiner Dashboard — Owner Leads tab (LeadSimple, read-only).
 * Reads GET /api/owner-leads. What counts as converted / lost comes from a mapping an admin sets from the
 * LeadSimple stage list (GET /api/owner-leads/setup); it is never assumed here. */

/* eslint-disable */

const { useState: useStateOl, useEffect: useEffectOl, useRef: useRefOl } = React;
const olPct = (v) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`);
const olJson = async (r) => { const b = await r.json().catch(() => ({})); if (!r.ok) throw new Error(b.error || `HTTP ${r.status}`); return b; };

function OlStat({ label, value, sub }) {
  return (
    <div className="appn-stat">
      <div className="appn-stat-label">{label}</div>
      <div className="appn-stat-value">{value == null ? '—' : Number(value).toLocaleString()}</div>
      {sub ? <div className="appn-stat-sub">{sub}</div> : null}
    </div>
  );
}

function OwnerLeadsSetup({ onSaved }) {
  const [setup, setSetup] = useStateOl(null);
  const [err, setErr] = useStateOl(null);
  const [pipe, setPipe] = useStateOl('');
  const [conv, setConv] = useStateOl([]);
  const [lost, setLost] = useStateOl([]);
  const [field, setField] = useStateOl('');
  const [assignees, setAssignees] = useStateOl('');
  const [label, setLabel] = useStateOl('');

  useEffectOl(() => {
    fetch('/api/owner-leads/setup', { credentials: 'include' }).then(olJson).then((b) => {
      setSetup(b);
      const c = b.config; if (c) { setPipe(c.pipeline_id); setConv(c.converted_stage_ids || []); setLost(c.lost_stage_ids || []); setField(c.assignee_field || ''); setAssignees((c.assignee_ids || []).join(',')); setLabel(c.assignee_label || ''); }
    }).catch((e) => setErr(e.message));
  }, []);

  if (err) return <div className="appn-msg appn-msg-error">{err}</div>;
  if (!setup) return <div className="appn-msg">Loading LeadSimple pipelines…</div>;
  const p = setup.pipelines.find((x) => String(x.id) === String(pipe));
  const toggle = (list, set, id) => set(list.includes(String(id)) ? list.filter((x) => x !== String(id)) : [...list, String(id)]);
  const save = () => fetch('/api/owner-leads/config', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pipeline_id: pipe, converted_stage_ids: conv, lost_stage_ids: lost, assignee_field: assignees ? 'assignee' : '', assignee_ids: assignees.split(',').map((s) => s.trim()).filter(Boolean), assignee_label: label }) })
    .then(olJson).then(onSaved).catch((e) => setErr(e.message));

  return (
    <div>
      <div className="appn-msg">Choose which pipeline holds owner leads and which stages mean converted or lost. This is saved locally only; LeadSimple is never written to.</div>
      <select className="toolbar-select" value={pipe} onChange={(e) => { setPipe(e.target.value); setConv([]); setLost([]); }}>
        <option value="">Select pipeline…</option>
        {setup.pipelines.map((x) => <option key={x.id} value={x.id}>{x.name || x.id}</option>)}
      </select>
      {p ? (
        <table className="dt-table" style={{ marginTop: 12 }}>
          <thead><tr><th>Stage</th><th>LeadSimple status</th><th>Converted</th><th>Lost</th></tr></thead>
          <tbody>{p.stages.map((s) => (
            <tr key={s.id}><td>{s.name || s.id}</td><td style={{ color: 'var(--text-muted)' }}>{s.status || '—'}</td>
              <td><input type="checkbox" checked={conv.includes(String(s.id))} disabled={lost.includes(String(s.id))} onChange={() => toggle(conv, setConv, s.id)} /></td>
              <td><input type="checkbox" checked={lost.includes(String(s.id))} disabled={conv.includes(String(s.id))} onChange={() => toggle(lost, setLost, s.id)} /></td></tr>
          ))}</tbody>
        </table>
      ) : null}
      <div style={{ marginTop: 12, display: 'grid', gap: 8, maxWidth: 520 }}>
        <div className="appn-source">Optional: only count leads assigned to this person (the deal’s assignee).</div>
        <select className="toolbar-select" value={assignees} onChange={(e) => { setAssignees(e.target.value); const u = setup.users.find((x) => x.id === e.target.value); setLabel(u ? u.name : ''); }}>
          <option value="">Everyone (no filter)</option>
          {setup.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <button className="toolbar-select" style={{ cursor: 'pointer', fontWeight: 600 }} onClick={save} disabled={!pipe || !conv.length}>Save mapping</button>
      </div>
    </div>
  );
}

const OL_BUCKET = {
  converted: { label: 'Converted', color: 'var(--good)', bg: 'var(--good-soft)' },
  lost: { label: 'Not converted', color: 'var(--bad)', bg: 'var(--bad-soft)' },
  open: { label: 'Open', color: 'var(--warn)', bg: 'var(--warn-soft)' },
};
const olMonths = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const olDay = (s) => { const [y, m, d] = s.split('-').map(Number); return `${olMonths[m - 1]} ${d}`; };
const olDayY = (s) => `${olDay(s)}, ${s.slice(0, 4)}`;

/* Slide-over list of the deals behind a number. Reuses the dashboard's drawer styles. */
function LeadDrill({ drill, onClose }) {
  // Registered once; the ref always points at the latest onClose so the listener is never torn down mid-render.
  const closeRef = useRefOl(onClose);
  closeRef.current = onClose;
  useEffectOl(() => {
    const onKey = (e) => { if (e.key === 'Escape') closeRef.current(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const rows = drill ? drill.rows : [];
  return (
    <React.Fragment>
      <div className={`drawer-backdrop ${drill ? 'open' : ''}`} onClick={onClose} />
      <div className={`drawer ${drill ? 'open' : ''}`} aria-hidden={!drill}>
        <div className="drawer-head">
          <div><h2>{drill ? drill.title : ''}</h2><div className="sub">{drill ? `${rows.length} lead${rows.length === 1 ? '' : 's'} · ${drill.sub}` : ''}</div></div>
          <button className="close-btn" onClick={onClose}>{Icon.x()}</button>
        </div>
        <div className="drawer-body">
          {!rows.length ? <div className="appn-msg">No leads in this group.</div> : (
            <table className="dt-table">
              <thead><tr><th>Lead</th><th>Created</th><th>Current stage</th><th>Assignee</th><th>Outcome</th></tr></thead>
              <tbody>{rows.map((l) => {
                const b = OL_BUCKET[l.bucket];
                return (
                  <tr key={l.id}>
                    <td><strong>{l.link ? <a className="lsg-link" href={l.link} target="_blank" rel="noopener noreferrer">{l.name}</a> : l.name}</strong></td>
                    <td style={{ whiteSpace: 'nowrap' }}>{olDayY(l.date)}</td>
                    <td style={{ fontSize: 12 }}>{l.stage || '—'}</td>
                    <td style={{ fontSize: 12 }}>{l.assignee || '—'}</td>
                    <td><span className="nal-flag" style={{ marginLeft: 0, cursor: 'default', color: b.color, background: b.bg, borderColor: 'transparent' }}>{b.label}</span></td>
                  </tr>
                );
              })}</tbody>
            </table>
          )}
        </div>
      </div>
    </React.Fragment>
  );
}

function OlClickStat({ label, value, sub, onClick }) {
  return (
    <div className="appn-stat nal-click" role="button" tabIndex="0" onClick={onClick} onKeyDown={(e) => { if (e.key === 'Enter') onClick(); }}>
      <div className="appn-stat-label">{label}</div>
      <div className="appn-stat-value">{value == null ? '—' : typeof value === 'number' ? value.toLocaleString() : value}</div>
      {sub ? <div className="appn-stat-sub">{sub}</div> : null}
    </div>
  );
}

function OwnerLeadsTrends({ data, onDrill }) {
  const weeks = data.trend;
  const labels = weeks.map((w) => olDay(w.week_start));
  const done = weeks.filter((w) => !w.current_week && w.rate != null);
  const empty = weeks.every((w) => !w.received);
  const pick = (w) => onDrill({ title: `Leads created week of ${olDay(w.week_start)}`, sub: 'created Mon–Sun (Pacific), current outcome', rows: data.leads.filter((l) => l.week === w.week_start) });
  return (
    <React.Fragment>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', gap: 16, marginTop: 16 }}>
        <SectionCard title="Leads per week">
          {empty ? <div className="appn-msg">No leads in the last 12 weeks.</div> : (
            <GroupedBars labels={labels} height={200} yFormat={(v) => Math.round(v)}
              series={[{ name: 'Received', color: '#9c1d22', data: weeks.map((w) => w.received) }, { name: 'Converted', color: '#2f7d54', data: weeks.map((w) => w.converted) }]} />
          )}
          <div className="appn-source" style={{ marginTop: 8 }}>
            <span style={{ color: '#9c1d22' }}>■</span> Received &nbsp; <span style={{ color: '#2f7d54' }}>■</span> Converted · last 12 weeks, by the week the lead was created
          </div>
        </SectionCard>
        <SectionCard title="Conversion rate by week">
          {done.length < 2 ? <div className="appn-msg">Not enough completed weeks to chart.</div> : (
            <LineChart labels={done.map((w) => olDay(w.week_start))} height={200} minOverride={0} yFormat={(v) => `${Math.round(v)}%`}
              series={[{ name: 'Converted ÷ received', color: '#9c1d22', data: done.map((w) => Math.round(w.rate * 1000) / 10), area: true }]} />
          )}
          <div className="appn-source" style={{ marginTop: 8 }}>Excludes the current week. Recent weeks keep rising as their leads progress.</div>
        </SectionCard>
      </div>
      <SectionCard title="Week by week">
        <div style={{ overflowX: 'auto' }}>
          <table className="dt-table">
            <thead><tr><th>Week of</th><th className="num">Received</th><th className="num">Converted</th><th className="num">Not converted</th><th className="num">Open</th><th className="num">Rate</th></tr></thead>
            <tbody>{weeks.slice().reverse().map((w) => (
              <tr key={w.week_start} className="nal-click" onClick={() => pick(w)}>
                <td>{olDay(w.week_start)}{w.current_week ? <span className="nal-flag" style={{ cursor: 'default' }}>in progress</span> : null}</td>
                <td className="num">{w.received}</td><td className="num">{w.converted}</td><td className="num">{w.lost}</td><td className="num">{w.open}</td><td className="num">{olPct(w.rate)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <div className="appn-source" style={{ marginTop: 8 }}>{data.definitions.trend} Click a week to see its leads.</div>
      </SectionCard>
    </React.Fragment>
  );
}

function OwnerLeadsSection({ isAdmin }) {
  const [days, setDays] = useStateOl('30');
  const [data, setData] = useStateOl(null);
  const [error, setError] = useStateOl(null);
  const [setupOpen, setSetupOpen] = useStateOl(false);
  const [tick, setTick] = useStateOl(0);
  const [drill, setDrill] = useStateOl(null);

  useEffectOl(() => {
    let off = false; setData(null); setError(null);
    const d = new Date(); d.setDate(d.getDate() - Number(days));
    const since = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    fetch(`/api/owner-leads?since=${since}`, { credentials: 'include' }).then(olJson).then((b) => { if (!off) setData(b); }).catch((e) => { if (!off) setError(e.message); });
    return () => { off = true; };
  }, [days, tick]);

  const toolbar = (
    <div className="toolbar" style={{ gap: 8 }}>
      <select className="toolbar-select" value={days} onChange={(e) => setDays(e.target.value)}>
        {[['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['365', 'Last year']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      {isAdmin ? <button className="toolbar-select" style={{ cursor: 'pointer' }} onClick={() => setSetupOpen(!setupOpen)}>{setupOpen ? 'Close setup' : 'Setup'}</button> : null}
    </div>
  );

  const open = (bucket, title) => {
    const rows = data.leads.filter((l) => l.date >= data.since && l.date < data.before && (!bucket || l.bucket === bucket));
    setDrill({ title, sub: `${olDay(data.since)} – ${olDay(data.before)} (created)`, rows });
  };

  let body;
  if (setupOpen && isAdmin) body = <OwnerLeadsSetup onSaved={() => { setSetupOpen(false); setTick(tick + 1); }} />;
  else if (error) body = <div className="appn-msg appn-msg-error">{error}</div>;
  else if (!data) body = <div className="appn-msg">Loading owner leads… (the first load can take up to a minute because of LeadSimple’s rate limit)</div>;
  else if (!data.configured) body = <div className="appn-msg">{data.message}{isAdmin ? ' Use Setup above.' : ' Ask an admin to finish setup.'}</div>;
  else body = (
    <React.Fragment>
      <div className="nal-stats">
        <OlClickStat label="Leads received" value={data.received} sub={data.config.assignee_label ? `assigned to ${data.config.assignee_label}` : 'all assignees'} onClick={() => open(null, 'Leads received')} />
        <OlClickStat label="Converted" value={data.converted} sub="click to list" onClick={() => open('converted', 'Converted leads')} />
        <OlClickStat label="Not converted" value={data.not_converted} sub="lost stages" onClick={() => open('lost', 'Not converted leads')} />
        <OlClickStat label="Still open" value={data.open} sub="neither converted nor lost" onClick={() => open('open', 'Open leads')} />
        <OlClickStat label="Conversion rate" value={olPct(data.conversion_rate)} sub={`converted ÷ received · decided only ${olPct(data.decided_conversion_rate)}`} onClick={() => open(null, 'Leads received')} />
      </div>
      {data.truncated ? <div className="nal-banner"><strong>Truncated.</strong> Page limit reached; counts may be low.</div> : null}
      <div className="appn-source" style={{ marginTop: 6 }}>
        Source: LeadSimple, read-only. Lead = {data.definitions.lead}. Converted = {data.definitions.converted}. Not converted = {data.definitions.not_converted}.
        Based on each lead’s current stage, so recent periods change as leads progress. Data refreshed {new Date(data.fetched_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} (cached up to 15 min).
      </div>
    </React.Fragment>
  );
  return (
    <React.Fragment>
      <SectionCard title="Owner Leads" action={toolbar}>{body}</SectionCard>
      {data && data.configured && !setupOpen ? <OwnerLeadsTrends data={data} onDrill={setDrill} /> : null}
      <LeadDrill drill={drill} onClose={() => setDrill(null)} />
    </React.Fragment>
  );
}

Object.assign(window, { OwnerLeadsSection });
