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
  const priorRate = (r.prior_renewal_rate != null)
    ? r.prior_renewal_rate
    : (trend.history_months >= 2 && trend.renewals.rate && trend.renewals.rate.length >= 2
        ? trend.renewals.rate[trend.renewals.rate.length - 2]
        : null);
  const renewalDelta = (priorRate != null && priorRate > 0)
    ? r.renewal_rate - priorRate
    : null;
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
        value={`${r.renewal_rate.toFixed(1)}%`}
        sub={`${r.renewed} renewed · ${r.outstanding} outstanding`}
        deltaPct={renewalDelta}
        deltaInverted={false}
        accentColor={C.good}
        sparkData={hasTrend ? trend.renewals.rate : null}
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
        label="Move-Ins — Avg Time"
        value={'—'}
        sub={`${data.moveins.completed_30d} completed (30d) · timing coming soon from Aptly`}
        accentColor={C.blue}
        sparkData={hasTrend ? trend.moveins.avg_minutes : null}
        sparkColor={C.blue}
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
    >
      <div className="kpi-strap">
        <span className="big good">{r.renewal_rate.toFixed(1)}%</span>
        <span className="lbl">Renewal rate · {r.renewed} renewed of {r.offered} offered</span>
      </div>

      {trend.history_months >= 2 ? (
        <>
          <div className="chart-legend" style={{ marginBottom: 8 }}>
            <span className="lg"><span className="swatch" style={{ background: C.good }}/>Renewed</span>
            <span className="lg"><span className="swatch" style={{ background: C.warn }}/>Notice given</span>
            <span className="lg"><span className="swatch" style={{ background: C.red }}/>Outstanding</span>
          </div>
          <StackedAreaChart
            labels={months}
            height={150}
            yFormat={(v) => Math.round(v)}
            series={[
              { name: 'Renewed', color: C.good, data: renewedSeries },
              { name: 'Notice given', color: C.warn, data: noticeSeries },
              { name: 'Outstanding', color: C.red, data: outstandingSeries },
            ]}
          />

          <div className="chart-legend" style={{ margin: '12px 0 8px' }}>
            <span className="lg"><span className="swatch" style={{ background: C.good }}/>Renewal rate (% of offered)</span>
          </div>
          <LineChart
            labels={months}
            height={110}
            yFormat={(v) => v.toFixed(0) + '%'}
            maxOverride={100}
            minOverride={0}
            series={[
              { name: 'Renewal rate', color: C.good, data: rateSeries, area: true },
            ]}
          />
        </>
      ) : (
        <TrendPlaceholder historyMonths={trend.history_months} label="Renewals trend" />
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
          <div className="meta">offered, no response yet</div>
        </div>
      </div>

      <div className="callout">
        <strong>MTM Leases:</strong> {r.mtm_leases} currently month-to-month.
        {' '}<strong>Did Not Renew:</strong> {r.did_not_renew} in this window.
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

// ================ Move-Ins (PRIORITY) — start/complete timing ================
function MoveInsSection({ data, trend, months, rows, portfolioId, onDrill }) {
  const m = data.moveins;
  if (m?.coming_soon) {
    return (
      <SectionCard title="Move-Ins" accent={C.blue} onExpand={() => onDrill('moveins')}>
        <div className="kpi-strap">
          <span className="big">{m.completed_30d}</span>
          <span className="lbl">move-ins completed in the last 30 days · tenant tickler</span>
        </div>
        <div className="minigrid-3" style={{ marginTop: 12 }}>
          <div className="minicard">
            <div className="lbl">Avg minutes (start → complete)</div>
            <div className="v" style={{ color: 'var(--text-muted)' }}>—</div>
            <div className="meta">coming soon · Aptly</div>
          </div>
          <div className="minicard">
            <div className="lbl">Suspected click-through</div>
            <div className="v" style={{ color: 'var(--text-muted)' }}>—</div>
            <div className="meta">coming soon · Aptly</div>
          </div>
          <div className="minicard">
            <div className="lbl">Slow (&gt; 24h)</div>
            <div className="v" style={{ color: 'var(--text-muted)' }}>—</div>
            <div className="meta">coming soon · Aptly</div>
          </div>
        </div>
        <div className="callout" style={{ marginTop: 14 }}>
          <strong>Heads-up:</strong> the count above is real (from AppFolio's tenant tickler).
          Timing metrics — average duration, 2–24h band, and rushed/slow flags — are tracked in Aptly and will appear here once that integration is wired up.
        </div>
      </SectionCard>
    );
  }
  const allMI = rows?.moveIns || [];
  const recent = (portfolioId === 'all' ? allMI : allMI.filter(x => x.portfolio === portfolioId)).slice(0, 8);

  // Find max minutes for timeline scaling — cap display at 240 min
  const SCALE_MAX = 240;
  const scaleClamp = (mins) => Math.min(mins, SCALE_MAX) / SCALE_MAX * 100;

  return (
    <SectionCard
      title="Move-Ins"
      accent={C.blue}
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
        <strong>Note:</strong> we surface anything under 5 minutes as a likely click-through (someone marked every step done at once instead of doing the work). Three move-ins this period hit that pattern — worth flagging with the on-site teams.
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

// ================ Applications ================
function ApplicationsSection({ data, onDrill }) {
  return <ComingSoonSection title="Applications" source="Aptly API"/>;
}

// ================ Coming Soon placeholder (Aptly-sourced panels) ================
function ComingSoonSection({ title, source }) {
  return (
    <SectionCard title={title} accent={C.neutral}>
      <div style={{
        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
        padding: '48px 16px', textAlign: 'center', gap: 10,
      }}>
        <div style={{
          width: 46, height: 46, borderRadius: '50%',
          background: 'var(--tiner-red-soft)', color: 'var(--tiner-red-dark)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>{Icon.clock ? Icon.clock() : Icon.refresh()}</div>
        <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text)' }}>Coming soon</div>
        <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
          Data will flow in from the <strong>{source}</strong> once that integration is live.
        </div>
      </div>
    </SectionCard>
  );
}

// ================ Properties ================
function PropertiesSection({ data, onDrill }) {
  const p = data.properties;
  const total = data.vacancy.total_units;
  const gainedMeta = p.gained_window
    ? `Onboarded in the last 90 days (since ${p.gained_window.from})`
    : 'Recently onboarded';
  const lostMeta = p.lost_window
    ? `Offboarding ${p.lost_window.from} → ${p.lost_window.to}`
    : 'Recently or upcoming offboard';
  return (
    <SectionCard title="Properties" accent={C.neutral}>
      <div className="prop-row" style={{ cursor: 'pointer' }} onClick={() => onDrill && onDrill('properties_gained')}>
        <div className="info">
          <div className="icon-circle gain">{Icon.arrowUp()}</div>
          <div>
            <div className="lbl">Gained Properties</div>
            <div className="meta">{gainedMeta}</div>
          </div>
        </div>
        <div className="v" style={{ color: C.good }}>+{p.gained}</div>
      </div>
      <div className="prop-row" style={{ cursor: 'pointer' }} onClick={() => onDrill && onDrill('properties_lost')}>
        <div className="info">
          <div className="icon-circle loss">{Icon.arrowDown()}</div>
          <div>
            <div className="lbl">Lost Properties</div>
            <div className="meta">{lostMeta}</div>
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
