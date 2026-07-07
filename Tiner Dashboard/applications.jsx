/* Tiner — Applications section (AppFolio rental_applications report)
 *
 * Self-contained widget block appended to the single dashboard tab. It fetches
 * the rental_applications report from the AppFolio proxy and computes every
 * metric client-side.
 *
 * IMPORTANT: the rental_applications report IGNORES from_date/to_date — it
 * always returns a fixed rolling window of roughly the last 30 days of
 * applications (verified against the live API). So there is no "prior 30
 * days" comparison and no 90-day trend possible; every widget below is scoped
 * to the window the report actually gives us.
 */

const { useState: uSApp, useEffect: uEApp, useMemo: uMApp, useCallback: uCApp } = React;

const APPROVAL_TARGET = 60;  // green at/above this %, red below — easy to change.
const DAY_MS = 24 * 60 * 60 * 1000;
const APP_TREND_DAYS = 30;   // matches the report's fixed ~30-day window

// AppFolio rental application statuses grouped into funnel stages.
// Observed: New, Info Needed, In Review, In Screening, Decision Pending,
// Approved, Converting, Converted, Denied, Canceled.
const APP_STAGE_SCREENING = /^(new|info needed|in review|in screening|decision pending)$/i;
const APP_STAGE_APPROVED  = /^(approved|converting|converted)$/i;
const APP_STAGE_DENIED    = /^denied$/i;
const APP_STAGE_CANCELED  = /^cancell?ed$/i;

// Normalize one report row into the booleans + fields the widgets need.
function normalizeApp(row) {
  const status = String(row.status || row.application_status || '').trim() || 'Unknown';
  const received = row.received ? new Date(row.received) : null;
  const validReceived = received && !isNaN(received.getTime()) ? received : null;
  const isApproved = APP_STAGE_APPROVED.test(status) || !!row.approved_at;
  const isDenied = APP_STAGE_DENIED.test(status) || (!!row.denied_at && !isApproved);
  return {
    status,
    isScreening: APP_STAGE_SCREENING.test(status),
    isApproved,
    isDenied,
    isCancelled: APP_STAGE_CANCELED.test(status),
    isDecided: isApproved || isDenied,
    created: validReceived,
    createdDay: validReceived ? String(row.received).slice(0, 10) : null,
    applicant: row.applicants || '—',
    location: row.property_name || row.unit_address || '—',
  };
}

function StageBar({ label, count, total, color, accentLabel }) {
  const pct = total > 0 ? Math.min(100, (count / total) * 100) : 0;
  return (
    <div className="appn-stage">
      <div className="appn-stage-head">
        <span className="appn-stage-label">{label}{accentLabel ? <span className="appn-stage-sub"> · {accentLabel}</span> : null}</span>
        <span className="appn-stage-count">{count}</span>
      </div>
      <div className="appn-stage-track">
        <div className="appn-stage-fill" style={{ width: `${pct}%`, background: color }} />
      </div>
    </div>
  );
}

