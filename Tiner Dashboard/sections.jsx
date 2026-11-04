/* Tiner — section components */

const { useState: uS, useEffect: uE, useMemo: uM } = React;

// ================ Color palette ================
const C = {
  red: '#c0292e',
  redDark: '#9c1d22',
  redSoft: '#fbeaea',
  black: '#14110f',
  charcoal: '#2a2622',
  good: '#2f7d54',
  green: '#2f7d54',
  blue: '#1f6fb8',
  warn: '#e08a1f',
  orange: '#e08a1f',
  yellow: '#e6b800',
  amber: '#d9a06b',
  neutral: '#6b6660',
  ink: '#3a342e',
  // chart palette — primary colors, no black
  ch1: '#c0292e',  // red
  ch2: '#1f6fb8',  // blue
  ch3: '#e08a1f',  // orange
  ch4: '#2f7d54',  // green
  ch5: '#e6b800',  // yellow
};

// ================ Trend placeholder ================
// AppFolio can't backfill historical point-in-time data for delinquency,
// vacancy, renewals, etc. — those trends only exist once our daily cron has
// captured enough snapshots. Until we have ≥2 months of history, show this
// instead of a misleading mostly-zero chart.
function TrendPlaceholder({ historyMonths, height = 150, label = '12-month trend' }) {
  const monthWord = historyMonths === 1 ? 'month' : 'months';
  return (
    <div
      style={{
        height,
        border: '1px dashed var(--border)',
        borderRadius: 8,
        background: 'rgba(0,0,0,0.015)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        padding: '14px 18px',
        color: 'var(--text-muted)',
      }}
    >
      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-ink)', marginBottom: 4 }}>
        {label} — building up
      </div>
      <div style={{ fontSize: 11, lineHeight: 1.45, maxWidth: 360 }}>
        AppFolio doesn't expose historical snapshots for this metric, so the trend
        is built from our own daily captures. We have {historyMonths} {monthWord} of
        history so far — the chart will fill in as snapshots accumulate (one per day at 2 AM PT).
      </div>
    </div>
  );
}

// ================ Portfolio size KPI row ================
// Total Units / Properties / Units Gained / Units Lost. All four read
// property_directory + unit_directory (active-only, non-rev excluded) and are
// live — independent of the toolbar date range. Gained/Lost are the last 30
// days. (Non-revenue is already covered by NonRevSection below.)
function PortfolioKpiRow({ data, onDrill }) {
  const p = data.properties;
  const w = p.unit_movement_window;
  const since = w ? `since ${w.from}` : 'last 30 days';
  return (
    <div className="stats-strip">
      <StatCard live label="Total Units" value={fmt.num(data.vacancy.total_units)}
        sub={`${fmt.num(p.total_properties)} properties`}
        accentColor={C.neutral} onClick={() => onDrill('properties_all')}/>
      <StatCard live label="Properties" value={fmt.num(p.total_properties)}
        sub="active properties"
        accentColor={C.neutral} onClick={() => onDrill('properties_all')}/>
      <StatCard live label="Units Gained" value={fmt.num(p.units_gained_30)}
        sub={`${since} · property created`}
        tone={p.units_gained_30 > 0 ? C.good : undefined}
        accentColor={C.good} onClick={() => onDrill('units_gained_30')}/>
      <StatCard live label="Units Lost" value={fmt.num(p.units_lost_30)}
        sub={`${since} · management ended`}
        tone={p.units_lost_30 > 0 ? C.red : undefined}
        accentColor={C.red} onClick={() => onDrill('units_lost_30')}/>
    </div>
  );
}

