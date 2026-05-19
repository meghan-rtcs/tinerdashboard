/* Tiner Dashboard — main app */

const { useState: useStateA, useEffect: useEffectA, useMemo: useMemoA, useCallback: useCallbackA, useRef: useRefA } = React;

const TWEAKS_DEFAULTS = /*EDITMODE-BEGIN*/{
  "rangeKey": "last_15",
  "portfolio": "all",
  "accentColor": "#9c1d22",
  "showTrendlines": true,
  "compactDensity": false
}/*EDITMODE-END*/;

function TinerLogo() {
  return (
    <div className="brand-logo">
      <img src="tiner-logo.png" alt="Tiner Properties" className="brand-logo-img"/>
    </div>
  );
}

/* ── Async data hook ────────────────────────────────────────────────── */

function useDashboardData(rangeKey) {
  const [state, setState] = useStateA({
    loading: true,
    error: null,
    envelope: window.TINER_DATA.EMPTY_ENVELOPE,
    lastSyncedAt: null,
  });
  const reqRef = useRefA(0);

  const load = useCallbackA(async () => {
    const req = ++reqRef.current;
    setState(s => ({ ...s, loading: true, error: null }));
    try {
      // Phase 1: raw snapshot data (no portfolio filter — filtering happens
      // client-side via computeViewForPortfolio).
      const envelope = await window.TINER_API.loadDashboard(rangeKey);
      if (req !== reqRef.current) return;
      setState({ loading: false, error: null, envelope, lastSyncedAt: new Date() });

      // Phase 2: 12-month raw trends. Merge into the envelope when done.
      const rawTrend = await window.TINER_API.loadDashboardTrends();
      if (req !== reqRef.current) return;
      setState(s => ({ ...s, envelope: { ...s.envelope, rawTrend }, lastSyncedAt: new Date() }));
    } catch (err) {
      if (req !== reqRef.current) return;
      console.error('[Tiner] loadDashboard failed:', err);
      setState(s => ({ ...s, loading: false, error: err.message || String(err) }));
    }
  }, [rangeKey]);

  useEffectA(() => { load(); }, [load]);

  // Auto-refresh
  useEffectA(() => {
    const ms = window.TINER_CONFIG.pollIntervalMs;
    if (!ms) return;
    const id = setInterval(load, ms);
    return () => clearInterval(id);
  }, [load]);

  return { ...state, refresh: load };
}

/* ── Banners ────────────────────────────────────────────────────────── */

function ErrorBanner({ message, onRetry }) {
  return (
    <div className="hygiene-banner" style={{ borderColor: 'var(--bad)', background: 'rgba(156,29,34,0.04)' }}>
      <span style={{ color: 'var(--bad)', display: 'inline-flex', marginTop: 1 }}>{Icon.warn()}</span>
      <div>
        <div className="h-title">Could not reach AppFolio</div>
        <div className="h-body">
          {message}
          <div style={{ marginTop: 6, color: 'var(--text-muted)' }}>
            Check that <code>window.TINER_CONFIG.apiBase</code> points at a running proxy with valid credentials.
          </div>
        </div>
      </div>
      <button className="toolbar-btn" onClick={onRetry} style={{ marginLeft: 'auto' }}>{Icon.refresh()} Retry</button>
    </div>
  );
}

function LoadingOverlay() {
  return (
    <div style={{
      position: 'fixed', inset: 0, pointerEvents: 'none',
      display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
      paddingTop: 90, zIndex: 50,
    }}>
      <div style={{
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: 8,
        padding: '8px 14px',
        fontSize: 12,
        fontWeight: 500,
        color: 'var(--text-muted)',
        boxShadow: '0 4px 12px rgba(0,0,0,0.06)',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
      }}>
        <span className="status-dot" style={{ background: 'var(--tiner-red)' }}/>
        Loading from AppFolio…
      </div>
    </div>
  );
}

/* ── Empty state ────────────────────────────────────────────────────── */

