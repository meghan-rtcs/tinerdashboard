/* Tiner Dashboard — Year-End Bonus
 *
 * Turns the year-end bonus from a judgement call into a repeatable
 * calculation. Renders as a sub-tab under Team Performance, behind the same
 * password gate (compensation data), and stores everything server-side in
 * Postgres so a finalized year stays frozen.
 *
 * This file also defines TeamSection, the shell that owns the two sub-tabs.
 *
 * WHAT THIS IS NOT:
 *   This is separate from the quarterly EPM merit pay on the sibling
 *   Quarterly Merit Pay sub-tab. That is 4% (or 5%) of fee revenue, computed
 *   from the general ledger, and it is earned on portfolio revenue. This one
 *   is the annual discretionary bonus for ALL staff, scored on subjective
 *   criteria by a manager. Nothing here reads AppFolio, and nothing here
 *   changes merit pay. The two should never be credited for the same
 *   performance.
 *
 * THE MODEL (three inputs, one output):
 *   1. Subjective score  6 categories, each scored 0 / 1 / 2 (or N/A).
 *      Normalized to 0.00 to 1.00 so N/A categories do not penalize
 *      anyone whose role does not include them.
 *   2. Tenure multiplier derived from hire date against Dec 31 of the
 *      bonus year. Tiers and multipliers are editable in the tool.
 *   3. Payout model  either a fixed pool split by weighted score, or a
 *      per-person target amount scaled by score and tenure.
 *
 * Criteria wording comes verbatim from Susan Runkle (2026-07-31 email).
 */

/* eslint-disable */

const {
  useState: useStateB,
  useEffect: useEffectB,
  useMemo: useMemoB,
  useCallback: useCallbackB,
} = React;

// Same session token as the Quarterly Merit Pay sub-tab. Duplicated as a literal
// rather than read from TEAM_CFG so this file does not depend on script
// load order.
const BONUS_TOKEN_KEY = 'tiner_team_token';

/* ── Scoring criteria (verbatim from Susan, 2026-07-31) ───────────────── */

const BONUS_CATEGORIES = [
  {
    id: 'teamwork',
    label: 'Teamwork & Collaboration',
    anchors: [
      'Assists teammates during high-volume periods',
      'Shares knowledge and best practices',
      'Responds positively when asked to help',
      'Promotes a positive team culture',
      'Early response to calls for assistance from Director or team leads',
    ],
  },
  {
    id: 'ownership',
    label: 'Ownership & Initiative',
    anchors: [
      'Identifies problems before they become issues',
      'Offers solutions',
      'Looks for efficiencies',
      'Looks beyond completing assigned work',
    ],
  },
  {
    id: 'professionalism',
    label: 'Professionalism & Reliability',
    anchors: [
      'Meets deadlines',
      'Consistent follow-through',
      'Maintains organization',
      'Dependable',
    ],
  },
  {
    id: 'engagement',
    label: 'Company Engagement',
    anchors: [
      'Participates during company meetings',
      'Supports company initiatives',
      'Completes required training or seeks out additional training opportunities',
    ],
  },
  {
    id: 'improvement',
    label: 'Continuous Improvement',
    anchors: [
      'Learns new systems',
      'Accepts coaching',
      'Implements feedback',
      'Helps improve SOPs',
      'Cross-trains',
    ],
  },
  {
    id: 'leadership',
    label: 'Leadership & Influence',
    // Not every role carries leadership scope. Marking this N/A for an
    // individual contributor is expected, not an omission.
    roleOptional: true,
    anchors: [
      'Sets a positive example',
      'Mentors employees',
      'Helps solve conflict',
      'Demonstrates accountability',
      'Fosters positive attitudes or team culture',
    ],
  },
];

const SCORE_LABEL = { 0: "Didn't meet", 1: 'Met', 2: 'Exceeded' };
const SCORE_COLOR = { 0: '#c0392b', 1: '#c9a400', 2: '#1e7d47' };

/* ── Tenure tier presets ─────────────────────────────────────────────── */

// Susan's tiers mirror the existing vacation PTO bands, so they are already
// company policy and the easier internal sell. 90 days is an eligibility
// floor, not a tier boundary.
const TIER_PRESET_PTO = [
  { minYears: 0,  label: '90 days to 5 yrs', mult: 1.00 },
  { minYears: 5,  label: '5 to 10 yrs',      mult: 1.10 },
  { minYears: 10, label: '10 to 20 yrs',     mult: 1.20 },
  { minYears: 20, label: '20+ yrs',          mult: 1.30 },
];

// Deb's proposal from the 2026-07-23 call. Steeper early curve, which
// rewards the 3-to-7 year band the PTO tiers flatten.
const TIER_PRESET_DEB = [
  { minYears: 0, label: 'Under 3 yrs', mult: 1.00 },
  { minYears: 3, label: '3 to 5 yrs',  mult: 1.10 },
  { minYears: 5, label: '5 to 7 yrs',  mult: 1.20 },
  { minYears: 7, label: '7+ yrs',      mult: 1.30 },
];

const DEFAULT_BONUS_CONFIG = {
  // 'pool'   fixed budget split by weighted score (cost is locked)
  // 'target' per-person target scaled by score and tenure (cost floats)
  model: 'pool',
  poolAmount: 50000,
  // Used by the 'target' model when an employee has no per-person target.
  defaultTarget: 2000,
  tiers: TIER_PRESET_PTO,
  tierPreset: 'pto',
  // Minimum service before anyone is eligible at all.
  eligibilityMinDays: 90,
  // 2 or more zero-scored categories drops eligibility for the
  // discretionary bonus. Set to 0 to disable the rule.
  zeroStrikeLimit: 2,
  // Whether spot bonuses already paid during the year reduce the year-end
  // figure. Decide this BEFORE scoring starts, not in December.
  spotBonusTreatment: 'separate',   // 'separate' | 'offset'
  // Pool model only: nobody who scored at least "met" across the board
  // drops below this. Set 0 to disable.
  floorAmount: 0,
  finalizedAt: null,
};

/* ── Math ────────────────────────────────────────────────────────────── */

function serviceYearsAt(hireDate, asOfIso) {
  if (!hireDate) return null;
  const h = new Date(hireDate + 'T00:00:00Z');
  const a = new Date(asOfIso + 'T00:00:00Z');
  if (isNaN(h) || isNaN(a)) return null;
  return (a - h) / (365.25 * 24 * 3600 * 1000);
}

