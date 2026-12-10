/* Tiner Dashboard — main app */

const { useState: useStateA, useEffect: useEffectA, useMemo: useMemoA, useCallback: useCallbackA, useRef: useRefA } = React;

const TWEAKS_DEFAULTS = /*EDITMODE-BEGIN*/{
  "rangeKey": "current_month",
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

function useDashboardData(rangeKey, enabled) {
  const [state, setState] = useStateA({
    loading: true,
    error: null,
    envelope: window.TINER_DATA.EMPTY_ENVELOPE,
    lastSyncedAt: null,
  });
  const reqRef = useRefA(0);
  const abortRef = useRefA(null);

  const load = useCallbackA(async () => {
    if (!enabled) return;
    const req = ++reqRef.current;
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setState(s => ({ ...s, loading: true, error: null }));
    try {
      // Phase 1: raw snapshot data (no portfolio filter — filtering happens
      // client-side via computeViewForPortfolio).
      const envelope = await window.TINER_API.loadDashboard(rangeKey, { signal: controller.signal });
      if (req !== reqRef.current) return;
      // Keep any previously loaded trend history — it does not depend on the
      // selected range, and dropping it here made every trend chart blank out
      // (showing zeros) while the multi-MB history re-download ran.
      setState(s => ({
        loading: false, error: null,
        envelope: { ...envelope, rawTrend: s.envelope?.rawTrend || null },
        lastSyncedAt: new Date(),
      }));

      // Phase 2: raw trend history from daily snapshots. Range-independent,
      // so reuse a recent fetch instead of re-downloading it on every range
      // change (production history is tens of MB).
      const TREND_TTL_MS = 10 * 60 * 1000;
      const cache = window.__tinerTrendCache;
      let rawTrend;
      if (cache && (Date.now() - cache.at) < TREND_TTL_MS) {
        rawTrend = cache.data;
      } else {
        // Share one in-flight download between concurrent loads (e.g. a poll
        // firing right as the TTL expires) so we never fetch history twice.
        if (!window.__tinerTrendPromise) {
          window.__tinerTrendPromise = window.TINER_API.loadDashboardTrends({ signal: controller.signal })
            .then((data) => { window.__tinerTrendCache = { at: Date.now(), data }; return data; })
            .finally(() => { window.__tinerTrendPromise = null; });
        }
        rawTrend = await window.__tinerTrendPromise;
      }
      if (req !== reqRef.current) return;
      setState(s => ({ ...s, envelope: { ...s.envelope, rawTrend }, lastSyncedAt: new Date() }));
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      if (req !== reqRef.current) return;
      console.error('[Tiner] loadDashboard failed:', err);
      setState(s => ({ ...s, loading: false, error: err.message || String(err) }));
    }
  }, [rangeKey, enabled]);

  useEffectA(() => {
    if (enabled) load();
    else {
      reqRef.current++;
      if (abortRef.current) abortRef.current.abort();
      setState(s => ({ ...s, loading: false }));
    }
    return () => {
      if (abortRef.current) abortRef.current.abort();
    };
  }, [load, enabled]);

  // Auto-refresh
  useEffectA(() => {
    const ms = window.TINER_CONFIG.pollIntervalMs;
    if (!ms || !enabled) return;
    const id = setInterval(load, ms);
    return () => clearInterval(id);
  }, [load, enabled]);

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
      <div style={{ fontSize: 18, fontWeight: 600, color: 'var(--text)' }}>
        {loading ? 'Loading…' : error ? 'No data loaded' : 'No data available'}
      </div>
    </div>
  );
}

/* ── App ────────────────────────────────────────────────────────────── */

