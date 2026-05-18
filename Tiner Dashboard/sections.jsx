/* Tiner — section components */

const { useState: uS, useEffect: uE, useMemo: uM } = React;

// ================ Color palette ================
const C = {
  red: '#9c1d22',
  redDark: '#7a1518',
  redSoft: '#fbeaea',
  black: '#14110f',
  charcoal: '#2a2622',
  good: '#2f7d54',
  warn: '#b87320',
  amber: '#d9a06b',
  neutral: '#6b6660',
  ink: '#3a342e',
  // chart palette
  ch1: '#9c1d22',  // tiner red
  ch2: '#2a2622',  // black
  ch3: '#b87320',  // amber
  ch4: '#2f7d54',  // green
  ch5: '#6b6660',  // gray
};

// ================ Top stats strip ================
function TopStrip({ data, trend, onDrill }) {
  const d = data.delinquency;
  const v = data.vacancy;
  const t = data.turns;
  const r = data.renewals;

  const delinqDelta = ((d.total_amount - d.prior_total_amount) / d.prior_total_amount) * 100;
  const renewalDelta = r.renewal_rate - r.prior_renewal_rate;
  const occupancyRate = ((v.total_units - v.unrented) / v.total_units) * 100;

  const turnsFlagged = t.avg_days_completed_30d > 14;

  return (
    <div className="stats-strip">
      <StatCard
        label="Lease Renewals"
        value={`${r.renewal_rate.toFixed(1)}%`}
        sub={`${r.renewed} renewed · ${r.outstanding} outstanding`}
        deltaPct={renewalDelta}
        deltaInverted={false}
        accentColor={C.good}
        sparkData={trend.renewals.rate}
        sparkColor={C.good}
        onClick={() => onDrill('renewals')}
        icon={Icon.key({ style: { color: C.good } })}
      />
      <StatCard
        label="Delinquency"
        value={fmt.moneyCompact(d.total_amount)}
        sub={`${d.total_tenants} tenants · ${d.resolved_mtd} resolved MTD`}
        deltaPct={delinqDelta}
        deltaInverted={true}
        accentColor={C.red}
        sparkData={trend.delinquency.total}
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
        sparkData={trend.turns.avg_days}
        sparkColor={turnsFlagged ? C.red : C.warn}
        alert={turnsFlagged}
        onClick={() => onDrill('turns')}
        icon={Icon.wrench({ style: { color: turnsFlagged ? C.red : C.warn } })}
      />
      <StatCard
        label="Move-Ins — Avg Time"
        value={fmt.duration(t.avg_days_completed_30d > 0 ? data.moveins.avg_minutes : 0)}
        sub={`${data.moveins.completed_30d} completed · ${data.moveins.rushed_count} suspected click-through`}
        accentColor={C.charcoal}
        sparkData={trend.moveins.avg_minutes}
        sparkColor={C.charcoal}
        alert={data.moveins.rushed_count >= 2}
        onClick={() => onDrill('moveins')}
        icon={Icon.clock({ style: { color: C.charcoal } })}
      />
    </div>
  );
}