function serviceDaysAt(hireDate, asOfIso) {
  const y = serviceYearsAt(hireDate, asOfIso);
  return y == null ? null : y * 365.25;
}

// Highest tier whose minYears threshold the employee has cleared.
function tierFor(tiers, years) {
  if (years == null) return null;
  const sorted = [...(tiers || [])].sort((a, b) => a.minYears - b.minYears);
  let hit = null;
  for (const t of sorted) if (years >= t.minYears) hit = t;
  return hit;
}

// Normalized subjective score, 0.00 to 1.00, over the categories actually
// scored. N/A categories are excluded from both numerator and denominator.
function normalizedScore(scoreMap) {
  let sum = 0, applicable = 0, zeros = 0;
  for (const cat of BONUS_CATEGORIES) {
    const v = scoreMap ? scoreMap[cat.id] : null;
    if (v === 0 || v === 1 || v === 2) {
      sum += v;
      applicable += 1;
      if (v === 0) zeros += 1;
    }
  }
  return {
    perf: applicable > 0 ? sum / (2 * applicable) : null,
    rawSum: sum,
    applicable,
    zeros,
  };
}

// Target model: perf 0.00 pays nothing, 0.50 (straight "met") pays the
// target exactly, 1.00 (straight "exceeded") pays 1.25x. Piecewise so
// "exceeded" is a real but bounded lift, not a doubling.
function targetFactor(perf) {
  if (perf == null) return null;
  if (perf <= 0.5) return perf / 0.5;
  return 1 + ((perf - 0.5) / 0.5) * 0.25;
}

/* Compute every employee's bonus for one year.
 * Returns { rows, totals, warnings } where rows carry all intermediate
 * values so the UI can show the full arithmetic. */
function computeBonusYear(config, employees, scoresByEmployee, year) {
  const cfg = { ...DEFAULT_BONUS_CONFIG, ...(config || {}) };
  const asOf = `${year}-12-31`;

  const rows = (employees || []).filter(e => e.active !== false).map(emp => {
    const entry = (scoresByEmployee && scoresByEmployee[emp.id]) || {};
    const scoreMap = entry.scores || {};
    const comments = entry.comments || {};
    const { perf, rawSum, applicable, zeros } = normalizedScore(scoreMap);

    const years = serviceYearsAt(emp.hire_date, asOf);
    const days = serviceDaysAt(emp.hire_date, asOf);
    const tier = tierFor(cfg.tiers, years);
    const tenureMult = tier ? tier.mult : 1;

    const reasons = [];
    if (emp.hire_date && days != null && days < cfg.eligibilityMinDays) {
      reasons.push(`Under ${cfg.eligibilityMinDays} days of service at ${asOf}`);
    }
    if (!emp.hire_date) reasons.push('No hire date on file');
    if (applicable === 0) reasons.push('Not scored yet');
    if (cfg.zeroStrikeLimit > 0 && zeros >= cfg.zeroStrikeLimit) {
      reasons.push(`${zeros} categories scored "didn't meet"`);
    }
    // Any zero must carry a written reason. This is the guardrail that
    // keeps the rubric from turning into a rubber stamp.
    const missingComments = BONUS_CATEGORIES
      .filter(c => scoreMap[c.id] === 0 && !String(comments[c.id] || '').trim())
      .map(c => c.label);

    // A manual override always wins, in either direction, but it is
    // recorded as an override rather than silently folded in.
    const ruleEligible = reasons.length === 0;
    const eligible = entry.eligibilityOverride == null ? ruleEligible : !!entry.eligibilityOverride;
    const overridden = entry.eligibilityOverride != null && entry.eligibilityOverride !== ruleEligible;

    return {
      emp,
      perf, rawSum, applicable, zeros,
      scoreMap, comments, missingComments,
      years, tier, tenureMult,
      ruleEligible, eligible, overridden, reasons,
      // weight drives the pool split; 0 for anyone not eligible
      weight: eligible && perf != null ? perf * tenureMult : 0,
      spotPaid: Number(emp.spot_bonus_paid || 0),
      note: entry.note || '',
      gross: 0, offset: 0, net: 0,
    };
  });

  const totalWeight = rows.reduce((a, r) => a + r.weight, 0);
  const warnings = [];

  if (cfg.model === 'pool') {
    const pool = Number(cfg.poolAmount) || 0;
    for (const r of rows) {
      r.share = totalWeight > 0 ? r.weight / totalWeight : 0;
      r.gross = pool * r.share;
      // Floor applies only to people who at least met expectations
      // across the board.
      if (cfg.floorAmount > 0 && r.eligible && r.perf != null && r.perf >= 0.5) {
        r.floored = r.gross < cfg.floorAmount;
        if (r.floored) r.gross = cfg.floorAmount;
      }
    }
  } else {
    for (const r of rows) {
      const target = Number(r.emp.target_amount || cfg.defaultTarget) || 0;
      r.target = target;
      r.factor = targetFactor(r.perf);
      r.gross = r.eligible && r.factor != null ? target * r.factor * r.tenureMult : 0;
    }
  }

  for (const r of rows) {
    r.offset = cfg.spotBonusTreatment === 'offset' ? Math.min(r.spotPaid, r.gross) : 0;
    r.net = Math.max(0, r.gross - r.offset);
  }

  const totals = {
    gross: rows.reduce((a, r) => a + r.gross, 0),
    net: rows.reduce((a, r) => a + r.net, 0),
    spotPaid: rows.reduce((a, r) => a + r.spotPaid, 0),
    eligible: rows.filter(r => r.eligible).length,
    scored: rows.filter(r => r.applicable > 0).length,
    headcount: rows.length,
    pool: Number(cfg.poolAmount) || 0,
  };

  if (cfg.model === 'pool' && totals.gross > totals.pool + 0.5) {
    warnings.push(`Allocated $${Math.round(totals.gross).toLocaleString()} against a $${Math.round(totals.pool).toLocaleString()} pool. The minimum payout is pushing the total over budget.`);
  }
  const unscored = rows.filter(r => r.applicable === 0);
  if (unscored.length) {
    warnings.push(`${unscored.length} ${unscored.length === 1 ? 'person has' : 'people have'} no scores yet, so ${unscored.length === 1 ? 'they are' : 'they are'} excluded from the split.`);
  }
  const needComments = rows.filter(r => r.missingComments.length);
  if (needComments.length) {
    warnings.push(`${needComments.length} ${needComments.length === 1 ? 'person has' : 'people have'} a "didn't meet" score with no written reason.`);
  }

  return { cfg, rows, totals, warnings, totalWeight };
}