function EmptyState({ loading, error }) {
  const endpoints = Object.values(window.TINER_API.ENDPOINTS)
    .filter((v, i, a) => a.indexOf(v) === i);
  return (
    <div style={{
      border: '1px dashed var(--border)',
      borderRadius: 12,
      background: 'var(--surface)',
      padding: '56px 40px',
      textAlign: 'center',
      marginTop: 8,
    }}>
      <div style={{
        width: 64, height: 64, borderRadius: '50%',
        background: 'var(--surface-alt)',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        color: 'var(--tiner-red)', marginBottom: 18,
      }}>
        {Icon.building({ width: 28, height: 28 })}
      </div>
      <div style={{ fontSize: 18, fontWeight: 600, color: 'var(--text)', marginBottom: 6 }}>
        {loading
          ? 'Connecting to AppFolio…'
          : error
            ? 'No data loaded'
            : 'Waiting on AppFolio'}
      </div>
      <div style={{ fontSize: 13, color: 'var(--text-muted)', maxWidth: 560, margin: '0 auto', lineHeight: 1.55 }}>
        Point <code style={{ background: 'var(--surface-alt)', padding: '1px 5px', borderRadius: 3, fontFamily: 'JetBrains Mono, monospace', fontSize: 11.5 }}>window.TINER_CONFIG.apiBase</code> at a proxy that forwards to the AppFolio Reports API. See <strong>README.md</strong> for a 30-line reference proxy and the full endpoint mapping.
      </div>
      <div style={{ marginTop: 24, fontSize: 11, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
        Endpoints the dashboard will call
      </div>
      <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 6, justifyContent: 'center', maxWidth: 640, marginInline: 'auto' }}>
        {endpoints.map(name => (
          <span key={name} className="src" style={{ fontSize: 11 }}>{name}</span>
        ))}
      </div>
    </div>
  );
}

/* ── App ────────────────────────────────────────────────────────────── */