// ================ Top stats strip ================
function TopStrip({ data, trend, onDrill }) {
  const d = data.delinquency;
  const v = data.vacancy;
  const t = data.turns;
  const r = data.renewals;

  const delinqDelta = ((d.total_amount - d.prior_total_amount) / d.prior_total_amount) * 100;
  // If we don't have a real prior rate (no prior window fetched), fall back
  // to last month's trend snapshot rather than faking a 0% change. Only do
  // this fallback once we actually have ≥2 months of trend history.
  const renewedSeries = trend.renewals.renewed || [];
  const totalRenewed = renewedSeries.reduce((a, b) => a + b, 0);
  const hasRenewalTrend = (trend.renewal_history_months || 0) >= 2;
  // Hide sparklines until we have real history — otherwise they're a
  // mostly-flat line at zero with a single endpoint, which reads as
  // "everything dropped off a cliff" instead of "we just don't know yet".
  const hasTrend = trend.history_months >= 2;
  const occupancyRate = ((v.total_units - v.unrented) / v.total_units) * 100;

  const turnsFlagged = t.avg_days_completed_30d > 14;

  return (
    <div className="stats-strip">
      <StatCard
        label="Lease Renewals"
        value={`${totalRenewed}`}
        sub={`renewed · last ${renewedSeries.length} mo`}
        accentColor={C.good}
        sparkData={hasRenewalTrend ? renewedSeries : null}
        sparkColor={C.good}
        onClick={() => onDrill('renewals')}
        icon={Icon.key({ style: { color: C.good } })}
      />
      <StatCard
        label="Delinquency"
        value={fmt.moneyCompact(d.total_amount)}
        sub={`${d.total_tenants} tenants · ${d.baby_count} baby balances`}
        deltaPct={delinqDelta}
        deltaInverted={true}
        accentColor={C.red}
        sparkData={hasTrend ? trend.delinquency.total : null}
        sparkColor={C.red}
        alert={d.total_tenants >= 30}
        onClick={() => onDrill('delinquency')}
        icon={Icon.dollar({ style: { color: C.red } })}
      />
      <StatCard
        label="Unit Turns — Avg Days"
        value={t.avg_days_completed_30d.toFixed(1)}
        valueUnit="days"
        sub={`${t.completed_30d} completed · ${t.over_14_count} active > 14d`}
        accentColor={turnsFlagged ? C.red : C.warn}
        sparkData={hasTrend ? trend.turns.avg_days : null}
        sparkColor={turnsFlagged ? C.red : C.warn}
        alert={turnsFlagged}
        onClick={() => onDrill('turns')}
        icon={Icon.wrench({ style: { color: turnsFlagged ? C.red : C.warn } })}
      />
      <StatCard
        label="Move-Ins (30d)"
        value={`${data.moveins.completed_30d}`}
        sub="completed in the last 30 days"
        accentColor={C.blue}
        alert={false}
        onClick={() => onDrill('moveins')}
        icon={Icon.clock({ style: { color: C.blue } })}
      />
    </div>
  );
}

// ================ Lease Renewals (PRIORITY) ================
function RenewalsSection({ data, trend, months, onDrill }) {
  const r = data.renewals;

  const renewedSeries = trend.renewals.renewed || [];
  const totalRenewed = renewedSeries.reduce((a, b) => a + b, 0);
  const renewalHistoryMonths = trend.renewal_history_months || 0;

  return (
    <SectionCard
      title="Lease Renewals"
      accent={C.good}
      priority
      onExpand={() => onDrill('renewals')}
    >
      <div className="kpi-strap">
        <span className="big good">{totalRenewed}</span>
        <span className="lbl">renewed · last {renewedSeries.length} months</span>
      </div>

      {renewalHistoryMonths >= 2 ? (
        <>
          <div className="chart-legend" style={{ marginBottom: 8 }}>
            <span className="lg"><span className="swatch" style={{ background: C.good }}/>Renewals per month</span>
          </div>
          <GroupedBars
            labels={months}
            height={170}
            yFormat={(v) => Math.round(v)}
            series={[
              { name: 'Renewed', color: C.good, data: renewedSeries },
            ]}
          />
        </>
      ) : (
        <TrendPlaceholder historyMonths={renewalHistoryMonths} label="Renewals trend" />
      )}

      <div className="minigrid-3" style={{ marginTop: 14 }}>
        <div className="minicard" onClick={() => onDrill('renewals_expiring')}>
          <div className="lbl">Expiring next 30d</div>
          <div className="v">{r.expiring}</div>
          <div className="meta">from lease expiration detail</div>
        </div>
        <div className="minicard" onClick={() => onDrill('renewals_notice')}>
          <div className="lbl" style={{ color: C.warn }}>Notice given</div>
          <div className="v" style={{ color: C.warn }}>{r.notice_given}</div>
          <div className="meta">tenant tickler · status Notice</div>
        </div>
        <div className="minicard" onClick={() => onDrill('renewals_outstanding')}>
          <div className="lbl" style={{ color: C.red }}>Outstanding</div>
          <div className="v" style={{ color: C.red }}>{r.outstanding}</div>
          <div className="meta">offered via AppFolio, no response yet</div>
        </div>
      </div>

      <div className="callout">
        <strong>MTM Leases:</strong> {r.mtm_leases} currently month-to-month.
        {' '}<strong>Did Not Renew:</strong> {r.did_not_renew} in this window.
      </div>
      <div className="callout" style={{ marginTop: 8 }}>
        Renewed counts include every lease with a new renewal date — even
        renewals completed outside AppFolio's renewal-offer process.
        Offered / Outstanding only track offers sent through AppFolio.
        Monthly counts reflect current tenants; a renewal won't show if that
        tenant has since moved out.
      </div>
    </SectionCard>
  );
}

