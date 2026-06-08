/* Tiner — Applications (Aptly) section
 *
 * Self-contained widget block appended to the single dashboard tab. It fetches
 * the full Aptly card list from our own /api/applications proxy (1-hour cached
 * server-side) and computes every metric client-side. No region grouping.
 */

const { useState: uSApp, useEffect: uEApp, useMemo: uMApp, useCallback: uCApp } = React;

// Aptly status uuid → funnel stage. Unknown uuids fall back to appStatus.status.
const APTLY_STAGE = {
  'app-incomplete': 'incomplete',
  'app-some-incomplete': 'incomplete',
  'pending-screening': 'screening',
  'pending-decision': 'screening',
  'application-approved': 'approved',
  'application-denied': 'denied',
  'application-cancelled': 'cancelled',
  'application-closed': 'closed',
};

const APPROVAL_TARGET = 60;  // green at/above this %, red below — easy to change.
const DAY_MS = 24 * 60 * 60 * 1000;

// Normalize one raw Aptly card into the booleans + fields the widgets need.
function normalizeCard(card) {
  const status = card.appStatus || {};
  const uuid = status.uuid || '';
  const isApproved = !!card.appStatusIsApproved;
  const isCancelled = !!card.appCancelled;
  const isIncomplete = uuid === 'app-incomplete' || uuid === 'app-some-incomplete';
  const isScreening = uuid === 'pending-screening' || uuid === 'pending-decision';
  const isDecided = !isCancelled && !isIncomplete && !isScreening;
  const rent = card.rent && card.rent.amount != null ? card.rent.amount : null;
  const startDate = card.startDate || null;
  const isConverted = isApproved && !!startDate && rent != null;
  const created = card.appCreated ? new Date(card.appCreated) : null;
  const applicant = (card.appPrimaryApplicant && card.appPrimaryApplicant[0] && card.appPrimaryApplicant[0].name) || '—';
  const location = (card.appLocation && card.appLocation[0] && card.appLocation[0].name) || '—';
  return {
    uuid,
    stage: APTLY_STAGE[uuid] || (status.status || 'unknown'),
    statusLabel: status.status || APTLY_STAGE[uuid] || 'Unknown',
    isApproved, isCancelled, isIncomplete, isScreening, isDecided, isConverted,
    archived: !!card.archived,
    created: created && !isNaN(created.getTime()) ? created : null,
    createdDay: card.appCreated ? String(card.appCreated).slice(0, 10) : null,
    rent, startDate, applicant, location,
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
  const [trendDays, setTrendDays] = uSApp(30);

  const load = uCApp(async (refresh) => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const res = await fetch(`/api/applications${refresh ? '?refresh=1' : ''}`, {
        headers: { Accept: 'application/json' },
        credentials: 'include',
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      const cards = (body.cards || []).map(normalizeCard);
      setState({ loading: false, error: null, cards });
    } catch (err) {
      setState({ loading: false, error: err.message || String(err), cards: null });
    }
  }, []);

  uEApp(() => { load(false); }, [load]);

  const cards = state.cards || [];

  // ── Widget 1: application count (last 30 days) ────────────────────────
  const counts = uMApp(() => {
    const now = Date.now();
    let last30 = 0, prior30 = 0, approved30 = 0;
    for (const c of cards) {
      if (!c.created) continue;
      const age = now - c.created.getTime();
      if (age <= 30 * DAY_MS) {
        last30++;
        if (c.isApproved) approved30++;
      } else if (age <= 60 * DAY_MS) {
        prior30++;
      }
    }
    return { last30, prior30, approved30, delta: last30 - prior30 };
  }, [cards]);

  // ── Widget 2: status / funnel breakdown ───────────────────────────────
  const funnel = uMApp(() => {
    const applied = cards.length;
    const screening = cards.filter((c) => c.isScreening).length;
    const approved = cards.filter((c) => c.isApproved).length;
    const converted = cards.filter((c) => c.isConverted).length;
    const screeningActive = cards.filter((c) => c.isScreening && !c.archived).length;
    return { applied, screening, approved, converted, screeningActive };
  }, [cards]);

  // ── Widget 3: approval % ──────────────────────────────────────────────
  const approval = uMApp(() => {
    const approved = cards.filter((c) => c.isApproved && !c.isCancelled).length;
    const decided = cards.filter((c) => c.isDecided).length;
    const pct = decided > 0 ? (approved / decided) * 100 : 0;
    return { approved, decided, pct };
  }, [cards]);

  // ── Widget 4: daily trend series ──────────────────────────────────────
  const trend = uMApp(() => {
    const days = trendDays;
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
  }, [cards, trendDays]);

  const deltaLabel = counts.delta > 0 ? `+${counts.delta}` : counts.delta < 0 ? `${counts.delta}` : 'Flat';
  const deltaTone = counts.delta > 0 ? 'good' : counts.delta < 0 ? 'bad' : 'flat';
  const approvalColor = approval.pct >= APPROVAL_TARGET ? C.good : C.red;

  const body = () => {
    if (state.loading && !state.cards) {
      return <div className="appn-msg">Loading applications from Aptly…</div>;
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
      return <div className="appn-msg">No applications found on this board yet.</div>;
    }
    return (
      <React.Fragment>
        {/* Top: count + approval % */}
        <div className="appn-stat-row">
          <div className="appn-stat">
            <div className="appn-stat-label">Applications · last 30 days</div>
            <div className="appn-stat-value">
              {counts.last30}
              <span className={`delta ${deltaTone}`} style={{ marginLeft: 10, verticalAlign: 'middle' }}>{deltaLabel}</span>
            </div>
            <div className="appn-stat-sub">{counts.approved30} approved in window · vs {counts.prior30} prior 30 days</div>
          </div>
          <div className="appn-stat">
            <div className="appn-stat-label">Approval rate</div>
            <div className="appn-stat-value" style={{ color: approvalColor }}>
              {approval.pct.toFixed(1)}<span style={{ fontSize: 18 }}>%</span>
            </div>
            <div className="appn-stat-sub">{approval.approved} of {approval.decided} decided · target {APPROVAL_TARGET}%</div>
          </div>
        </div>

        {/* Funnel */}
        <div className="appn-block">
          <div className="appn-block-title">Status breakdown</div>
          <StageBar label="Applied" count={funnel.applied} total={funnel.applied} color={C.blue} />
          <StageBar label="In screening" count={funnel.screening} total={funnel.applied} color={C.warn} accentLabel={`${funnel.screeningActive} active`} />
          <StageBar label="Approved" count={funnel.approved} total={funnel.applied} color={C.good} />
          <StageBar label="Converted" count={funnel.converted} total={funnel.applied} color={C.green} accentLabel="approved + lease started" />
        </div>

        {/* Trend */}
        <div className="appn-block">
          <div className="appn-block-head">
            <div className="appn-block-title" style={{ margin: 0 }}>New applications per day</div>
            <div className="appn-toggle">
              {[30, 90].map((d) => (
                <button
                  key={d}
                  className={`appn-toggle-btn ${trendDays === d ? 'active' : ''}`}
                  onClick={() => setTrendDays(d)}
                >{d}d</button>
              ))}
            </div>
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
              Not enough application activity in the last {trendDays} days to chart.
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
        <button className="icon-btn" title="Refresh applications" onClick={() => load(true)}>
          {Icon.refresh()}
        </button>
      }
    >
      {body()}
      <div className="appn-source">Source: Aptly applications board (cached hourly).</div>
    </SectionCard>
  );
}

Object.assign(window, { ApplicationsSection });