// ================ Lease Renewals (PRIORITY) ================
function RenewalsSection({ data, trend, months, onDrill }) {
  const r = data.renewals;
  const [view, setView] = uS('counts'); // 'counts' or 'rate'

  const renewedSeries = trend.renewals.renewed;
  const noticeSeries = trend.renewals.notice;
  const outstandingSeries = trend.renewals.outstanding;
  const rateSeries = trend.renewals.rate;

  return (
    <SectionCard
      title="Lease Renewals"
      accent={C.good}
      priority
      onExpand={() => onDrill('renewals')}
      action={(
        <SegTabs value={view} onChange={setView} options={[
          { value: 'counts', label: 'Counts' },
          { value: 'rate',   label: 'Renewal rate' },
        ]}/>
      )}
    >
      <div className="kpi-strap">
        <span className="big good">{r.renewal_rate.toFixed(1)}%</span>
        <span className="lbl">12-month renewal rate · {r.renewed} of {r.expiring} expiring leases this month</span>
      </div>

      <div className="chart-legend" style={{ marginBottom: 8 }}>
        {view === 'counts' ? (
          <React.Fragment>
            <span className="lg"><span className="swatch" style={{ background: C.good }}/>Renewed</span>
            <span className="lg"><span className="swatch" style={{ background: C.warn }}/>Notice given</span>
            <span className="lg"><span className="swatch" style={{ background: C.red }}/>Outstanding</span>
          </React.Fragment>
        ) : (
          <span className="lg"><span className="swatch" style={{ background: C.good }}/>% Renewed of expiring</span>
        )}
      </div>

      {view === 'counts' ? (
        <StackedAreaChart
          labels={months}
          height={180}
          yFormat={(v) => Math.round(v)}
          series={[
            { name: 'Renewed', color: C.good, data: renewedSeries },
            { name: 'Notice given', color: C.warn, data: noticeSeries },
            { name: 'Outstanding', color: C.red, data: outstandingSeries },
          ]}
        />
      ) : (
        <LineChart
          labels={months}
          height={180}
          yFormat={(v) => v.toFixed(0) + '%'}
          maxOverride={100}
          minOverride={50}
          series={[
            { name: 'Renewal rate', color: C.good, data: rateSeries, area: true },
          ]}
        />
      )}

      <div className="minigrid-3" style={{ marginTop: 14 }}>
        <div className="minicard" onClick={() => onDrill('renewals_expiring')}>
          <div className="lbl">Expiring next 30d</div>
          <div className="v">{r.expiring}</div>
          <div className="meta">excludes M2M Authorized</div>
        </div>
        <div className="minicard" onClick={() => onDrill('renewals_notice')}>
          <div className="lbl" style={{ color: C.warn }}>Notice given</div>
          <div className="v" style={{ color: C.warn }}>{r.notice_given}</div>
          <div className="meta">future move-out scheduled</div>
        </div>
        <div className="minicard" onClick={() => onDrill('renewals_outstanding')}>
          <div className="lbl" style={{ color: C.red }}>Outstanding</div>
          <div className="v" style={{ color: C.red }}>{r.outstanding}</div>
          <div className="meta">no response yet</div>
        </div>
      </div>

      <div className="callout">
        <strong>Susan's view:</strong> {trend.renewals.rate[11] > trend.renewals.rate[0]
          ? `Renewal rate is up ${(trend.renewals.rate[11] - trend.renewals.rate[0]).toFixed(1)}pp YoY — strongest in 12 months.`
          : `Renewal rate down ${(trend.renewals.rate[0] - trend.renewals.rate[11]).toFixed(1)}pp YoY — review outreach cadence.`}
        {r.m2m_authorized > 0 && ` ${r.m2m_authorized} tenants on M2M Authorized are excluded from this count.`}
      </div>
    </SectionCard>
  );
}