function ApplicationsSection() {
  const [state, setState] = uSApp({ loading: true, error: null, cards: null });

  const load = uCApp(async () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const base = window.TINER_CONFIG.apiBase || '/api/appfolio';
      // No date params — this report ignores them (see header comment).
      const qs = new URLSearchParams({ paginate_results: 'false' });
      const res = await fetch(`${base}/rental_applications?${qs}`, {
        headers: { Accept: 'application/json' },
        credentials: 'include',
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      const rows = Array.isArray(body) ? body : (body.results || []);
      setState({ loading: false, error: null, cards: rows.map(normalizeApp) });
    } catch (err) {
      setState({ loading: false, error: err.message || String(err), cards: null });
    }
  }, []);

  uEApp(() => { load(); }, [load]);

  const cards = state.cards || [];

  // ── Widget 1: application count (last 30 days) ────────────────────────
  const counts = uMApp(() => {
    const now = Date.now();
    let last30 = 0, approved30 = 0;
    let earliest = null;
    for (const c of cards) {
      if (!c.created) continue;
      if (!earliest || c.created < earliest) earliest = c.created;
      const age = now - c.created.getTime();
      if (age <= 30 * DAY_MS) {
        last30++;
        if (c.isApproved) approved30++;
      }
    }
    return { last30, approved30, earliest };
  }, [cards]);

  // ── Widget 2: status / funnel breakdown ───────────────────────────────
  const funnel = uMApp(() => {
    const applied = cards.length;
    const screening = cards.filter((c) => c.isScreening).length;
    const approved = cards.filter((c) => c.isApproved).length;
    const denied = cards.filter((c) => c.isDenied).length;
    const cancelled = cards.filter((c) => c.isCancelled).length;
    return { applied, screening, approved, denied, cancelled };
  }, [cards]);

  // ── Widget 3: approval % ──────────────────────────────────────────────
  const approval = uMApp(() => {
    const approved = cards.filter((c) => c.isApproved).length;
    const decided = cards.filter((c) => c.isDecided).length;
    const pct = decided > 0 ? (approved / decided) * 100 : 0;
    return { approved, decided, pct };
  }, [cards]);

  // ── Widget 4: daily trend series ──────────────────────────────────────
  const trend = uMApp(() => {
    const days = APP_TREND_DAYS;
    const labels = [];
    const keys = [];
    const buckets = {};
    const today = new Date();
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      const key = d.toISOString().slice(0, 10);
      keys.push(key);
      buckets[key] = 0;
      labels.push(`${d.getMonth() + 1}/${d.getDate()}`);
    }
    for (const c of cards) {
      if (c.createdDay && buckets[c.createdDay] !== undefined) buckets[c.createdDay]++;
    }
    const data = keys.map((k) => buckets[k]);
    const nonZero = data.filter((v) => v > 0).length;
    return { labels, data, hasData: nonZero >= 2 };
  }, [cards]);

  const approvalColor = approval.pct >= APPROVAL_TARGET ? C.good : C.red;

  const body = () => {
    if (state.loading && !state.cards) {
      return <div className="appn-msg">Loading applications from AppFolio…</div>;
    }
    if (state.error) {
      return (
        <div className="appn-msg appn-msg-error">
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Couldn't load applications</div>
          <div style={{ fontSize: 12 }}>{state.error}</div>
        </div>
      );
    }
    if (!cards.length) {
      return <div className="appn-msg">No applications in the current AppFolio report window.</div>;
    }
    return (
      <React.Fragment>
        {/* Top: count + approval % */}
        <div className="appn-stat-row">
          <div className="appn-stat">
            <div className="appn-stat-label">Applications · last 30 days</div>
            <div className="appn-stat-value">{counts.last30}</div>
            <div className="appn-stat-sub">
              {counts.approved30} approved in window
              {counts.earliest ? ` · report window since ${counts.earliest.toLocaleDateString()}` : ''}
            </div>
          </div>
          <div className="appn-stat">
            <div className="appn-stat-label">Approval rate</div>
            <div className="appn-stat-value" style={{ color: approvalColor }}>
              {approval.pct.toFixed(1)}<span style={{ fontSize: 18 }}>%</span>
            </div>
            <div className="appn-stat-sub">{approval.approved} of {approval.decided} decided · target {APPROVAL_TARGET}%</div>
          </div>
        </div>

        {/* Funnel — all rows in the report's fixed window */}
        <div className="appn-block">
          <div className="appn-block-title">Status breakdown · current report window</div>
          <StageBar label="Applied" count={funnel.applied} total={funnel.applied} color={C.blue} />
          <StageBar label="In screening / review" count={funnel.screening} total={funnel.applied} color={C.warn} />
          <StageBar label="Approved" count={funnel.approved} total={funnel.applied} color={C.good} accentLabel="incl. converted" />
          <StageBar label="Denied" count={funnel.denied} total={funnel.applied} color={C.red} />
          <StageBar label="Canceled" count={funnel.cancelled} total={funnel.applied} color={'var(--text-faint)'} />
        </div>

        {/* Trend */}
        <div className="appn-block">
          <div className="appn-block-head">
            <div className="appn-block-title" style={{ margin: 0 }}>New applications per day · last {APP_TREND_DAYS} days</div>
          </div>
          {trend.hasData ? (
            <LineChart
              labels={trend.labels}
              height={170}
              yFormat={(v) => Math.round(v)}
              series={[{ name: 'Applications', color: C.blue, data: trend.data, area: true }]}
            />
          ) : (
            <div className="appn-msg" style={{ border: '1px dashed var(--border)', borderRadius: 8 }}>
              Not enough application activity in the last {APP_TREND_DAYS} days to chart.
            </div>
          )}
        </div>
      </React.Fragment>
    );
  };

  return (
    <SectionCard
      title="Applications"
      accent={C.blue}
      action={
        <button className="icon-btn" title="Refresh applications" onClick={() => load()}>
          {Icon.refresh()}
        </button>
      }
    >
      {body()}
      <div className="appn-source">
        Source: AppFolio rental applications report (by date received). AppFolio
        only returns roughly the last 30 days of applications through its API.
      </div>
    </SectionCard>
  );
}

Object.assign(window, { ApplicationsSection });
