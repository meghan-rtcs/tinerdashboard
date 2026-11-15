/* Tiner Dashboard — Owner Leads tab (LeadSimple, read-only).
 * Reads GET /api/owner-leads. What counts as converted / lost comes from a mapping an admin sets from the
 * LeadSimple stage list (GET /api/owner-leads/setup); it is never assumed here. */

/* eslint-disable */

const { useState: useStateOl, useEffect: useEffectOl } = React;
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

function OwnerLeadsSection({ isAdmin }) {
  const [days, setDays] = useStateOl('30');
  const [data, setData] = useStateOl(null);
  const [error, setError] = useStateOl(null);
  const [setupOpen, setSetupOpen] = useStateOl(false);
  const [tick, setTick] = useStateOl(0);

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

  let body;
  if (setupOpen && isAdmin) body = <OwnerLeadsSetup onSaved={() => { setSetupOpen(false); setTick(tick + 1); }} />;
  else if (error) body = <div className="appn-msg appn-msg-error">{error}</div>;
  else if (!data) body = <div className="appn-msg">Loading owner leads…</div>;
  else if (!data.configured) body = <div className="appn-msg">{data.message}{isAdmin ? ' Use Setup above.' : ' Ask an admin to finish setup.'}</div>;
  else body = (
    <React.Fragment>
      <div className="nal-stats">
        <OlStat label="Leads received" value={data.received} sub={data.config.assignee_label ? `assigned to ${data.config.assignee_label}` : 'all assignees'} />
        <OlStat label="Converted" value={data.converted} />
        <OlStat label="Not converted" value={data.not_converted} sub="lost stages" />
        <OlStat label="Still open" value={data.open} sub="neither converted nor lost" />
        <div className="appn-stat"><div className="appn-stat-label">Conversion rate</div><div className="appn-stat-value">{olPct(data.conversion_rate)}</div>
          <div className="appn-stat-sub">converted ÷ received · decided only {olPct(data.decided_conversion_rate)}</div></div>
      </div>
      {data.truncated ? <div className="nal-banner"><strong>Truncated.</strong> Page limit reached; counts may be low.</div> : null}
      <div className="appn-source" style={{ marginTop: 18 }}>
        Source: LeadSimple, read-only. Lead = {data.definitions.lead}. Converted = {data.definitions.converted}. Not converted = {data.definitions.not_converted}.
        Based on each lead’s current stage, so recent periods change as leads progress.
      </div>
    </React.Fragment>
  );
  return <SectionCard title="Owner Leads" action={toolbar}>{body}</SectionCard>;
}

Object.assign(window, { OwnerLeadsSection });