// ================ Lease Renewal Rate ================
// Grade the renewal % against the 55–75% target band: below = needs attention,
// on target = green, above = excellent.
function gradeRenewal(pct) {
  if (pct == null) return { tone: '', label: 'n/a' };
  if (pct < 55) return { tone: 'bad', label: 'Needs attention' };
  if (pct <= 75) return { tone: 'good', label: 'On target' };
  return { tone: 'good', label: 'Excellent' };
}

function RenewalRateSection({ data, onDrill }) {
  const rp = data.renewalPct || {
    months: [],
    overall: { renewed: 0, did_not_renew: 0, mtm: 0, pending: 0, decided: 0, pct: null },
  };
  const o = rp.overall;
  const grade = gradeRenewal(o.pct);
  const pctText = o.pct == null ? 'n/a' : `${o.pct.toFixed(0)}%`;

  return (
    <SectionCard
      title="Lease Renewal Rate"
      accent={C.good}
      onExpand={() => onDrill('renewals')}
    >
      <div className="kpi-strap">
        <span className={`big ${grade.tone}`}>{pctText}</span>
        <span className="lbl">
          renewed of known outcomes · target 55–75% · <strong className={grade.tone}>{grade.label}</strong>
        </span>
      </div>

      <div className="minigrid-3" style={{ marginTop: 6 }}>
        <div className="minicard">
          <div className="lbl" style={{ color: C.good }}>Renewed</div>
          <div className="v" style={{ color: C.good }}>{o.renewed}</div>
          <div className="meta">signed a new term (all renewals)</div>
        </div>
        <div className="minicard">
          <div className="lbl" style={{ color: C.red }}>Did not renew</div>
          <div className="v" style={{ color: C.red }}>{o.did_not_renew}</div>
          <div className="meta">{o.mtm} month-to-month · {o.pending} pending</div>
        </div>
        <div className="minicard">
          <div className="lbl">Known outcomes</div>
          <div className="v">{o.decided}</div>
          <div className="meta">renewed + did not renew + MTM</div>
        </div>
      </div>

      <SubheadRow name="By month — renewed vs did not renew"/>
      {rp.months.length === 0 ? (
        <div className="empty" style={{ padding: 18, textAlign: 'center', color: 'var(--text-faint)', fontSize: 12 }}>
          No renewal outcomes in the selected period.
        </div>
      ) : (
        <div className="rr-table">
          <div className="rr-row rr-head">
            <span>Month</span>
            <span>Renewed</span>
            <span>Did not renew</span>
            <span>Rate</span>
          </div>
          {rp.months.map((m) => {
            const g = gradeRenewal(m.pct);
            return (
              <div key={m.key} className="rr-row">
                <span>{m.label}</span>
                <span className="tabular">{m.renewed}</span>
                <span className="tabular">{m.did_not_renew + m.mtm}</span>
                <span className={`tabular rr-pct ${g.tone}`}>{m.pct == null ? 'n/a' : `${m.pct.toFixed(0)}%`}</span>
              </div>
            );
          })}
        </div>
      )}

      <div className="callout" style={{ marginTop: 12 }}>
        <strong>Rate = renewed ÷ known outcomes</strong> (renewed + did not renew +
        month-to-month) for each month. Renewed counts every lease with a renewal
        effective that month — same source as the Lease Renewals card — including
        renewals done outside AppFolio's offer process. Non-renewals are only
        visible through AppFolio renewal offers, so the rate is a best-available
        estimate and may run high. Pending offers are shown but not counted.
      </div>
    </SectionCard>
  );
}