function App() {
  const [tweaks, setTweak] = useTweaks(TWEAKS_DEFAULTS);
  const [drawer, setDrawer] = useStateA({ open: false, kind: null, filter: null });

  const portfolioId = tweaks.portfolio || 'all';
  const rangeKey = window.TINER_DATA.RANGES[tweaks.rangeKey] ? tweaks.rangeKey : 'last_15';
  const range = window.TINER_DATA.RANGES[rangeKey];

  const { loading, error, envelope, lastSyncedAt, refresh } = useDashboardData(rangeKey);

  // Filter the raw envelope by portfolio in-memory. This is what makes the
  // portfolio dropdown change instantly — no network call.
  const view = useMemoA(
    () => window.TINER_API.computeViewForPortfolio(envelope, portfolioId),
    [envelope, portfolioId]
  );
  const trend = useMemoA(
    () => envelope.rawTrend
      ? window.TINER_API.computeTrendForPortfolio(envelope.rawTrend, envelope.propertyPortfolioIdx, portfolioId)
      : window.TINER_DATA.makeEmptyTrend(envelope.months.length || window.TINER_CONFIG.trendMonths),
    [envelope.rawTrend, envelope.propertyPortfolioIdx, envelope.months, portfolioId]
  );

  const data = view.snapshot;
  const months = envelope.months;
  const rows = view.rows;
  const portfolios = envelope.portfolios;

  // Apply accent via CSS var
  useEffectA(() => {
    document.documentElement.style.setProperty('--tiner-red', tweaks.accentColor);
  }, [tweaks.accentColor]);

  useEffectA(() => {
    document.body.style.fontSize = tweaks.compactDensity ? '13px' : '14px';
  }, [tweaks.compactDensity]);

  const drill = (kind, filter = null) => setDrawer({ open: true, kind, filter });
  const close = () => setDrawer(d => ({ ...d, open: false }));

  const portfolioObj = portfolios.find(p => p.id === portfolioId) || portfolios[0];

  const syncLabel = !lastSyncedAt
    ? 'Connecting…'
    : `AppFolio sync · ${fmt.relativeTime(lastSyncedAt)}`;

  // True once a real (non-empty) snapshot has loaded.
  const hasData = !!lastSyncedAt && envelope.months.length > 0;

  return (
    <React.Fragment>
      {/* Header */}
      <header className="app-header">
        <div className="brand">
          <TinerLogo/>
          <div className="brand-divider"/>
          <div className="brand-tag">Operations Dashboard</div>
        </div>
        <div className="header-meta">
          <div className="header-status">
            <span className="status-dot" style={{ background: error ? 'var(--bad)' : undefined }}/>
            {syncLabel}
          </div>
          <label className="portfolio-pill" title="Filter dashboard by portfolio / property group">
            <span className="dot"/>
            <span style={{ opacity: 0.7, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Portfolio:</span>
            <select
              className="selectel"
              value={portfolioId}
              onChange={(e) => setTweak('portfolio', e.target.value)}
            >
              {portfolios.map(p => (
                <option key={p.id} value={p.id}>{p.label}{p.units ? ` · ${p.units} units` : ''}</option>
              ))}
            </select>
          </label>
          <div className="range-pill">
            <span className="dot"/>
            {range.label}
          </div>
        </div>
      </header>

      <main className="main">
        <div className="page-title-row">
          <div>
            <h1 className="page-title">Today's Overview</h1>
            <p className="page-sub">
              {portfolioObj?.label || '—'}{portfolioObj?.units ? ` · ${portfolioObj.units} units` : ''} · live KPIs from AppFolio Reports API
            </p>
          </div>
          <div className="toolbar">
            <select
              className="toolbar-select"
              value={rangeKey}
              onChange={(e) => setTweak('rangeKey', e.target.value)}
              title="Date range"
            >
              {Object.entries(window.TINER_DATA.RANGES).map(([k, r]) => (
                <option key={k} value={k}>{r.label}</option>
              ))}
            </select>
            <button className="toolbar-btn">{Icon.filter()} Filters</button>
            <button className="toolbar-btn" onClick={refresh}>{Icon.refresh()} Refresh</button>
            <button className="toolbar-btn primary">{Icon.download()} Export</button>
          </div>
        </div>

        {error && <ErrorBanner message={error} onRetry={refresh}/>}

        {!hasData ? (
          <EmptyState loading={loading} error={error}/>
        ) : (
          <React.Fragment>
            <TopStrip data={data} trend={trend} onDrill={drill}/>

            <div className="grid">
              {/* Priority row 1 */}
              <RenewalsSection data={data} trend={trend} months={months} onDrill={drill}/>
              <DelinquencySection data={data} trend={trend} months={months} onDrill={drill}/>

              {/* Priority row 2 */}
              <UnitTurnsSection data={data} trend={trend} months={months} rows={rows} portfolioId={portfolioId} onDrill={drill}/>
              <MoveInsSection data={data} trend={trend} months={months} rows={rows} portfolioId={portfolioId} onDrill={drill}/>

              {/* Secondary */}
              <VacancySection data={data} trend={trend} months={months} onDrill={drill}/>
              <ApplicationsSection data={data} onDrill={drill}/>
              <div className="span-2">
                <PropertiesSection data={data} onDrill={drill}/>
              </div>
            </div>
          </React.Fragment>
        )}

        <div className="note-strip">
          {Icon.doc()}
          <span>Live data from AppFolio Reports API. Endpoints used:</span>
          {Object.values(window.TINER_API.ENDPOINTS)
            .filter((v, i, a) => a.indexOf(v) === i)
            .map(name => <span key={name} className="src">{name}</span>)
          }
        </div>
      </main>

      <Drawer
        open={drawer.open}
        kind={drawer.kind}
        filter={drawer.filter}
        data={data}
        rows={rows}
        portfolios={portfolios}
        portfolioId={portfolioId}
        onClose={close}
      />

      <TweaksPanel title="Tweaks">
        <TweakSection label="View">
          <TweakSelect
            label="Date range"
            value={tweaks.rangeKey}
            options={Object.entries(window.TINER_DATA.RANGES).map(([k, r]) => ({ value: k, label: r.label }))}
            onChange={(v) => setTweak('rangeKey', v)}
          />
          <TweakSelect
            label="Portfolio"
            value={tweaks.portfolio}
            options={portfolios.map(p => ({ value: p.id, label: p.label }))}
            onChange={(v) => setTweak('portfolio', v)}
          />
        </TweakSection>
        <TweakSection label="Display">
          <TweakToggle label="Trendlines on KPI cards" value={tweaks.showTrendlines} onChange={(v) => setTweak('showTrendlines', v)}/>
          <TweakToggle label="Compact density" value={tweaks.compactDensity} onChange={(v) => setTweak('compactDensity', v)}/>
          <TweakColor
            label="Brand accent"
            value={tweaks.accentColor}
            options={['#9c1d22', '#7a1518', '#b8252b', '#5b1418']}
            onChange={(v) => setTweak('accentColor', v)}
          />
        </TweakSection>
      </TweaksPanel>

      {loading && <LoadingOverlay/>}
    </React.Fragment>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(<App/>);