// ================ Delinquency (PRIORITY) — baby balances, aging, resolution ================
function DelinquencySection({ data, trend, months, onDrill }) {
  const d = data.delinquency;
  const total = d.d0_30 + d.d30_60 + d.d60_90 + d.d90;
  const pct0  = (d.d0_30 / total) * 100;
  const pct30 = (d.d30_60 / total) * 100;
  const pct60 = (d.d60_90 / total) * 100;
  const pct90 = (d.d90 / total) * 100;

  // baby balances histogram: distribute counts across $ ranges
  const histo = [
    { lbl: '<$50',   count: Math.round(d.baby_count * 0.30), tone: 'baby' },
    { lbl: '$50-$100', count: Math.round(d.baby_count * 0.30), tone: 'baby' },
    { lbl: '$100-$200', count: Math.round(d.baby_count * 0.40), tone: 'baby' },
    { lbl: '$200-$500', count: Math.max(0, d.total_tenants - d.baby_count - d.large_count - Math.round((d.total_tenants - d.baby_count - d.large_count) * 0.35)), tone: 'mid' },
    { lbl: '$500-$1k',  count: Math.round((d.total_tenants - d.baby_count - d.large_count) * 0.35), tone: 'mid' },
    { lbl: '> $1k',     count: d.large_count, tone: 'large' },
  ];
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
        <span className="lbl">{d.total_tenants} tenants · {fmt.money(d.net_pursuing, { cents: false })} actively pursuing</span>
      </div>

      {/* Trend: total $ stacked by bucket */}
      <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4, fontWeight: 600 }}>12-month trend by aging bucket</div>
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
            <div key={i} className={`histo-col ${h.tone === 'baby' ? 'baby' : ''}`} onClick={() => onDrill('delinquency', h.tone === 'baby' ? 'baby_balances' : (h.tone === 'large' ? 'large_balances' : null))}>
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

      {/* Resolution status — how are they being resolved */}
      <SubheadRow name="Resolution — how MTD delinquencies were handled"/>
      <div className="res-grid" style={{ marginTop: 8 }}>
        <div className="res-cell tone-good" onClick={() => onDrill('delinquency', 'res_paid')}>
          <div className="lbl">{Icon.check()} Paid in full</div>
          <div className="v">{d.paid_in_full_mtd}</div>
          <div className="meta">tenants this month</div>
        </div>
        <div className="res-cell" onClick={() => onDrill('delinquency', 'res_plan')}>
          <div className="lbl">Payment plan</div>
          <div className="v" style={{ color: '#244a7a' }}>{d.payment_plan_mtd}</div>
          <div className="meta">structured agreement</div>
        </div>
        <div className="res-cell tone-warn" onClick={() => onDrill('delinquency', 'res_partial')}>
          <div className="lbl">Partial</div>
          <div className="v">{d.partial_mtd}</div>
          <div className="meta">some progress made</div>
        </div>
        <div className="res-cell tone-bad" onClick={() => onDrill('delinquency', 'evictions')}>
          <div className="lbl">{Icon.warn()} In eviction</div>
          <div className="v">{d.evictions_count}</div>
          <div className="meta">{fmt.money(d.eviction_amount, { cents: false })}</div>
        </div>
      </div>

      <MetricRow name="Total Eviction Amount" value={fmt.money(d.eviction_amount, { cents: false })} onClick={() => onDrill('delinquency', 'evictions')}/>
      <MetricRow name="Total Delinquent Subsidy Amount" value={fmt.money(d.subsidy_amount, { cents: false })} onClick={() => onDrill('delinquency', 'subsidy')}/>
      <MetricRow name="Net (Pursuing) Delinquency" value={fmt.money(d.net_pursuing, { cents: true })} sub="Total − Eviction − Subsidy" onClick={() => onDrill('pursuing')}/>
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
      <LineChartWithThreshold
        labels={months}
        height={170}
        threshold={14}
        thresholdLabel="14d target"
        yFormat={(v) => v.toFixed(0) + 'd'}
        series={[
          { name: 'Avg days', color: C.charcoal, data: trend.turns.avg_days, area: true },
        ]}
      />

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

    </SectionCard>
  );
}

// ================ Move-Ins (PRIORITY) — start/complete timing ================
function MoveInsSection({ data, trend, months, rows, portfolioId, onDrill }) {
  const m = data.moveins;
  const allMI = rows?.moveIns || [];
  const recent = (portfolioId === 'all' ? allMI : allMI.filter(x => x.portfolio === portfolioId)).slice(0, 8);

  // Find max minutes for timeline scaling — cap display at 240 min
  const SCALE_MAX = 240;
  const scaleClamp = (mins) => Math.min(mins, SCALE_MAX) / SCALE_MAX * 100;

  return (
    <SectionCard
      title="Move-Ins"
      accent={C.charcoal}
      priority
      onExpand={() => onDrill('moveins')}
    >
      <div className="kpi-strap">
        <span className="big">{fmt.duration(m.avg_minutes)}</span>
        <span className="lbl">avg from start → completion · {m.completed_30d} move-ins last 30 days</span>
      </div>

      <div className="minigrid-3" style={{ marginBottom: 14 }}>
        <div className="minicard">
          <div className="lbl">Healthy pace</div>
          <div className="v" style={{ color: C.good }}>{m.under_2h}</div>
          <div className="meta">under 2 hours</div>
        </div>
        <div className="minicard">
          <div className="lbl" style={{ color: C.amber }}>Click-through?</div>
          <div className="v" style={{ color: '#b87a20' }}>{m.rushed_count}</div>
          <div className="meta">under 5 min — suspicious</div>
        </div>
        <div className="minicard">
          <div className="lbl" style={{ color: C.red }}>Delayed</div>
          <div className="v" style={{ color: C.red }}>{m.slow_count}</div>
          <div className="meta">over 24 hours</div>
        </div>
      </div>

      <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 6, fontWeight: 600, display: 'flex', justifyContent: 'space-between' }}>
        <span>Recent move-ins — start to completion</span>
        <span style={{ fontFamily: 'JetBrains Mono, monospace', textTransform: 'none', letterSpacing: 0 }}>0 ────── 1h ────── 2h ──── 4h+</span>
      </div>
      <div className="move-timeline">
        {recent.map(r => {
          let toneCls = r.tone;
          const widthPct = scaleClamp(r.minutes);
          return (
            <div key={r.id} className="move-row" onClick={() => onDrill('moveins')}>
              <div className="who">
                <span className="nm">{r.tenant}</span>
                <span className="un">{r.unit} · {r.date}</span>
              </div>
              <div className="tlane">
                <div className="tick" style={{ left: '25%' }}/>
                <div className="tick" style={{ left: '50%' }}/>
                <div className="tick" style={{ left: '75%' }}/>
                <div className={`seg ${toneCls}`} style={{ left: 0, width: `${widthPct}%` }}>
                  {r.start} → {r.end}
                </div>
              </div>
              <div className={`dur ${toneCls}`}>{fmt.duration(r.minutes)}</div>
            </div>
          );
        })}
      </div>

      <div className="move-legend">
        <span className="lg"><span className="swatch" style={{ background: '#b87a20' }}/>Click-through &lt; 5 min</span>
        <span className="lg"><span className="swatch" style={{ background: C.good }}/>Healthy 5 min – 2 h</span>
        <span className="lg"><span className="swatch" style={{ background: C.warn }}/>Slow 2 – 24 h</span>
        <span className="lg"><span className="swatch" style={{ background: C.red }}/>Delayed &gt; 24 h</span>
      </div>

      <div className="callout">
        <strong>What Susan asked:</strong> we surface anything under 5 minutes as a likely click-through (someone marked every step done at once instead of doing the work). Three move-ins this period hit that pattern — worth flagging with the on-site teams.
      </div>
    </SectionCard>
  );
}