// ================ Delinquency (PRIORITY) — baby balances, aging, resolution ================
function DelinquencySection({ data, trend, months, rows, portfolioId, onDrill }) {
  const d = data.delinquency;
  const total = d.d0_30 + d.d30_60 + d.d60_90 + d.d90;
  const pct0  = (d.d0_30 / total) * 100;
  const pct30 = (d.d30_60 / total) * 100;
  const pct60 = (d.d60_90 / total) * 100;
  const pct90 = (d.d90 / total) * 100;

  // Balance distribution — REAL counts, not heuristics. We bucket the actual
  // delinquent-tenant rows by their outstanding balance so what you see in the
  // chart matches exactly what you see when you click into it.
  const allTenants = (rows?.delinquentTenants || [])
    .filter(t => Number(t.balance) > 0)
    .filter(t => portfolioId === 'all' || t.portfolio === portfolioId);
  const HISTO_BUCKETS = [
    { lbl: '<$50',     min: 0,    max: 50,    tone: 'baby'  },
    { lbl: '$50-$100', min: 50,   max: 100,   tone: 'baby'  },
    { lbl: '$100-$200',min: 100,  max: 200,   tone: 'baby'  },
    { lbl: '$200-$500',min: 200,  max: 500,   tone: 'mid'   },
    { lbl: '$500-$1k', min: 500,  max: 1000,  tone: 'mid'   },
    { lbl: '> $1k',    min: 1000, max: Infinity, tone: 'large' },
  ];
  const histo = HISTO_BUCKETS.map(b => ({
    ...b,
    count: allTenants.filter(t => t.balance >= b.min && t.balance < b.max).length,
    filter: `balance_${b.min}_${b.max === Infinity ? 'inf' : b.max}`,
  }));
  const histMax = Math.max(...histo.map(x => x.count), 1);

  return (
    <SectionCard
      title="Delinquencies"
      accent={C.red}
      priority
      onExpand={() => onDrill('delinquency')}
    >
      <div className="kpi-strap">
        <span className="big bad">{fmt.money(d.total_amount, { cents: false })}</span>
        <span className="lbl">{d.total_tenants} current/notice tenants with a balance</span>
      </div>

      {/* Trend: total $ stacked by bucket */}
      <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4, fontWeight: 600 }}>12-month trend by aging bucket</div>
      {trend.history_months >= 2 ? (
        <>
          <StackedAreaChart
            labels={months}
            height={160}
            yFormat={(v) => fmt.moneyCompact(v)}
            series={[
              { name: '0–30 days', color: '#cdd5da', data: trend.delinquency.d0_30 },
              { name: '30–60 days', color: C.amber, data: trend.delinquency.d30_60 },
              { name: '60–90 days', color: C.warn,  data: trend.delinquency.d60_90 },
              { name: '90+ days',   color: C.red,   data: trend.delinquency.d90 },
            ]}
          />

          <div className="aging-legend" style={{ marginTop: 10 }}>
            <span><i className="swatch" style={{ background: '#cdd5da' }}/>0–30 days</span>
            <span><i className="swatch" style={{ background: C.amber }}/>30–60 days</span>
            <span><i className="swatch" style={{ background: C.warn }}/>60–90 days</span>
            <span><i className="swatch" style={{ background: C.red }}/>90+ days</span>
          </div>
        </>
      ) : (
        <TrendPlaceholder historyMonths={trend.history_months} height={160} label="Delinquency trend" />
      )}

      {/* Aging buckets as drillable rows */}
      <div style={{ marginTop: 4 }}>
        <SubheadRow name="Aging buckets — today"/>
        <MetricRow name="0–30 Day Delinquencies" value={fmt.money(d.d0_30, { cents: true })} onClick={() => onDrill('delinquency', 'aging_0_30')}/>
        <MetricRow name="30–60 Day Delinquencies" value={fmt.money(d.d30_60, { cents: true })} onClick={() => onDrill('delinquency', 'aging_30_60')}/>
        <MetricRow name="60–90 Day Delinquencies" value={fmt.money(d.d60_90, { cents: true })} onClick={() => onDrill('delinquency', 'aging_60_90')}/>
        <MetricRow name="90+ Day Delinquencies" value={fmt.money(d.d90, { cents: true })} valueTone="bad" flagged onClick={() => onDrill('delinquency', 'aging_90')}/>
      </div>

      {/* Balance-range histogram: baby vs larger */}
      <SubheadRow name='Balance distribution — "baby balances" vs larger'/>
      <div className="histo" style={{ marginTop: 8 }}>
        {histo.map((h, i) => {
          const heightPct = (h.count / histMax) * 100;
          return (
            <div key={i} className={`histo-col ${h.tone === 'baby' ? 'baby' : ''}`} onClick={() => onDrill('delinquency', h.filter)}>
              <div className="cnt">{h.count}</div>
              <div className="bar" style={{ height: `${heightPct}%`, background: h.tone === 'large' ? C.red : h.tone === 'baby' ? C.amber : '#cdd5da' }}/>
              <div className="lbl">{h.lbl}</div>
            </div>
          );
        })}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 14 }}>
        <span><strong style={{ color: C.amber }}>{d.baby_count}</strong> baby balances under $200 · {fmt.money(d.baby_amount, { cents: false })} total</span>
        <span><strong style={{ color: C.red }}>{d.large_count}</strong> large balances over $1k · {fmt.money(d.large_amount, { cents: false })} total</span>
      </div>

      <SubheadRow name="Eviction"/>
      <MetricRow
        name="In Eviction"
        value={`${d.evictions_count} · ${fmt.money(d.eviction_amount, { cents: false })}`}
        onClick={() => onDrill('delinquency', 'evictions')}
      />
    </SectionCard>
  );
}

