/* Tiner Dashboard — New Accounts tab: time to market and time to rent.
 * Reads GET /api/new-accounts (server/newaccounts.js). null dates/days render as "—" (never 0). */

/* eslint-disable */

const { useState: useStateNa, useEffect: useEffectNa, useMemo: useMemoNa } = React;

const NA_STATUS = {
  rented: 'Rented', on_market: 'On market', not_listed: 'Not listed yet',
  tenant_in_place: 'Tenant in place', moved_in_no_listing: 'Moved in, no listing',
};
const NA_FLAGS = {
  listing_before_start: 'ShowMojo listing was created before the management start date.',
  no_units_found: 'No AppFolio units found for this property, so ShowMojo could not be matched.',
  management_ended: 'Management has ended for this property.',
};
const NA_RANGES = [['90', 'Started in last 90 days'], ['180', 'Started in last 180 days'], ['365', 'Started in last year']];
const naMonths = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function naDay(s) { if (!s) return '—'; const [y, m, d] = s.split('-').map(Number); return `${naMonths[m - 1]} ${d}, ${y}`; }
const naN = (v) => (v == null ? '—' : Number(v).toLocaleString());
const NA_UNASSIGNED = 'Unassigned';

function naMedian(a) {
  const s = a.filter(Number.isFinite).sort((x, y) => x - y);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function naManagers(r) {
  return (r.property_managers && r.property_managers.length) ? r.property_managers : [r.property_manager || NA_UNASSIGNED];
}
function naFilterRows(rows, manager) {
  if (!manager || manager === 'all') return rows;
  return rows.filter((r) => naManagers(r).includes(manager));
}
function naSummarize(rows) {
  const dl = rows.map((r) => r.days_to_list).filter((x) => x != null && x >= 0);
  const dr = rows.map((r) => r.days_to_rent).filter((x) => x != null && x >= 0);
  const count = (s) => rows.filter((r) => r.status === s).length;
  const manager_counts = {};
  for (const r of rows) for (const m of naManagers(r)) manager_counts[m] = (manager_counts[m] || 0) + 1;
  return {
    properties: rows.length, rented: count('rented'), on_market: count('on_market'), not_listed: count('not_listed'),
    tenant_in_place: count('tenant_in_place'), moved_in_no_listing: count('moved_in_no_listing'),
    median_days_to_list: naMedian(dl), median_days_to_rent: naMedian(dr), n_days_to_list: dl.length, n_days_to_rent: dr.length,
    manager_counts,
  };
}
function naManagerOptions(rows) {
  const counts = naSummarize(rows).manager_counts;
  const names = Object.keys(counts).filter((n) => n !== NA_UNASSIGNED).sort((a, b) => a.localeCompare(b));
  if (counts[NA_UNASSIGNED]) names.push(NA_UNASSIGNED);
  return names;
}

function NaStat({ label, value, sub, onClick, active }) {
  const clickable = typeof onClick === 'function';
  return (
    <div
      className={`appn-stat${clickable ? ' nal-click' : ''}`}
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={onClick}
      onKeyDown={clickable ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } } : undefined}
      style={active ? { boxShadow: '0 0 0 1px var(--tiner-red)' } : undefined}
    >
      <div className="appn-stat-label">{label}</div>
      <div className="appn-stat-value">{value == null ? '—' : Number(value).toLocaleString()}</div>
      {sub ? <div className="appn-stat-sub">{sub}</div> : null}
    </div>
  );
}