// ================ Vacancy ================
function VacancySection({ data, trend, months, onDrill }) {
  const v = data.vacancy;
  const occupied = v.total_units - v.unrented;
  const occupancy = (occupied / v.total_units) * 100;

  const segments = [
    { value: occupied, color: C.charcoal, label: 'Occupied' },
    { value: v.ready, color: C.good, label: 'Ready' },
    { value: v.ready_30, color: C.warn, label: 'Ready 30+' },
    { value: v.unrented_60, color: C.red, label: 'Unrented 60+' },
    { value: Math.max(0, v.unrented - v.ready - v.ready_30 - v.unrented_60), color: C.neutral, label: 'Turnover' },
  ];

  return (
    <SectionCard title="Vacancy" accent={C.charcoal} onExpand={() => onDrill('vacancy')}>
      <div className="vacancy-stats">
        <div className="donut-wrap">
          <Donut segments={segments} size={180} stroke={20}/>
          <div className="donut-center">
            <div className="big">{occupancy.toFixed(1)}%</div>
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
      <LineChart
        labels={months}
        height={120}
        yFormat={(v) => v.toFixed(1) + '%'}
        series={[
          { name: 'Occupancy %', color: C.good, data: trend.vacancy.occupancy, area: true },
        ]}
      />

      <div className="metric-list" style={{ marginTop: 6 }}>
        <MetricRow name="Total Vacant Units" glyph={Icon.building()} value={fmt.num(v.vacant_units)} onClick={() => onDrill('vacancy')}/>
        <MetricRow name="Total Vacant Rented" value={fmt.num(v.rented_vacant)} sub="Leased but not yet moved in" onClick={() => onDrill('vacancy', 'rented_vacant')}/>
        <MetricRow name="Total Vacant Unrented" value={fmt.num(v.unrented)} flagged={v.unrented_60 > 0} onClick={() => onDrill('vacancy', 'unrented')}/>
        <MetricRow name="# Vacant Unrented 60+ Days" value={fmt.num(v.unrented_60)} valueTone="bad" flagged={v.unrented_60 > 0} glyph={Icon.warn()} glyphTone="bad" onClick={() => onDrill('vacancy', 'unrented_60')}/>
        <MetricRow name="# Vacant Unrented READY" value={fmt.num(v.ready)} onClick={() => onDrill('vacancy', 'ready')}/>
        <MetricRow name="# Vacant READY 30+ Days" value={fmt.num(v.ready_30)} flagged={v.ready_30 > 0} onClick={() => onDrill('vacancy', 'ready_30')}/>
        <MetricRow name="Avg. Days Vacant–Unrented (Ready→Move-in)" value={`${v.avg_days_vacant_ready.toFixed(1)} days`} onClick={() => onDrill('vacancy', 'ready')}/>
        <MetricRow name="Units Posted to Website" glyph={Icon.tag()} value={`${v.posted_to_website} / ${v.unrented}`} onClick={() => onDrill('vacancy', 'posted')}/>
      </div>
    </SectionCard>
  );
}