function App() {
  const [tweaks, setTweak] = useTweaks(TWEAKS_DEFAULTS);
  const [drawer, setDrawer] = useStateA({ open: false, kind: null, filter: null });
  const [tab, setTab] = useStateA('dashboard');
  // Role gates the Account button and the Team Performance tab (admins only).
  // The server enforces both independently — this is just UI.
  const [role, setRole] = useStateA(null);
  // staff: true on /api/me means this session already passed every extra lock.
  const [staff, setStaff] = useStateA(false);
  useEffectA(() => {
    let cancelled = false;
    fetch('/api/me', { credentials: 'include' })
      .then(r => (r.ok ? r.json() : null))
      .then(b => { if (!cancelled && b) { setRole(b.role); setStaff(!!b.staff); } })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const isAdmin = role === 'admin';

  const portfolioId = tweaks.portfolio || 'all';
  const rangeKey = window.TINER_DATA.RANGES[tweaks.rangeKey] ? tweaks.rangeKey : 'current_month';
  const range = window.TINER_DATA.RANGES[rangeKey];

  const { loading, error, envelope, lastSyncedAt, refresh } = useDashboardData(rangeKey, tab === 'dashboard');

  // Filter the raw envelope by portfolio in-memory. This is what makes the
  // portfolio dropdown change instantly — no network call.
  const view = useMemoA(
    () => window.TINER_API.computeViewForPortfolio(envelope, portfolioId),
    [envelope, portfolioId]
  );
  const trend = useMemoA(
    () => envelope.rawTrend
      ? window.TINER_API.computeTrendForPortfolio(envelope.rawTrend, envelope.propertyPortfolioIdx, portfolioId, envelope.hiddenPropertyIds)
      : window.TINER_DATA.makeEmptyTrend(envelope.months.length || window.TINER_CONFIG.trendMonths),
    [envelope.rawTrend, envelope.propertyPortfolioIdx, envelope.hiddenPropertyIds, envelope.months, portfolioId]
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
          {isAdmin && (
            <button
              className="logout-pill"
              title="Change your password"
              onClick={() => { window.location.href = '/account'; }}
            >
              Account
            </button>
          )}
          <button
            className="logout-pill"
            title="Sign out"
            onClick={async () => {
              try { await fetch('/api/logout', { method: 'POST' }); } catch (e) {}
              window.location.href = '/login';
            }}
          >
            Sign out
          </button>
        </div>
      </header>

      {/* Tab bar */}
      <div style={{
        display: 'flex', gap: 4, padding: '0 32px',
        background: 'var(--surface)', borderBottom: '1px solid var(--border)',
      }}>
        {[['dashboard', 'Dashboard'], ['tally', 'Owner Tally'], ['newaccts', 'New Accounts'], ['leads', 'Owner Leads'], ...(isAdmin ? [['team', 'Team Performance']] : [])].map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            style={{
              border: 'none', background: 'transparent', cursor: 'pointer',
              padding: '11px 16px', fontSize: 13.5, fontWeight: 600,
              color: tab === id ? 'var(--tiner-red)' : 'var(--text-muted)',
              borderBottom: tab === id ? '2px solid var(--tiner-red)' : '2px solid transparent',
              marginBottom: -1,
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'team' ? (
        <main className="main">
          <TeamSection dashboardRaw={lastSyncedAt ? envelope.raw : null} staff={staff}/>
        </main>
      ) : tab === 'newaccts' ? (
        <main className="main">
          <NewAccountsSection/>
        </main>
      ) : tab === 'leads' ? (
        <main className="main">
          <OwnerLeadsSection isAdmin={isAdmin}/>
        </main>
      ) : tab === 'tally' ? (
        <main className="main">
          <TallySection/>
        </main>
      ) : (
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
            <PortfolioKpiRow data={data} onDrill={drill}/>

            <div className="grid">
              {/* Priority row 1 */}
              <RenewalsSection data={data} trend={trend} months={months} onDrill={drill}/>
              <DelinquencySection data={data} trend={trend} months={months} rows={rows} portfolioId={portfolioId} onDrill={drill}/>

              {/* Priority row 2 — Renewal Rate sits directly under Lease Renewals (left column) */}
              <RenewalRateSection data={data} onDrill={drill}/>
              <UnitTurnsSection data={data} trend={trend} months={months} rows={rows} portfolioId={portfolioId} onDrill={drill}/>

              {/* Secondary */}
              <MoveInsSection data={data} trend={trend} months={months} rows={rows} portfolioId={portfolioId} onDrill={drill}/>
              <WorkOrdersSection data={data} onDrill={drill}/>
              <VacancySection data={data} trend={trend} months={months} onDrill={drill}/>
              {/* Properties + Non-Rev stacked in the column beside Vacancy */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 18, minWidth: 0 }}>
                <PropertiesSection data={data} onDrill={drill}/>
                <NonRevSection data={data} onDrill={drill}/>
              </div>


              {/* Applications (AppFolio rental_applications) — full width, appended to the single tab */}
              <div className="span-2">
                <ApplicationsSection/>
              </div>

              {/* Leasing (ShowMojo) — showings, leads, days on market, agents */}
              <LeasingSections/>

              {/* All Properties — master address lookup (ignores portfolio filter) */}
              <div className="span-2">
                <AddressesSection properties={window.TINER_API.activeProperties(envelope.raw?.properties)}/>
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
      )}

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