function NewAccountsSection() {
  const [days, setDays] = useStateNa('180');
  const [manager, setManager] = useStateNa('all');
  const [data, setData] = useStateNa(null);
  const [error, setError] = useStateNa(null);

  useEffectNa(() => {
    let off = false;
    setData(null); setError(null);
    const d = new Date(); d.setDate(d.getDate() - Number(days));
    const since = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    fetch(`/api/new-accounts?since=${since}`, { credentials: 'include', headers: { Accept: 'application/json' } })
      .then(async (r) => { const b = await r.json().catch(() => ({})); if (!r.ok) throw new Error(b.error || `HTTP ${r.status}`); return b; })
      .then((b) => { if (!off) setData(b); })
      .catch((e) => { if (!off) setError(e.message); });
    return () => { off = true; };
  }, [days]);

  const allRows = data?.rows || [];
  const managerNames = useMemoNa(() => naManagerOptions(allRows), [data]);
  const managerCounts = useMemoNa(() => naSummarize(allRows).manager_counts, [data]);
  const rows = useMemoNa(() => naFilterRows(allRows, manager), [data, manager]);
  const s = useMemoNa(() => naSummarize(rows), [rows]);

  useEffectNa(() => {
    if (manager !== 'all' && managerNames.length && !managerNames.includes(manager)) setManager('all');
  }, [manager, managerNames]);

  const toolbar = (
    <div className="toolbar">
      <select className="toolbar-select" value={days} onChange={(e) => setDays(e.target.value)}>
        {NA_RANGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      <select className="toolbar-select" value={manager} onChange={(e) => setManager(e.target.value)} aria-label="Property Manager">
        <option value="all">All Managers</option>
        {managerNames.map((name) => (
          <option key={name} value={name}>{name}{managerCounts[name] != null ? ` (${managerCounts[name]})` : ''}</option>
        ))}
      </select>
    </div>
  );

  let body;
  if (error) body = <div className="appn-msg appn-msg-error">{error}</div>;
  else if (!data) body = <div className="appn-msg">Loading new accounts…</div>;
  else {
    body = (
      <React.Fragment>
        <div className="nal-stats">
          <NaStat label="New properties" value={s.properties} sub="management started in range" />
          <NaStat label="Rented" value={s.rented} sub="listed and moved in" />
          <NaStat label="On market" value={s.on_market} sub="listed, no move-in yet" />
          <NaStat label="Median start → listing" value={s.median_days_to_list} sub={`days · ${s.n_days_to_list} properties`} />
          <NaStat label="Median listing → move-in" value={s.median_days_to_rent} sub={`days · ${s.n_days_to_rent} properties`} />
        </div>
        {managerNames.length ? (
          <div className="nal-stats">
            {managerNames.map((name) => (
              <NaStat
                key={name}
                label={name}
                value={managerCounts[name] || 0}
                onClick={() => setManager(manager === name ? 'all' : name)}
                active={manager === name}
              />
            ))}
          </div>
        ) : null}
        <div style={{ overflowX: 'auto', marginTop: 16 }}>
          <table className="dt-table">
            <thead>
              <tr>
                <th>Property</th><th>Property Manager</th><th>Management start</th><th>Listed (ShowMojo)</th><th>Move-in</th>
                <th className="num">Start → listing</th><th className="num">Listing → move-in</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.property_id}>
                  <td title={r.address || ''}>{r.property_name || r.property_id}{r.units > 1 ? ` (${r.units} units)` : ''}
                    {r.flags.map((f) => <span key={f} className="nal-flag" title={NA_FLAGS[f] || f}>check</span>)}</td>
                  <td>{r.property_manager || NA_UNASSIGNED}</td>
                  <td>{naDay(r.management_start_date)}</td>
                  <td>{naDay(r.listing_date)}</td>
                  <td>{naDay(r.move_in_date)}</td>
                  <td className="num">{naN(r.days_to_list)}</td>
                  <td className="num">{naN(r.days_to_rent)}</td>
                  <td>{NA_STATUS[r.status] || r.status}</td>
                </tr>
              ))}
              {!rows.length ? <tr><td colSpan={8} style={{ color: 'var(--text-muted)' }}>No properties started management in this range.</td></tr> : null}
            </tbody>
          </table>
        </div>
        <div className="appn-source" style={{ marginTop: 18 }}>
          Start = AppFolio management start date. Listed = when the listing was created in ShowMojo (matched to AppFolio by unit rentable ID, not by address); this can be earlier than first public marketing.
          Move-in = AppFolio tenant move-in on or after the listing. “—” means the date does not exist yet, not zero. “Tenant in place” = a tenant was already living there when management began, so there was no lease-up.
          Medians exclude negative values (listing before management start).
        </div>
      </React.Fragment>
    );
  }
  return <SectionCard title="New Accounts" action={toolbar}>{body}</SectionCard>;
}

Object.assign(window, { NewAccountsSection });