/* ── API ─────────────────────────────────────────────────────────────── */

async function bonusFetch(path, opts = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(path, {
      ...opts,
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'X-Team-Token': sessionStorage.getItem(BONUS_TOKEN_KEY) || '',
        ...(opts.headers || {}),
      },
      credentials: 'include',
      signal: controller.signal,
    });
    if (res.status === 401) {
      sessionStorage.removeItem(BONUS_TOKEN_KEY);
      const err = new Error('unauthorized');
      err.unauthorized = true;
      throw err;
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `${path} → ${res.status}`);
    }
    return await res.json();
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('The server took too long to respond. Please try again.');
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

/* ── Small UI pieces ─────────────────────────────────────────────────── */

const bMoney = (v) => v == null ? '—' : `$${Number(v).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
const bMoney2 = (v) => v == null ? '—' : `$${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const bPct = (v) => v == null ? '—' : `${Math.round(v * 100)}%`;

const bCard = {
  background: 'var(--surface)', border: '1px solid var(--border)',
  borderRadius: 14, padding: '18px 22px', marginBottom: 18,
};
const bLabel = {
  fontSize: 11, fontWeight: 600, color: 'var(--text-muted)',
  textTransform: 'uppercase', letterSpacing: '0.08em',
};
const bInput = {
  border: '1px solid var(--border)', borderRadius: 8, padding: '7px 10px',
  fontSize: 13, background: 'var(--surface)', color: 'var(--text)', width: '100%',
  boxSizing: 'border-box',
};
const bTh = {
  textAlign: 'left', padding: '10px 12px', fontSize: 11,
  textTransform: 'uppercase', letterSpacing: '0.07em',
  color: 'var(--text-muted)', borderBottom: '1px solid var(--border)',
  whiteSpace: 'nowrap',
};
const bTd = { padding: '10px 12px', borderBottom: '1px solid var(--border)', verticalAlign: 'top' };

function ScorePicker({ value, onChange, optional, disabled }) {
  const opts = [
    { v: 0, t: '0' }, { v: 1, t: '1' }, { v: 2, t: '2' },
    ...(optional ? [{ v: null, t: 'N/A' }] : []),
  ];
  return (
    <div style={{ display: 'flex', gap: 3 }}>
      {opts.map(o => {
        const on = value === o.v || (o.v === null && (value == null));
        return (
          <button
            key={String(o.v)}
            disabled={disabled}
            onClick={() => onChange(o.v)}
            title={o.v == null ? 'Not applicable to this role' : SCORE_LABEL[o.v]}
            style={{
              border: '1px solid ' + (on && o.v != null ? SCORE_COLOR[o.v] : 'var(--border)'),
              background: on ? (o.v == null ? 'var(--neutral-soft)' : SCORE_COLOR[o.v]) : 'var(--surface)',
              color: on ? (o.v == null ? 'var(--text-muted)' : '#fff') : 'var(--text-muted)',
              borderRadius: 6, padding: '3px 8px', fontSize: 12, fontWeight: 700,
              cursor: disabled ? 'default' : 'pointer', minWidth: 26,
              opacity: disabled ? 0.6 : 1,
            }}
          >
            {o.t}
          </button>
        );
      })}
    </div>
  );
}

function RubricModal({ onClose }) {
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 90, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 14, maxWidth: 720, width: '100%', maxHeight: '82vh', overflow: 'auto', padding: '22px 24px', boxShadow: 'var(--shadow-lg)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 4 }}>
          <div style={{ fontWeight: 700, fontSize: 16 }}>Scoring rubric</div>
          <button className="toolbar-btn" onClick={onClose}>Close</button>
        </div>
        <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 16 }}>
          Score each category as a whole. The behaviors underneath are the evidence you are
          looking for, not separate scores. 0 means didn't meet, 1 means met, 2 means exceeded.
          Any 0 needs a written reason.
        </div>
        {BONUS_CATEGORIES.map((c, i) => (
          <div key={c.id} style={{ marginBottom: 16 }}>
            <div style={{ fontWeight: 700, fontSize: 14 }}>
              {i + 1}. {c.label}
              {c.roleOptional && (
                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', marginLeft: 8 }}>
                  can be marked N/A
                </span>
              )}
            </div>
            <ul style={{ margin: '6px 0 0 18px', padding: 0, fontSize: 13, color: 'var(--text-muted)' }}>
              {c.anchors.map(a => <li key={a} style={{ marginBottom: 2 }}>{a}</li>)}
            </ul>
          </div>
        ))}
        <div style={{ fontSize: 12, color: 'var(--text-faint)', borderTop: '1px solid var(--border)', paddingTop: 12 }}>
          Criteria as provided by Susan Runkle, 2026-07-31.
        </div>
      </div>
    </div>
  );
}

