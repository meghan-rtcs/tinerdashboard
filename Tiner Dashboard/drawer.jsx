/* Tiner — drawer for drill-down details */

function Drawer({ open, kind, filter, data, rows, portfolios, portfolioId, onClose }) {
  React.useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  let title = '', sub = '', body = null;
  const portfolioList = portfolios || [];
  const portfolioName = (id) => portfolioList.find(p => p.id === id)?.label || id;

  const filterByPortfolio = (list) => portfolioId === 'all' ? (list || []) : (list || []).filter(r => r.portfolio === portfolioId);

  const emptyState = (msg) => (
    <div style={{ padding: '60px 24px', textAlign: 'center', color: 'var(--text-muted)' }}>
      <div style={{ fontSize: 32, marginBottom: 12, opacity: 0.4 }}>—</div>
      <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--text)' }}>Nothing to show</div>
      <div style={{ fontSize: 12, marginTop: 6, maxWidth: 360, marginLeft: 'auto', marginRight: 'auto', lineHeight: 1.5 }}>{msg}</div>
    </div>
  );

  const renderTenantTable = (rows, opts = {}) => {
    const amountField = opts.amountField || 'balance';
    const amountLabel = opts.amountLabel || 'Balance';
    if (!rows.length) return emptyState('No tenants in this bucket right now.');
    return (
      <table className="dt-table">
        <thead>
          <tr>
            <th>Tenant</th><th>Unit · Portfolio</th><th className="num">{amountLabel}</th><th className="num">Days</th><th>Resolution</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(t => (
            <tr key={t.id}>
              <td><strong>{t.name}</strong><div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Last paid {t.last_paid}</div></td>
              <td>{t.unit}<div style={{ fontSize: 11, color: 'var(--text-faint)' }}>{portfolioName(t.portfolio)}</div></td>
              <td className="num"><strong>{fmt.money(t[amountField], { cents: true })}</strong></td>
              <td className="num">{t.days}</td>
              <td>
                <span className={`badge ${
                  t.resolution === 'Paid' ? 'paid' :
                  t.resolution === 'Plan' ? 'plan' :
                  t.resolution === 'Partial' ? 'partial' :
                  t.status === 'Eviction' ? 'eviction' :
                  'unresolved'
                }`}>
                  {t.resolution === 'Unresolved' && t.status === 'Eviction' ? 'In eviction' : t.resolution}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  };

  if (kind === 'delinquency') {
    // Drop $0 balances from every delinquency view — AppFolio sometimes returns
    // rows with a zero or negative balance (credits / fully resolved) that
    // shouldn't show up in the drill-down list.
    let drillRows = filterByPortfolio(rows.delinquentTenants).filter(t => Number(t.balance) > 0);
    let label = 'Delinquent Tenants';
    let extraSub = `${data.delinquency.total_tenants} tenants · ${fmt.money(data.delinquency.total_amount, { cents: true })} outstanding`;
    let tableOpts = {};
    if (filter === 'aging_0_30') { drillRows = drillRows.filter(t => t.bucket_0_30 > 0); label = 'Delinquent Tenants — 0–30 Days'; tableOpts = { amountField: 'bucket_0_30', amountLabel: '0–30 Balance' }; }
    else if (filter === 'aging_30_60') { drillRows = drillRows.filter(t => t.bucket_30_60 > 0); label = 'Delinquent Tenants — 30–60 Days'; tableOpts = { amountField: 'bucket_30_60', amountLabel: '30–60 Balance' }; }
    else if (filter === 'aging_60_90') { drillRows = drillRows.filter(t => t.bucket_60_90 > 0); label = 'Delinquent Tenants — 60–90 Days'; tableOpts = { amountField: 'bucket_60_90', amountLabel: '60–90 Balance' }; }
    else if (filter === 'aging_90') { drillRows = drillRows.filter(t => t.bucket_90 > 0); label = 'Delinquent Tenants — 90+ Days'; tableOpts = { amountField: 'bucket_90', amountLabel: '90+ Balance' }; }
    else if (filter === 'evictions') { drillRows = drillRows.filter(t => t.status === 'Eviction'); label = 'Evictions in Progress'; }
    else if (filter === 'baby_balances') { drillRows = drillRows.filter(t => t.balance < 200); label = 'Baby Balances (< $200)'; extraSub = `${drillRows.length} tenants under $200 — typically quick-to-resolve`; }
    else if (filter === 'large_balances') { drillRows = drillRows.filter(t => t.balance >= 1000); label = 'Large Balances (≥ $1k)'; }
    else if (filter && filter.startsWith('balance_')) {
      // Generic balance range filter: 'balance_0_50', 'balance_500_1000', 'balance_1000_inf'
      const [, minStr, maxStr] = filter.split('_');
      const min = Number(minStr);
      const max = maxStr === 'inf' ? Infinity : Number(maxStr);
      drillRows = drillRows.filter(t => t.balance >= min && t.balance < max);
      const fmtRange = (min === 0) ? `< ${fmt.money(max, { cents: false })}`
        : (max === Infinity) ? `> ${fmt.money(min, { cents: false })}`
        : `${fmt.money(min, { cents: false })}–${fmt.money(max, { cents: false })}`;
      label = `Balances ${fmtRange}`;
    }
    if (filter && drillRows.length > 0) {
      const sum = drillRows.reduce((s, t) => s + (t[tableOpts.amountField] ?? t.balance), 0);
      extraSub = `${drillRows.length} tenants · ${fmt.money(sum, { cents: true })} ${tableOpts.amountLabel ? `in ${tableOpts.amountLabel.toLowerCase()}` : 'outstanding'}`;
    } else if (filter && drillRows.length === 0) {
      extraSub = `No tenants in this group`;
    }
    title = label;
    sub = extraSub;
    body = renderTenantTable(drillRows, tableOpts);
  }

  if (kind === 'vacancy') {
    let drillRows = filterByPortfolio(rows.vacantUnits);
    let label = 'Total Vacant Units';
    if (filter === 'unrented')          { drillRows = drillRows.filter(u => u.is_unrented);      label = 'Vacant Unrented Units'; }
    else if (filter === 'rented_vacant'){ drillRows = drillRows.filter(u => u.is_rented_vacant); label = 'Vacant Rented Units'; }
    else if (filter === 'unrented_60')  { drillRows = drillRows.filter(u => u.is_unrented_60);   label = 'Vacant Unrented 60+ Days'; }
    else if (filter === 'ready')        { drillRows = drillRows.filter(u => u.is_ready);         label = 'Vacant Unrented READY'; }
    else if (filter === 'ready_30')     { drillRows = drillRows.filter(u => u.is_ready_30);      label = 'Vacant READY 30+ Days'; }
    else if (filter === 'posted')       { drillRows = drillRows.filter(u => u.posted);           label = 'Units Posted to Website'; }
    title = label;
    sub = `${drillRows.length} ${drillRows.length === 1 ? 'unit' : 'units'}`;
    body = drillRows.length === 0 ? emptyState('No units in this group.') : (
      <table className="dt-table">
        <thead>
          <tr><th>Unit</th><th>Portfolio</th><th>Status</th><th className="num">Days</th><th className="num">Listed Rent</th><th>Posted</th></tr>
        </thead>
        <tbody>
          {drillRows.map(u => (
            <tr key={u.id}>
              <td><strong>{u.unit}</strong></td>
              <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{portfolioName(u.portfolio)}</td>
              <td><span className={`badge ${
                u.status === 'Ready' ? 'ready' :
                u.status === 'Ready 30+' ? 'r30' :
                u.status === 'Unrented 60+' ? 'u60' : 'turnover'
              }`}>{u.status}</span></td>
              <td className="num">{u.days}</td>
              <td className="num">{fmt.money(u.rent)}</td>
              <td>{u.posted ? <span style={{ color: 'var(--good)', display: 'inline-flex' }}>{Icon.check()}</span> : <span style={{ color: 'var(--text-faint)', fontSize: 12 }}>—</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  if (kind === 'turns' || kind === 'turn_detail') {
    const drillRows = filterByPortfolio(rows.unitTurns);
    title = 'Active Unit Turns';
    sub = `${drillRows.length} active · ${drillRows.filter(x => x.days_active > 14).length} over 14-day target · avg ${data.turns.avg_days_completed_30d.toFixed(1)}d to complete`;
    body = drillRows.length === 0 ? emptyState('No active unit turns in this portfolio.') : (
      <table className="dt-table">
        <thead>
          <tr><th>Unit</th><th>Portfolio</th><th>Stage</th><th>Started</th><th className="num">Days Active</th><th>Updated</th></tr>
        </thead>
        <tbody>
          {drillRows.map(t => (
            <tr key={t.id}>
              <td><strong>{t.unit}</strong></td>
              <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{portfolioName(t.portfolio)}</td>
              <td><span className="badge pending">{t.stage}</span></td>
              <td>{t.started}</td>
              <td className="num" style={{ color: t.days_active > 14 ? 'var(--bad)' : 'inherit', fontWeight: t.days_active > 14 ? 700 : 500 }}>{t.days_active}{t.days_active > 14 ? ' ⚠' : ''}</td>
              <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{t.last_update}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  if (kind === 'work_orders') {
    let drillRows = filterByPortfolio(rows.workOrders);
    title = 'Active Work Orders';
    if (filter && filter.startsWith('status_')) {
      const status = filter.slice('status_'.length);
      // Closed statuses live in a separate (3-month) list; search both so
      // drilling into closed rows (Completed No Need To Bill) works.
      const closed = filterByPortfolio(rows.workOrdersClosed || []);
      drillRows = drillRows.concat(closed).filter(w => w.status === status);
      title = `Work Orders — ${status}`;
    }
    sub = `${drillRows.length} ${drillRows.length === 1 ? 'work order' : 'work orders'} · unit turns excluded`;
    if (filter && /status_Completed No Need To Bill$/.test(filter)) {
      sub += ' · last 3 months';
    }
    body = drillRows.length === 0 ? emptyState('No work orders in this group.') : (
      <table className="dt-table">
        <thead>
          <tr><th>Work Order</th><th>Unit · Portfolio</th><th>Status</th><th>Type</th><th>Vendor</th><th>Created</th></tr>
        </thead>
        <tbody>
          {drillRows.map(w => (
            <tr key={w.id}>
              <td>
                <strong>{w.number}</strong>
                {w.description && <div style={{ fontSize: 11, color: 'var(--text-muted)', maxWidth: 320, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{w.description.replace(/\s+/g, ' ').trim()}</div>}
              </td>
              <td>{w.unit}<div style={{ fontSize: 11, color: 'var(--text-faint)' }}>{portfolioName(w.portfolio)}</div></td>
              <td><span className="badge pending">{w.status}</span></td>
              <td style={{ fontSize: 12 }}>{w.type}</td>
              <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{w.vendor}</td>
              <td style={{ fontFamily: 'JetBrains Mono, monospace' }}>{w.created}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  if (kind === 'moveins') {
    const drillRows = filterByPortfolio(rows.moveIns);
    title = 'Move-Ins — last 30 days';
    sub = `${drillRows.length} completed`;
    body = drillRows.length === 0 ? emptyState('No move-ins in the last 30 days.') : (
      <table className="dt-table">
        <thead>
          <tr><th>Tenant</th><th>Unit · Portfolio</th><th>Date</th></tr>
        </thead>
        <tbody>
          {drillRows.map(r => (
            <tr key={r.id}>
              <td><strong>{r.tenant}</strong></td>
              <td>{r.unit}<div style={{ fontSize: 11, color: 'var(--text-faint)' }}>{portfolioName(r.portfolio)}</div></td>
              <td style={{ fontFamily: 'JetBrains Mono, monospace' }}>{r.date}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  if (kind === 'renewals' || kind === 'renewals_outstanding' || kind === 'renewals_expiring' || kind === 'renewals_notice') {
    let drillRows = [];
    if (kind === 'renewals_notice') {
      drillRows = filterByPortfolio(rows.renewalsNotice);
      title = 'Notice Given';
      sub = `${drillRows.length} tenants with a scheduled move-out`;
    } else {
      drillRows = filterByPortfolio(rows.renewalsExpiring);
      if (kind === 'renewals_outstanding') {
        drillRows = drillRows.filter(r => !r.move_out && r.intent !== 'Renew');
        title = 'Outstanding Renewals';
        sub = `${drillRows.length} leases ending in the next 30 days without a confirmed intent`;
      } else {
        title = kind === 'renewals_expiring' ? 'Expiring Leases (next 30 days)' : 'Lease Renewals — All';
        sub = `${drillRows.length} active leases ending in the next 30 days · excludes M2M Authorized`;
      }
    }
    body = drillRows.length === 0 ? emptyState('Nothing to show.') : (
      <table className="dt-table">
        <thead>
          <tr><th>Tenant</th><th>Unit · Portfolio</th><th>Lease ends</th><th>Move-out</th><th>Intent</th></tr>
        </thead>
        <tbody>
          {drillRows.map(r => (
            <tr key={r.id}>
              <td><strong>{r.tenant}</strong></td>
              <td>{r.unit}<div style={{ fontSize: 11, color: 'var(--text-faint)' }}>{portfolioName(r.portfolio)}</div></td>
              <td style={{ fontFamily: 'JetBrains Mono, monospace' }}>{r.lease_to}</td>
              <td style={{ fontFamily: 'JetBrains Mono, monospace' }}>{r.move_out || '—'}</td>
              <td><span className={`badge ${
                r.intent === 'Renew' ? 'renewed' :
                r.intent === 'Move-out' ? 'moved-out' :
                'outstanding'
              }`}>{r.intent || '—'}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  if (kind === 'properties_gained' || kind === 'properties_lost') {
    const drillRows = filterByPortfolio(kind === 'properties_gained' ? rows.propertiesGained : rows.propertiesLost);
    title = kind === 'properties_gained' ? 'Gained Properties' : 'Lost Properties';
    const windowText = kind === 'properties_gained'
      ? 'Onboarded in the last 90 days'
      : 'Offboarded recently or in the next 60 days';
    sub = `${drillRows.length} ${drillRows.length === 1 ? 'property' : 'properties'} · ${windowText}`;
    body = drillRows.length === 0 ? emptyState(kind === 'properties_gained' ? 'No properties onboarded in the last 90 days.' : 'No properties offboarding in this window.') : (
      <table className="dt-table">
        <thead>
          <tr><th>Property</th><th>Address</th><th>Portfolio</th><th>{kind === 'properties_gained' ? 'Onboarded' : 'Offboarded'}</th></tr>
        </thead>
        <tbody>
          {drillRows.map(p => (
            <tr key={p.id}>
              <td><strong>{p.property}</strong></td>
              <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{p.address}</td>
              <td style={{ fontSize: 12 }}>{portfolioName(p.portfolio)}</td>
              <td style={{ fontFamily: 'JetBrains Mono, monospace' }}>{p.date}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  if (kind === 'properties_all' || kind === 'units_gained_30' || kind === 'units_lost_30') {
    const drillRows = filterByPortfolio(
      kind === 'properties_all' ? rows.allProperties : kind === 'units_gained_30' ? rows.unitsGained30 : rows.unitsLost30
    );
    const totalU = drillRows.reduce((s, r) => s + r.units, 0);
    title = kind === 'properties_all' ? 'Properties & Units' : kind === 'units_gained_30' ? 'Units Gained — last 30 days' : 'Units Lost — last 30 days';
    sub = `${drillRows.length} ${drillRows.length === 1 ? 'property' : 'properties'} · ${totalU} units` +
      (kind === 'units_gained_30' ? ' · property Created At in the last 30 days' : kind === 'units_lost_30' ? ' · Management End Date in the last 30 days' : '');
    body = drillRows.length === 0 ? emptyState('Nothing in this window.') : (
      <table className="dt-table">
        <thead>
          <tr><th>Property</th><th>Address</th><th>Portfolio</th><th className="num">Units</th>{kind !== 'properties_all' && <th>{kind === 'units_gained_30' ? 'Created' : 'Mgmt. ended'}</th>}</tr>
        </thead>
        <tbody>
          {drillRows.map(p => (
            <tr key={p.id}>
              <td><strong>{p.property}</strong></td>
              <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{p.address}</td>
              <td style={{ fontSize: 12 }}>{portfolioName(p.portfolio)}</td>
              <td className="num">{p.units}</td>
              {kind !== 'properties_all' && <td style={{ fontFamily: 'JetBrains Mono, monospace' }}>{p.date}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  if (kind === 'nonrev') {
    const drillRows = filterByPortfolio(rows.nonRevProperties);
    title = 'Non-Rev Properties';
    sub = `${drillRows.length} ${drillRows.length === 1 ? 'property' : 'properties'} flagged Rentable = No in the AppFolio unit directory · excluded from all dashboard metrics`;
    body = drillRows.length === 0 ? emptyState('No properties are marked non-rev right now.') : (
      <table className="dt-table">
        <thead>
          <tr><th>Property</th><th>Address</th><th className="num">Units</th><th>Unit name(s)</th><th>Portfolio</th></tr>
        </thead>
        <tbody>
          {drillRows.map(p => (
            <tr key={p.id}>
              <td><strong>{p.property}</strong></td>
              <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{p.address}</td>
              <td className="num">{p.units}</td>
              <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{p.unit_names}</td>
              <td style={{ fontSize: 12 }}>{p.portfolio_label !== '—' ? p.portfolio_label : portfolioName(p.portfolio)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  return (
    <React.Fragment>
      <div className={`drawer-backdrop ${open ? 'open' : ''}`} onClick={onClose}/>
      <div className={`drawer ${open ? 'open' : ''}`} aria-hidden={!open}>
        <div className="drawer-head">
          <div>
            <h2>{title || 'Details'}</h2>
            <div className="sub">{sub}</div>
          </div>
          <button className="close-btn" onClick={onClose}>{Icon.x()}</button>
        </div>
        <div className="drawer-body">{body}</div>
      </div>
    </React.Fragment>
  );
}

window.Drawer = Drawer;