// ================ Unit Turns (PRIORITY) — flag > 14 days ================
function UnitTurnsSection({ data, trend, months, rows, portfolioId, onDrill }) {
  const t = data.turns;
  const allTurns = rows?.unitTurns || [];
  const turns = portfolioId === 'all' ? allTurns : allTurns.filter(x => x.portfolio === portfolioId);
  const over14 = turns.filter(x => x.days_active > 14).length;

  return (
    <SectionCard
      title="Unit Turns"
      accent={t.avg_days_completed_30d > 14 ? C.red : C.warn}
      priority
      onExpand={() => onDrill('turns')}
    >
      <div className="kpi-strap">
        <span className={`big ${t.avg_days_completed_30d > 14 ? 'bad' : 'warn'}`}>{t.avg_days_completed_30d.toFixed(1)}</span>
        <span className="lbl">avg days to complete (last 30 days) · target ≤ 14 · {t.completed_30d} completed</span>
      </div>

      {/* Trend with threshold */}
      <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4, fontWeight: 600 }}>12-month avg days · 14-day target</div>
      {trend.history_months >= 2 ? (
        <LineChartWithThreshold
          labels={months}
          height={170}
          threshold={14}
          thresholdLabel="14d target"
          yFormat={(v) => v.toFixed(0) + 'd'}
          series={[
            { name: 'Avg days', color: C.blue, data: trend.turns.avg_days, area: true },
          ]}
        />
      ) : (
        <TrendPlaceholder historyMonths={trend.history_months} height={170} label="Unit turns trend" />
      )}

      <SubheadRow name="Active turns — flagged if > 14 days"/>
      <div style={{ marginTop: 6, maxHeight: 220, overflowY: 'auto' }}>
        {turns.length === 0 && <div className="empty" style={{ padding: 20, textAlign: 'center', color: 'var(--text-faint)', fontSize: 12 }}>No active turns in this portfolio.</div>}
        {turns.map(turn => (
          <div key={turn.id} className={`metric-row ${turn.days_active > 14 ? 'flagged' : ''}`} onClick={() => onDrill('turn_detail')}>
            <div className="name">
              <span className={`glyph ${turn.days_active > 14 ? 'bad' : 'good'}`}>{turn.days_active > 14 ? Icon.warn() : Icon.wrench()}</span>
              <span>
                {turn.unit}
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                  Started {turn.started} · {turn.stage} · updated {turn.last_update}
                </div>
              </span>
            </div>
            <div className={`value ${turn.days_active > 14 ? 'bad' : ''}`}>{turn.days_active}d</div>
          </div>
        ))}
      </div>

      <div className="callout" style={{ marginTop: 12 }}>
        <strong>Heads-up:</strong> these numbers depend on the team using the Unit Turn feature in AppFolio correctly — opening a turn at move-out and closing it (turn end date) when the unit is ready. Missed or stale turns will skew the averages.
      </div>

    </SectionCard>
  );
}