function EmployeeScoreModal({ row, disabled, onSave, onClose }) {
  const [scores, setScores] = useStateB(() => ({ ...(row.scoreMap || {}) }));
  const [comments, setComments] = useStateB(() => ({ ...(row.comments || {}) }));
  const [note, setNote] = useStateB(row.note || '');
  const [override, setOverride] = useStateB(
    row.emp && row.overrideRaw !== undefined ? row.overrideRaw : (row.overridden ? row.eligible : null)
  );
  const [busy, setBusy] = useStateB(false);

  const live = normalizedScore(scores);

  const save = async () => {
    setBusy(true);
    try {
      await onSave({ scores, comments, note, eligibilityOverride: override });
      onClose();
    } catch (e) {
      alert('Could not save: ' + (e.message || e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 91, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 14, maxWidth: 760, width: '100%', maxHeight: '86vh', overflow: 'auto', padding: '22px 24px', boxShadow: 'var(--shadow-lg)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 17 }}>{row.emp.name}</div>
            <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              {row.emp.role || 'No role on file'}
              {row.years != null ? ` · ${row.years.toFixed(1)} yrs of service` : ''}
              {row.tier ? ` · ${row.tier.label} (${row.tenureMult.toFixed(2)}x)` : ''}
            </div>
          </div>
          <button className="toolbar-btn" onClick={onClose}>Close</button>
        </div>

        <div style={{ display: 'flex', gap: 18, alignItems: 'baseline', margin: '16px 0 4px', padding: '10px 14px', background: 'var(--surface-alt)', borderRadius: 10 }}>
          <div>
            <div style={bLabel}>Score</div>
            <div style={{ fontSize: 22, fontWeight: 800 }}>{bPct(live.perf)}</div>
          </div>
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
            {live.applicable > 0
              ? `${live.rawSum} of ${live.applicable * 2} points across ${live.applicable} scored ${live.applicable === 1 ? 'category' : 'categories'}`
              : 'Not scored yet'}
            {live.zeros > 0 ? ` · ${live.zeros} at "didn't meet"` : ''}
          </div>
        </div>

        {BONUS_CATEGORIES.map((c, i) => (
          <div key={c.id} style={{ padding: '14px 0', borderBottom: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 14, alignItems: 'flex-start' }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{i + 1}. {c.label}</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>
                  {c.anchors.join(' · ')}
                </div>
              </div>
              <ScorePicker
                value={scores[c.id] === undefined ? null : scores[c.id]}
                optional={c.roleOptional}
                disabled={disabled}
                onChange={(v) => setScores(s => ({ ...s, [c.id]: v }))}
              />
            </div>
            {scores[c.id] === 0 && (
              <div style={{ marginTop: 8 }}>
                <input
                  type="text"
                  placeholder="Required: what specifically fell short?"
                  value={comments[c.id] || ''}
                  disabled={disabled}
                  onChange={(e) => setComments(m => ({ ...m, [c.id]: e.target.value }))}
                  style={{
                    ...bInput,
                    borderColor: String(comments[c.id] || '').trim() ? 'var(--border)' : 'var(--bad)',
                  }}
                />
              </div>
            )}
          </div>
        ))}

        <div style={{ marginTop: 16 }}>
          <div style={{ ...bLabel, marginBottom: 6 }}>Manager note (optional)</div>
          <textarea
            value={note} disabled={disabled}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            style={{ ...bInput, fontFamily: 'inherit', resize: 'vertical' }}
          />
        </div>

        <div style={{ marginTop: 16, padding: '12px 14px', background: 'var(--surface-alt)', borderRadius: 10 }}>
          <div style={{ ...bLabel, marginBottom: 6 }}>Eligibility</div>
          <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 8 }}>
            {row.reasons.length
              ? `The rules currently exclude this person: ${row.reasons.join('; ')}.`
              : 'The rules currently include this person.'}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            {[
              { v: null, t: 'Follow the rules' },
              { v: true, t: 'Force include' },
              { v: false, t: 'Force exclude' },
            ].map(o => (
              <button
                key={String(o.v)} disabled={disabled}
                onClick={() => setOverride(o.v)}
                style={{
                  border: '1px solid var(--border)', borderRadius: 20, padding: '4px 12px',
                  fontSize: 12.5, fontWeight: 600, cursor: disabled ? 'default' : 'pointer',
                  background: override === o.v ? 'var(--tiner-red)' : 'var(--surface)',
                  color: override === o.v ? '#fff' : 'var(--text)',
                }}
              >
                {o.t}
              </button>
            ))}
          </div>
        </div>

        {!disabled && (
          <button className="toolbar-btn primary" onClick={save} disabled={busy}
            style={{ marginTop: 18, width: '100%', justifyContent: 'center', padding: '10px 12px' }}>
            {busy ? 'Saving…' : 'Save scores'}
          </button>
        )}
      </div>
    </div>
  );
}

function EmployeeEditModal({ employee, onSave, onDelete, onClose }) {
  const blank = { name: '', role: '', hire_date: '', target_amount: '', spot_bonus_paid: '', active: true };
  const [f, setF] = useStateB(() => ({ ...blank, ...(employee || {}) }));
  const [busy, setBusy] = useStateB(false);
  const set = (k, v) => setF(s => ({ ...s, [k]: v }));

  const save = async () => {
    if (!String(f.name || '').trim()) { alert('Name is required.'); return; }
    setBusy(true);
    try {
      await onSave({
        id: employee ? employee.id : undefined,
        name: String(f.name).trim(),
        role: String(f.role || '').trim(),
        hire_date: f.hire_date || null,
        target_amount: f.target_amount === '' || f.target_amount == null ? null : Number(f.target_amount),
        spot_bonus_paid: f.spot_bonus_paid === '' || f.spot_bonus_paid == null ? 0 : Number(f.spot_bonus_paid),
        active: f.active !== false,
      });
      onClose();
    } catch (e) {
      alert('Could not save: ' + (e.message || e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 92, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 14, maxWidth: 440, width: '100%', padding: '22px 24px', boxShadow: 'var(--shadow-lg)' }}>
        <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 14 }}>
          {employee ? 'Edit employee' : 'Add employee'}
        </div>
        {[
          { k: 'name', l: 'Name', t: 'text' },
          { k: 'role', l: 'Role / title', t: 'text' },
          { k: 'hire_date', l: 'Hire date', t: 'date' },
        ].map(x => (
          <div key={x.k} style={{ marginBottom: 12 }}>
            <div style={{ ...bLabel, marginBottom: 5 }}>{x.l}</div>
            <input type={x.t} value={f[x.k] || ''} onChange={(e) => set(x.k, e.target.value)} style={bInput}/>
          </div>
        ))}
        <div style={{ marginBottom: 12 }}>
          <div style={{ ...bLabel, marginBottom: 5 }}>Target amount (target model only)</div>
          <input type="number" min="0" step="50" value={f.target_amount == null ? '' : f.target_amount}
            placeholder="Leave blank to use the default"
            onChange={(e) => set('target_amount', e.target.value)} style={bInput}/>
        </div>
        <div style={{ marginBottom: 14 }}>
          <div style={{ ...bLabel, marginBottom: 5 }}>Spot bonuses already paid this year</div>
          <input type="number" min="0" step="50" value={f.spot_bonus_paid == null ? '' : f.spot_bonus_paid}
            onChange={(e) => set('spot_bonus_paid', e.target.value)} style={bInput}/>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginBottom: 16, cursor: 'pointer' }}>
          <input type="checkbox" checked={f.active !== false} onChange={(e) => set('active', e.target.checked)}/>
          Active (uncheck to leave out of this year's calculation)
        </label>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="toolbar-btn primary" onClick={save} disabled={busy} style={{ flex: 1, justifyContent: 'center' }}>
            {busy ? 'Saving…' : 'Save'}
          </button>
          <button className="toolbar-btn" onClick={onClose}>Cancel</button>
          {employee && (
            <button className="toolbar-btn" onClick={() => {
              if (confirm(`Remove ${employee.name} and their scores?`)) onDelete(employee.id).then(onClose);
            }} style={{ color: 'var(--bad)' }}>Remove</button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── Settings panel ──────────────────────────────────────────────────── */

function BonusSettings({ cfg, disabled, onChange }) {
  const set = (k, v) => onChange({ ...cfg, [k]: v });
  const setTiers = (tiers, preset) => onChange({ ...cfg, tiers, tierPreset: preset });

  return (
    <div style={bCard}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 14 }}>
        <div style={{ fontWeight: 700, fontSize: 15 }}>How the bonus is calculated</div>
        {disabled && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Year is finalized, settings locked</div>}
      </div>

      {/* Model */}
      <div style={{ marginBottom: 16 }}>
        <div style={{ ...bLabel, marginBottom: 7 }}>Payout model</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {[
            { v: 'pool', t: 'Fixed pool', d: 'Budget is locked. Everyone splits it by weighted score, so inflated ratings cannot raise the total cost.' },
            { v: 'target', t: 'Per-person target', d: 'Each person has a "met expectations" amount scaled by score and tenure. Easier to explain, but total cost floats with how generously people score.' },
          ].map(o => (
            <button key={o.v} disabled={disabled} onClick={() => set('model', o.v)}
              style={{
                textAlign: 'left', flex: '1 1 260px', cursor: disabled ? 'default' : 'pointer',
                border: '1px solid ' + (cfg.model === o.v ? 'var(--tiner-red)' : 'var(--border)'),
                background: cfg.model === o.v ? 'var(--tiner-red-50)' : 'var(--surface)',
                borderRadius: 10, padding: '10px 13px',
              }}>
              <div style={{ fontWeight: 700, fontSize: 13.5, color: cfg.model === o.v ? 'var(--tiner-red)' : 'var(--text)' }}>{o.t}</div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>{o.d}</div>
            </button>
          ))}
        </div>
      </div>

      {/* Numbers */}
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginBottom: 18 }}>
        {(cfg.model === 'pool'
          ? [{ k: 'poolAmount', l: 'Total pool', step: 500 }, { k: 'floorAmount', l: 'Minimum payout (0 = none)', step: 100 }]
          : [{ k: 'defaultTarget', l: 'Default target per person', step: 100 }]
        ).map(x => (
          <div key={x.k} style={{ flex: '1 1 190px' }}>
            <div style={{ ...bLabel, marginBottom: 5 }}>{x.l}</div>
            <input type="number" min="0" step={x.step} disabled={disabled}
              value={cfg[x.k] == null ? '' : cfg[x.k]}
              onChange={(e) => set(x.k, Number(e.target.value) || 0)} style={bInput}/>
          </div>
        ))}
        <div style={{ flex: '1 1 190px' }}>
          <div style={{ ...bLabel, marginBottom: 5 }}>Eligibility, minimum days of service</div>
          <input type="number" min="0" step="30" disabled={disabled}
            value={cfg.eligibilityMinDays} onChange={(e) => set('eligibilityMinDays', Number(e.target.value) || 0)} style={bInput}/>
        </div>
        <div style={{ flex: '1 1 190px' }}>
          <div style={{ ...bLabel, marginBottom: 5 }}>"Didn't meet" strikes before exclusion</div>
          <input type="number" min="0" max="6" step="1" disabled={disabled}
            value={cfg.zeroStrikeLimit} onChange={(e) => set('zeroStrikeLimit', Number(e.target.value) || 0)} style={bInput}/>
        </div>
      </div>

      {/* Spot bonus treatment */}
      <div style={{ marginBottom: 18 }}>
        <div style={{ ...bLabel, marginBottom: 7 }}>Spot bonuses already paid during the year</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {[
            { v: 'separate', t: 'Separate, do not reduce year-end' },
            { v: 'offset', t: 'Offset against the year-end amount' },
          ].map(o => (
            <button key={o.v} disabled={disabled} onClick={() => set('spotBonusTreatment', o.v)}
              style={{
                border: '1px solid var(--border)', borderRadius: 20, padding: '5px 14px',
                fontSize: 12.5, fontWeight: 600, cursor: disabled ? 'default' : 'pointer',
                background: cfg.spotBonusTreatment === o.v ? 'var(--tiner-red)' : 'var(--surface)',
                color: cfg.spotBonusTreatment === o.v ? '#fff' : 'var(--text)',
              }}>
              {o.t}
            </button>
          ))}
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6 }}>
          Decide this before scoring starts. Coverage bonuses like Alexis's leave were already paid in-year.
        </div>
      </div>

      {/* Tenure tiers */}
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8, flexWrap: 'wrap' }}>
          <div style={bLabel}>Tenure tiers</div>
          {[
            { k: 'pto', t: 'PTO bands (Susan)', tiers: TIER_PRESET_PTO },
            { k: 'deb', t: '3/5/7 split (Deb)', tiers: TIER_PRESET_DEB },
          ].map(p => (
            <button key={p.k} disabled={disabled} onClick={() => setTiers(p.tiers, p.k)}
              style={{
                border: '1px solid var(--border)', borderRadius: 20, padding: '3px 11px',
                fontSize: 12, fontWeight: 600, cursor: disabled ? 'default' : 'pointer',
                background: cfg.tierPreset === p.k ? 'var(--tiner-charcoal)' : 'var(--surface)',
                color: cfg.tierPreset === p.k ? '#fff' : 'var(--text)',
              }}>
              {p.t}
            </button>
          ))}
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 10 }}>
          Susan's bands mirror the existing vacation PTO policy. Deb's proposal rewards the 3 to 7 year
          range that the PTO bands flatten. Pick one on Thursday, or edit the multipliers directly.
        </div>
        <table style={{ borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr>
              <th style={bTh}>Tier</th>
              <th style={bTh}>From (years)</th>
              <th style={bTh}>Multiplier</th>
            </tr>
          </thead>
          <tbody>
            {(cfg.tiers || []).map((t, i) => (
              <tr key={i}>
                <td style={bTd}>
                  <input type="text" value={t.label} disabled={disabled} style={{ ...bInput, width: 170 }}
                    onChange={(e) => {
                      const tiers = cfg.tiers.map((x, j) => j === i ? { ...x, label: e.target.value } : x);
                      setTiers(tiers, 'custom');
                    }}/>
                </td>
                <td style={bTd}>
                  <input type="number" min="0" step="1" value={t.minYears} disabled={disabled} style={{ ...bInput, width: 90 }}
                    onChange={(e) => {
                      const tiers = cfg.tiers.map((x, j) => j === i ? { ...x, minYears: Number(e.target.value) || 0 } : x);
                      setTiers(tiers, 'custom');
                    }}/>
                </td>
                <td style={bTd}>
                  <input type="number" min="0" step="0.05" value={t.mult} disabled={disabled} style={{ ...bInput, width: 90 }}
                    onChange={(e) => {
                      const tiers = cfg.tiers.map((x, j) => j === i ? { ...x, mult: Number(e.target.value) || 0 } : x);
                      setTiers(tiers, 'custom');
                    }}/>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ── Main tab ────────────────────────────────────────────────────────── */

function YearEndBonus({ staff } = {}) {
  // A staff session is already unlocked. Everyone else still uses the team token.
  const [unlocked, setUnlocked] = useStateB(() => !!staff || !!sessionStorage.getItem(BONUS_TOKEN_KEY));
  useEffectB(() => { if (staff) setUnlocked(true); }, [staff]);
  const [year, setYear] = useStateB(() => new Date().getFullYear());
  const [loading, setLoading] = useStateB(false);
  const [error, setError] = useStateB(null);
  const [employees, setEmployees] = useStateB([]);
  const [scores, setScores] = useStateB({});
  const [config, setConfig] = useStateB(DEFAULT_BONUS_CONFIG);
  const [showRubric, setShowRubric] = useStateB(false);
  const [scoreRow, setScoreRow] = useStateB(null);
  const [editEmp, setEditEmp] = useStateB(undefined);   // undefined = closed, null = new
  const [saveState, setSaveState] = useStateB('idle');

  const load = useCallbackB(async () => {
    if (!unlocked) return;
    setLoading(true); setError(null);
    try {
      const r = await bonusFetch(`/api/team/bonus?year=${year}`);
      setEmployees(r.employees || []);
      setScores(r.scores || {});
      setConfig({ ...DEFAULT_BONUS_CONFIG, ...(r.config || {}) });
    } catch (e) {
      if (e.unauthorized) { if (!staff) setUnlocked(false); return; }
      setError(e.message || String(e));
    } finally {
      setLoading(false);
    }
  }, [unlocked, year, staff]);

  useEffectB(() => { load(); }, [load]);

  const finalized = !!config.finalizedAt;

  // Debounced config save so dragging a number field does not hammer the API.
  const saveConfig = useCallbackB(async (next) => {
    setConfig(next);
    setSaveState('saving');
    try {
      await bonusFetch('/api/team/bonus/config', {
        method: 'PUT', body: JSON.stringify({ year, config: next }),
      });
      setSaveState('saved');
      setTimeout(() => setSaveState('idle'), 1200);
    } catch (e) {
      setSaveState('idle');
      alert('Could not save settings: ' + (e.message || e));
      load();
    }
  }, [year, load]);

  const saveScore = async (employeeId, entry) => {
    await bonusFetch('/api/team/bonus/score', {
      method: 'PUT', body: JSON.stringify({ year, employeeId, entry }),
    });
    setScores(s => ({ ...s, [employeeId]: entry }));
  };

  const saveEmployee = async (emp) => {
    const r = await bonusFetch('/api/team/bonus/employee', {
      method: 'PUT', body: JSON.stringify(emp),
    });
    setEmployees(list => {
      const saved = r.employee;
      const i = list.findIndex(x => x.id === saved.id);
      if (i < 0) return [...list, saved].sort((a, b) => a.name.localeCompare(b.name));
      const copy = [...list]; copy[i] = saved; return copy;
    });
  };

  const deleteEmployee = async (id) => {
    await bonusFetch(`/api/team/bonus/employee/${id}`, { method: 'DELETE' });
    setEmployees(list => list.filter(x => x.id !== id));
    setScores(s => { const c = { ...s }; delete c[id]; return c; });
  };

  const toggleFinalize = async () => {
    const next = { ...config, finalizedAt: finalized ? null : new Date().toISOString() };
    if (!finalized && !confirm(`Finalize ${year}? Scores and settings become read-only. You can unlock it again if you need to.`)) return;
    await saveConfig(next);
  };

  const calc = useMemoB(
    () => computeBonusYear(config, employees, scores, year),
    [config, employees, scores, year]
  );

  // Attach the raw stored override so the modal can show the right state.
  const rowsWithRaw = calc.rows.map(r => ({
    ...r,
    overrideRaw: (scores[r.emp.id] || {}).eligibilityOverride ?? null,
  }));

  const exportCsv = () => {
    const head = [
      'Name', 'Role', 'Hire date', 'Years', 'Tenure tier', 'Multiplier',
      ...BONUS_CATEGORIES.map(c => c.label),
      'Score %', 'Eligible', 'Weight',
      config.model === 'pool' ? 'Share %' : 'Target',
      'Gross', 'Spot paid', 'Offset', 'Net bonus', 'Notes',
    ];
    const rows = calc.rows.map(r => [
      r.emp.name, r.emp.role || '', r.emp.hire_date || '',
      r.years == null ? '' : r.years.toFixed(1),
      r.tier ? r.tier.label : '', r.tenureMult.toFixed(2),
      ...BONUS_CATEGORIES.map(c => (r.scoreMap[c.id] == null ? 'N/A' : r.scoreMap[c.id])),
      r.perf == null ? '' : Math.round(r.perf * 100),
      r.eligible ? 'Yes' : 'No',
      r.weight.toFixed(4),
      config.model === 'pool' ? ((r.share || 0) * 100).toFixed(2) : (r.target || 0),
      r.gross.toFixed(2), r.spotPaid.toFixed(2), r.offset.toFixed(2), r.net.toFixed(2),
      [r.note, ...BONUS_CATEGORIES.filter(c => r.comments[c.id]).map(c => `${c.label}: ${r.comments[c.id]}`)]
        .filter(Boolean).join(' | '),
    ]);
    const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const csv = [head, ...rows].map(r => r.map(esc).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = `tiner-year-end-bonus-${year}.csv`;
    a.click(); URL.revokeObjectURL(url);
  };

  if (!staff && !unlocked) return <TeamGate onUnlock={() => setUnlocked(true)}/>;

  return (
    <React.Fragment>
      <div className="page-title-row">
        <div>
          <h1 className="page-title">Year-End Bonus — {year}</h1>
          <p className="page-sub">
            All staff · subjective scoring across 6 categories, weighted by tenure ·
            separate from the quarterly EPM merit pay
            {finalized ? ` · finalized ${String(config.finalizedAt).slice(0, 10)}` : ''}
          </p>
        </div>
        <div className="toolbar">
          <select value={year} onChange={(e) => setYear(Number(e.target.value))}
            style={{ border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', borderRadius: 8, padding: '7px 10px', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
            {[0, 1, 2].map(d => {
              const y = new Date().getFullYear() - d;
              return <option key={y} value={y}>{y}</option>;
            })}
          </select>
          <button className="toolbar-btn" onClick={() => setShowRubric(true)}>Rubric</button>
          <button className="toolbar-btn" onClick={exportCsv}>Export CSV</button>
          <button className="toolbar-btn" onClick={toggleFinalize}>{finalized ? 'Unlock year' : 'Finalize year'}</button>
          <button className="toolbar-btn" onClick={() => { sessionStorage.removeItem(BONUS_TOKEN_KEY); if (!staff) setUnlocked(false); }}>Lock</button>
        </div>
      </div>

      {error && (
        <div className="hygiene-banner" style={{ borderColor: 'var(--bad)', background: 'rgba(156,29,34,0.04)' }}>
          <div>
            <div className="h-title">Could not load bonus data</div>
            <div className="h-body">{error}</div>
          </div>
          <button className="toolbar-btn" onClick={load} style={{ marginLeft: 'auto' }}>Retry</button>
        </div>
      )}

      {/* Summary */}
      <div style={{ ...bCard, display: 'flex', gap: 34, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div>
          <div style={bLabel}>{config.model === 'pool' ? 'Pool allocated' : 'Total bonus cost'}</div>
          <div style={{ fontSize: 30, fontWeight: 800, marginTop: 3 }}>{bMoney(calc.totals.net)}</div>
          <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
            {config.model === 'pool'
              ? `of a ${bMoney(calc.totals.pool)} pool`
              : `across ${calc.totals.eligible} eligible`}
          </div>
        </div>
        {[
          { l: 'Eligible', v: `${calc.totals.eligible} of ${calc.totals.headcount}` },
          { l: 'Scored', v: `${calc.totals.scored} of ${calc.totals.headcount}` },
          { l: 'Spot bonuses paid in-year', v: bMoney(calc.totals.spotPaid) },
          { l: 'Average net', v: calc.totals.eligible ? bMoney(calc.totals.net / calc.totals.eligible) : '—' },
        ].map(x => (
          <div key={x.l}>
            <div style={bLabel}>{x.l}</div>
            <div style={{ fontSize: 19, fontWeight: 700, marginTop: 5 }}>{x.v}</div>
          </div>
        ))}
        {saveState !== 'idle' && (
          <div style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-muted)', alignSelf: 'center' }}>
            {saveState === 'saving' ? 'Saving…' : 'Saved'}
          </div>
        )}
      </div>

      {calc.warnings.map((w, i) => (
        <div key={i} className="hygiene-banner" style={{ borderColor: 'var(--warn)', background: 'var(--warn-soft)', marginBottom: 12 }}>
          <div><div className="h-body">{w}</div></div>
        </div>
      ))}

      <BonusSettings cfg={calc.cfg} disabled={finalized} onChange={saveConfig}/>

      {/* Roster */}
      <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden', marginBottom: 18 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <div style={{ fontWeight: 700, fontSize: 15 }}>Roster and scores</div>
          {!finalized && <button className="toolbar-btn" onClick={() => setEditEmp(null)}>Add employee</button>}
        </div>

        {calc.rows.length === 0 ? (
          <div style={{ padding: '48px 24px', textAlign: 'center', color: 'var(--text-muted)' }}>
            <div style={{ fontWeight: 600, fontSize: 15, color: 'var(--text)' }}>No employees on the roster yet</div>
            <div style={{ fontSize: 13, marginTop: 6 }}>
              {loading ? 'Loading…' : 'Add people to start scoring. Hire dates drive the tenure multiplier.'}
            </div>
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
              <thead>
                <tr style={{ background: 'var(--surface-alt)' }}>
                  <th style={bTh}>Employee</th>
                  <th style={bTh}>Tenure</th>
                  {BONUS_CATEGORIES.map((c, i) => (
                    <th key={c.id} style={{ ...bTh, textAlign: 'center' }} title={c.label}>{i + 1}</th>
                  ))}
                  <th style={{ ...bTh, textAlign: 'right' }}>Score</th>
                  <th style={{ ...bTh, textAlign: 'right' }}>{config.model === 'pool' ? 'Share' : 'Target'}</th>
                  <th style={{ ...bTh, textAlign: 'right' }}>Net bonus</th>
                  <th style={bTh}></th>
                </tr>
              </thead>
              <tbody>
                {rowsWithRaw.map(r => (
                  <tr key={r.emp.id} style={{ opacity: r.eligible ? 1 : 0.62 }}>
                    <td style={bTd}>
                      <div style={{ fontWeight: 600 }}>{r.emp.name}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{r.emp.role || '—'}</div>
                      {!r.eligible && (
                        <div style={{ fontSize: 11.5, color: 'var(--bad)', marginTop: 2 }}>
                          Not eligible{r.reasons.length ? `: ${r.reasons.join('; ')}` : ''}
                        </div>
                      )}
                      {r.overridden && (
                        <div style={{ fontSize: 11.5, color: 'var(--warn)', marginTop: 2 }}>
                          Eligibility manually {r.eligible ? 'included' : 'excluded'}
                        </div>
                      )}
                      {r.missingComments.length > 0 && (
                        <div style={{ fontSize: 11.5, color: 'var(--warn)', marginTop: 2 }}>
                          Needs a written reason: {r.missingComments.join(', ')}
                        </div>
                      )}
                    </td>
                    <td style={bTd}>
                      <div>{r.years == null ? '—' : `${r.years.toFixed(1)} yrs`}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        {r.tier ? `${r.tier.label} · ${r.tenureMult.toFixed(2)}x` : '—'}
                      </div>
                    </td>
                    {BONUS_CATEGORIES.map(c => {
                      const v = r.scoreMap[c.id];
                      const has = v === 0 || v === 1 || v === 2;
                      return (
                        <td key={c.id} style={{ ...bTd, textAlign: 'center' }}>
                          <span style={{
                            display: 'inline-block', minWidth: 22, borderRadius: 5,
                            padding: '2px 5px', fontSize: 12, fontWeight: 700,
                            background: has ? SCORE_COLOR[v] : 'var(--neutral-soft)',
                            color: has ? '#fff' : 'var(--text-faint)',
                          }}>
                            {has ? v : '–'}
                          </span>
                        </td>
                      );
                    })}
                    <td style={{ ...bTd, textAlign: 'right', fontWeight: 700 }}>{bPct(r.perf)}</td>
                    <td style={{ ...bTd, textAlign: 'right' }}>
                      {config.model === 'pool'
                        ? (r.share ? `${(r.share * 100).toFixed(1)}%` : '—')
                        : bMoney(r.target)}
                    </td>
                    <td style={{ ...bTd, textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap' }}>
                      {bMoney2(r.net)}
                      {r.offset > 0 && (
                        <div style={{ fontSize: 11, fontWeight: 400, color: 'var(--text-muted)' }}>
                          after {bMoney(r.offset)} spot offset
                        </div>
                      )}
                      {r.floored && (
                        <div style={{ fontSize: 11, fontWeight: 400, color: 'var(--warn)' }}>raised to minimum</div>
                      )}
                    </td>
                    <td style={{ ...bTd, textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button className="toolbar-btn" onClick={() => setScoreRow(r)} style={{ padding: '4px 10px', fontSize: 12 }}>
                        {finalized ? 'View' : 'Score'}
                      </button>
                      {!finalized && (
                        <button className="toolbar-btn" onClick={() => setEditEmp(r.emp)} style={{ padding: '4px 10px', fontSize: 12, marginLeft: 5 }}>
                          Edit
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="note-strip">
        <span>
          Each category is scored 0 (didn't meet), 1 (met) or 2 (exceeded). The score shown is the
          points earned over the points available across the categories that were actually scored, so
          marking Leadership &amp; Influence as N/A for an individual contributor does not penalize them.
          {config.model === 'pool'
            ? ' Under the fixed pool model, weight = score × tenure multiplier and each person receives their share of the pool, so the total cost cannot exceed the budget.'
            : ' Under the per-person target model, a straight "met" pays the target exactly, a straight "exceeded" pays 1.25x, and the tenure multiplier applies on top.'}
          {' '}Numbers here are for the annual discretionary bonus only. The quarterly EPM merit pay on the
          Quarterly Merit Pay tab is earned separately on portfolio fee revenue, and the same performance
          should not be credited in both places.
        </span>
      </div>

      {showRubric && <RubricModal onClose={() => setShowRubric(false)}/>}
      {scoreRow && (
        <EmployeeScoreModal
          row={scoreRow}
          disabled={finalized}
          onSave={(entry) => saveScore(scoreRow.emp.id, entry)}
          onClose={() => setScoreRow(null)}
        />
      )}
      {editEmp !== undefined && (
        <EmployeeEditModal
          employee={editEmp}
          onSave={saveEmployee}
          onDelete={deleteEmployee}
          onClose={() => setEditEmp(undefined)}
        />
      )}
      {loading && calc.rows.length > 0 && (
        <div style={{ position: 'fixed', bottom: 18, right: 18, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '7px 12px', fontSize: 12, color: 'var(--text-muted)', zIndex: 60 }}>Refreshing…</div>
      )}
    </React.Fragment>
  );
}

/* ── Team section shell ──────────────────────────────────────────────────
 * Quarterly merit pay and the year-end bonus are both compensation and both
 * sit behind the same password, so they share one top-level tab and one gate.
 * The gate lives here so unlocking once covers both sub-tabs.
 *
 * This wrapper is defined in bonus.jsx rather than team.jsx because scripts
 * load in order and this is the first point where BOTH TeamPerformance and
 * YearEndBonus exist.
 *
 * Each child keeps its own gate check as a fallback. That matters when a
 * child's Lock button clears the token, or when the 12h token expires
 * mid-session: the child re-prompts on its own without this wrapper having
 * to track it.
 */

const SUB_TABS = [
  ['merit', 'Quarterly Merit Pay', 'EPM incentive on portfolio fee revenue'],
  ['bonus', 'Year-End Bonus',      'Annual discretionary bonus, all staff'],
];

function TeamSection({ dashboardRaw, staff }) {
  const [unlocked, setUnlocked] = useStateB(() => !!staff || !!sessionStorage.getItem(BONUS_TOKEN_KEY));
  const [sub, setSub] = useStateB('merit');
  useEffectB(() => { if (staff) setUnlocked(true); }, [staff]);

  if (!staff && !unlocked) return <TeamGate onUnlock={() => setUnlocked(true)}/>;

  return (
    <React.Fragment>
      <div style={{
        display: 'inline-flex', gap: 3, padding: 3, marginBottom: 4,
        background: 'var(--surface-alt)', border: '1px solid var(--border)',
        borderRadius: 10,
      }}>
        {SUB_TABS.map(([id, label, hint]) => {
          const on = sub === id;
          return (
            <button
              key={id}
              onClick={() => setSub(id)}
              title={hint}
              style={{
                border: 'none', cursor: 'pointer', borderRadius: 8,
                padding: '7px 15px', fontSize: 13, fontWeight: 600,
                background: on ? 'var(--surface)' : 'transparent',
                color: on ? 'var(--tiner-red)' : 'var(--text-muted)',
                boxShadow: on ? 'var(--shadow-sm)' : 'none',
              }}
            >
              {label}
            </button>
          );
        })}
      </div>

      {sub === 'merit' ? <TeamPerformance dashboardRaw={dashboardRaw} staff={staff}/> : <YearEndBonus staff={staff}/>}
    </React.Fragment>
  );
}

window.TINER_BONUS = { TeamSection, YearEndBonus, computeBonusYear, BONUS_CATEGORIES, DEFAULT_BONUS_CONFIG };