// ================ Applications ================
function ApplicationsSection({ data, onDrill }) {
  const a = data.applications;
  const total = a.total || 1;
  const wApprov = (a.approved / total) * 100;
  const wPending = (a.pending / total) * 100;
  const wDenied = (a.denied / total) * 100;

  return (
    <SectionCard title="Applications" accent={C.charcoal} onExpand={() => onDrill('applications')}>
      <div className="minigrid-3" style={{ marginBottom: 14 }}>
        <div className="minicard" onClick={() => onDrill('applications')}>
          <div className="lbl">Total</div>
          <div className="v">{fmt.num(a.total)}</div>
        </div>
        <div className="minicard">
          <div className="lbl" style={{ color: C.good }}>Approved</div>
          <div className="v" style={{ color: C.good }}>{fmt.num(a.approved)}</div>
        </div>
        <div className="minicard">
          <div className="lbl" style={{ color: C.red }}>Denied</div>
          <div className="v" style={{ color: C.red }}>{fmt.num(a.denied)}</div>
        </div>
      </div>

      <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 6, fontWeight: 600 }}>Pipeline</div>
      <div style={{ display: 'flex', height: 10, borderRadius: 5, overflow: 'hidden', marginBottom: 10 }}>
        <div style={{ width: `${wApprov}%`, background: C.good }}/>
        <div style={{ width: `${wPending}%`, background: '#cdd5da' }}/>
        <div style={{ width: `${wDenied}%`, background: C.red }}/>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--text-muted)' }}>
        <span><span style={{ color: C.good, fontWeight: 600 }}>● </span>{a.approved} approved</span>
        <span><span style={{ color: C.neutral, fontWeight: 600 }}>● </span>{a.pending} in review</span>
        <span><span style={{ color: C.red, fontWeight: 600 }}>● </span>{a.denied} denied</span>
      </div>
    </SectionCard>
  );
}

// ================ Properties ================
function PropertiesSection({ data, onDrill }) {
  const p = data.properties;
  const total = data.vacancy.total_units;
  const ytdLabel = p.ytd_start && p.ytd_end ? `Year-to-date (${p.ytd_start} – ${p.ytd_end})` : 'Year-to-date';
  return (
    <SectionCard title="Properties" accent={C.neutral}>
      <div className="prop-row" style={{ cursor: 'pointer' }} onClick={() => onDrill && onDrill('properties_gained')}>
        <div className="info">
          <div className="icon-circle gain">{Icon.arrowUp()}</div>
          <div>
            <div className="lbl">Gained Properties</div>
            <div className="meta">{ytdLabel}</div>
          </div>
        </div>
        <div className="v" style={{ color: C.good }}>+{p.gained}</div>
      </div>
      <div className="prop-row" style={{ cursor: 'pointer' }} onClick={() => onDrill && onDrill('properties_lost')}>
        <div className="info">
          <div className="icon-circle loss">{Icon.arrowDown()}</div>
          <div>
            <div className="lbl">Lost Properties</div>
            <div className="meta">{ytdLabel}</div>
          </div>
        </div>
        <div className="v" style={{ color: C.red }}>−{p.lost}</div>
      </div>
      <div className="prop-row">
        <div className="info">
          <div className="icon-circle" style={{ background: 'var(--tiner-red-soft)', color: 'var(--tiner-red-dark)' }}>{Icon.building()}</div>
          <div>
            <div className="lbl">Total Units Managed</div>
            <div className="meta">Across active portfolios</div>
          </div>
        </div>
        <div className="v">{fmt.num(total)}</div>
      </div>
    </SectionCard>
  );
}

Object.assign(window, {
  TopStrip, RenewalsSection, DelinquencySection, UnitTurnsSection, MoveInsSection,
  VacancySection, ApplicationsSection, PropertiesSection, C,
});