// ================ Move-Ins — count from AppFolio tenant tickler ================
function MoveInsSection({ data, rows, portfolioId, onDrill }) {
  const m = data.moveins;
  const allMI = rows?.moveIns || [];
  const recent = (portfolioId === 'all' ? allMI : allMI.filter(x => x.portfolio === portfolioId)).slice(0, 8);

  return (
    <SectionCard
      title="Move-Ins"
      accent={C.blue}
      onExpand={() => onDrill('moveins')}
    >
      <div className="kpi-strap">
        <span className="big">{m.completed_30d}</span>
        <span className="lbl">move-ins completed in the last 30 days</span>
      </div>

      {recent.length > 0 && (
        <div className="metric-list" style={{ marginTop: 8 }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 6, fontWeight: 600 }}>Recent move-ins</div>
          {recent.map(r => (
            <div key={r.id} className="prop-row" style={{ cursor: 'pointer' }} onClick={() => onDrill('moveins')}>
              <div className="info">
                <div className="icon-circle" style={{ background: 'var(--tiner-red-soft)', color: C.blue }}>{Icon.key ? Icon.key() : Icon.building()}</div>
                <div>
                  <div className="lbl">{r.tenant}</div>
                  <div className="meta">{r.unit}</div>
                </div>
              </div>
              <div className="v" style={{ fontFamily: 'JetBrains Mono, monospace', fontSize: 13 }}>{r.date}</div>
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  );
}

// ================ Work Orders ================
function WorkOrdersSection({ data, onDrill }) {
  const w = data.workOrders || { total: 0, total_unit_turns: 0, by_status: [] };
  const statusTone = (s) => {
    if (/estimate/i.test(s)) return 'warn';
    if (/^new/i.test(s)) return 'bad';
    return '';
  };
  return (
    <SectionCard
      title="Work Orders"
      accent={C.warn}
      onExpand={() => onDrill('work_orders')}
    >
      <div className="kpi-strap">
        <span className="big">{w.total}</span>
        <span className="lbl">active work orders (excludes unit turns)</span>
      </div>

      <div className="metric-list" style={{ marginTop: 8 }}>
        <SubheadRow name="By status"/>
        {w.by_status.length === 0 && (
          <div className="empty" style={{ padding: 20, textAlign: 'center', color: 'var(--text-faint)', fontSize: 12 }}>No active work orders in this portfolio.</div>
        )}
        {w.by_status.map(s => (
          <MetricRow
            key={s.status}
            name={s.status}
            glyph={Icon.wrench()}
            glyphTone={statusTone(s.status)}
            value={s.count}
            valueTone={statusTone(s.status)}
            onClick={() => onDrill('work_orders', `status_${s.status}`)}
          />
        ))}

        <SubheadRow name={`Closed · last 3 months (${w.closed_total || 0})`}/>
        {(w.closed_by_status || []).length === 0 && (
          <div className="empty" style={{ padding: 14, textAlign: 'center', color: 'var(--text-faint)', fontSize: 12 }}>No closed work orders in the last 3 months.</div>
        )}
        {(w.closed_by_status || []).map(s => (
          <MetricRow
            key={s.status}
            name={s.status}
            glyph={Icon.wrench()}
            value={s.count}
            onClick={() => onDrill('work_orders', `status_${s.status}`)}
          />
        ))}
      </div>

      <div className="callout" style={{ marginTop: 12 }}>
        <strong>{w.total_unit_turns}</strong> unit-turn work orders are tracked separately in the Unit Turns card and excluded from the counts above.
      </div>
      <div className="callout" style={{ marginTop: 8 }}>
        Active covers in-flight statuses — New, Assigned, Scheduled,
        Estimate Requested, Estimated, Waiting, and Work Done (all time).
        Closed covers Completed No Need To Bill from the last 3 months.
        Ready to Bill, Completed, and Canceled are not shown.
      </div>
    </SectionCard>
  );
}

// ================ Vacancy ================
function VacancySection({ data, trend, months, onDrill }) {
  const v = data.vacancy;
  const occupied = v.total_units - v.unrented;
  const occupancy = v.total_units > 0 ? (occupied / v.total_units) * 100 : 0;

  const segments = [
    { value: occupied, color: C.blue, label: 'Occupied' },
    { value: v.ready, color: C.good, label: 'Ready' },
    { value: v.ready_30, color: C.warn, label: 'Ready 30+' },
    { value: v.unrented_60, color: C.red, label: 'Unrented 60+' },
    { value: Math.max(0, v.unrented - v.ready - v.ready_30 - v.unrented_60), color: C.neutral, label: 'Turnover' },
  ];

  return (
    <SectionCard title="Vacancy" accent={C.blue} onExpand={() => onDrill('vacancy')}>
      <div className="vacancy-stats">
        <div className="donut-wrap">
          <Donut segments={segments} size={180} stroke={20}/>
          <div className="donut-center">
            <div className="big" style={{ color: C.blue }}>{occupancy.toFixed(1)}%</div>
            <div className="small">Occupied</div>
          </div>
        </div>
        <div className="funnel">
          {segments.map((s, i) => (
            <div className="funnel-row" key={i}>
              <div className="label-line">
                <span className="swatch" style={{ background: s.color }}/>
                {s.label}
              </div>
              <div className="val">{fmt.num(s.value)}</div>
            </div>
          ))}
        </div>
      </div>

      <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4, fontWeight: 600 }}>Occupancy trend — 12 months</div>
      {trend.history_months >= 2 ? (
        <LineChart
          labels={months}
          height={120}
          yFormat={(v) => v.toFixed(1) + '%'}
          series={[
            { name: 'Occupancy %', color: C.good, data: trend.vacancy.occupancy, area: true },
          ]}
        />
      ) : (
        <TrendPlaceholder historyMonths={trend.history_months} height={120} label="Occupancy trend" />
      )}

      <div className="metric-list" style={{ marginTop: 6 }}>
        <MetricRow name="Total Vacant Units" glyph={Icon.building()} value={fmt.num(v.vacant_units)} onClick={() => onDrill('vacancy')}/>
        <MetricRow name="Total Vacant Rented" value={fmt.num(v.rented_vacant)} sub="Leased but not yet moved in" onClick={() => onDrill('vacancy', 'rented_vacant')}/>
        <MetricRow name="Total Vacant Unrented" value={fmt.num(v.unrented)} flagged={v.unrented_60 > 0} onClick={() => onDrill('vacancy', 'unrented')}/>
        <MetricRow name="# Vacant Unrented 60+ Days" value={fmt.num(v.unrented_60)} valueTone="bad" flagged={v.unrented_60 > 0} glyph={Icon.warn()} glyphTone="bad" onClick={() => onDrill('vacancy', 'unrented_60')}/>
        <MetricRow name="# Vacant Unrented READY" value={fmt.num(v.ready)} onClick={() => onDrill('vacancy', 'ready')}/>
        <MetricRow name="# Vacant READY 30+ Days" value={fmt.num(v.ready_30)} flagged={v.ready_30 > 0} onClick={() => onDrill('vacancy', 'ready_30')}/>
        <MetricRow name="Avg. Days Vacant" value={`${v.avg_days_vacant.toFixed(1)} days`} sub="across all vacant units" onClick={() => onDrill('vacancy', 'unrented')}/>
        <MetricRow name="Units Posted to Website" glyph={Icon.tag()} value={fmt.num(v.posted_to_website)} onClick={() => onDrill('vacancy', 'posted')}/>
      </div>
    </SectionCard>
  );
}

// ================ Properties ================
function PropertiesSection({ data, onDrill }) {
  const p = data.properties;
  const totalUnits = data.vacancy.total_units;
  const totalProps = p.total_properties || 0;
  const gainedMeta = p.gained_window
    ? `${p.gained_window.from} → ${p.gained_window.to} (last 90 days)`
    : 'Recently onboarded';
  const lostMeta = p.lost_window
    ? `${p.lost_window.from} → ${p.lost_window.to} (−30 to +60 days)`
    : 'Recently or upcoming offboard';
  return (
    <SectionCard title="Properties" accent={C.neutral}>
      {/* Point-in-time totals — the reconcilable base. Properties (count) and
          units are shown on separate rows so the two bases never get mixed. */}
      <div className="prop-row">
        <div className="info">
          <div className="icon-circle" style={{ background: 'var(--tiner-red-soft)', color: 'var(--tiner-red-dark)' }}>{Icon.building()}</div>
          <div>
            <div className="lbl">Properties Managed</div>
            <div className="meta">Active properties, right now</div>
          </div>
        </div>
        <div className="v">{fmt.num(totalProps)}</div>
      </div>
      <div className="prop-row">
        <div className="info">
          <div className="icon-circle" style={{ background: 'var(--tiner-red-soft)', color: 'var(--tiner-red-dark)' }}>{Icon.building()}</div>
          <div>
            <div className="lbl">Total Units Managed</div>
            <div className="meta">Units across those properties</div>
          </div>
        </div>
        <div className="v">{fmt.num(totalUnits)}</div>
      </div>

      <SubheadRow name="Recent movement (properties)"/>
      <div className="prop-row" style={{ cursor: 'pointer' }} onClick={() => onDrill && onDrill('properties_gained')}>
        <div className="info">
          <div className="icon-circle gain">{Icon.arrowUp()}</div>
          <div>
            <div className="lbl">Gained</div>
            <div className="meta">{gainedMeta}</div>
          </div>
        </div>
        <div className="v" style={{ color: C.good }}>+{p.gained}</div>
      </div>
      <div className="prop-row" style={{ cursor: 'pointer' }} onClick={() => onDrill && onDrill('properties_lost')}>
        <div className="info">
          <div className="icon-circle loss">{Icon.arrowDown()}</div>
          <div>
            <div className="lbl">Lost</div>
            <div className="meta">{lostMeta}</div>
          </div>
        </div>
        <div className="v" style={{ color: C.red }}>−{p.lost}</div>
      </div>

      <div className="callout" style={{ marginTop: 12 }}>
        Gained and Lost count <strong>properties</strong> over independent rolling
        windows (Gained looks back 90 days; Lost spans 30 days back to 60 days
        ahead), so they overlap and <strong>do not add up to</strong> the totals
        above — read them as churn signals, not a net change.
      </div>
    </SectionCard>
  );
}

function NonRevSection({ data, onDrill }) {
  const nr = data.nonRev || { properties: 0, units: 0 };
  return (
    <SectionCard title="Non-Rev Properties" accent={C.neutral} onExpand={() => onDrill('nonrev')}>
      <div className="prop-row" style={{ cursor: 'pointer' }} onClick={() => onDrill && onDrill('nonrev')}>
        <div className="info">
          <div className="icon-circle" style={{ background: 'var(--tiner-red-soft)', color: 'var(--tiner-red-dark)' }}>{Icon.building()}</div>
          <div>
            <div className="lbl">Marked Non-Rev</div>
            <div className="meta">Unit directory: Rentable = No</div>
          </div>
        </div>
        <div className="v">{fmt.num(nr.properties)}</div>
      </div>
      <div className="callout" style={{ marginTop: 12 }}>
        These properties are flagged <strong>non-revenue</strong> in AppFolio
        (every unit has Rentable = No) and are <strong>excluded from all
        dashboard metrics</strong> — property and unit totals, vacancy,
        delinquency, renewals, turns, work orders, move-ins, and trends.
        Click to audit the list.
      </div>
    </SectionCard>
  );
}

Object.assign(window, {
  TopStrip, PortfolioKpiRow, RenewalsSection, RenewalRateSection, DelinquencySection, UnitTurnsSection, MoveInsSection,
  WorkOrdersSection, VacancySection, PropertiesSection, NonRevSection, C,
});
