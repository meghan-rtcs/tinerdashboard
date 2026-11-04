/* Tiner — reusable visual components */

const { useState, useEffect, useMemo, useRef } = React;

// ---------- Icons ----------
const Icon = {
  arrowUp: (props) => <svg width="10" height="10" viewBox="0 0 10 10" {...props}><path d="M5 1.5 L8.5 6 L6.5 6 L6.5 8.5 L3.5 8.5 L3.5 6 L1.5 6 Z" fill="currentColor"/></svg>,
  arrowDown: (props) => <svg width="10" height="10" viewBox="0 0 10 10" {...props}><path d="M5 8.5 L1.5 4 L3.5 4 L3.5 1.5 L6.5 1.5 L6.5 4 L8.5 4 Z" fill="currentColor"/></svg>,
  flat: (props) => <svg width="10" height="10" viewBox="0 0 10 10" {...props}><path d="M2 5 L8 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>,
  more: (props) => <svg width="14" height="14" viewBox="0 0 14 14" {...props}><circle cx="3" cy="7" r="1.2" fill="currentColor"/><circle cx="7" cy="7" r="1.2" fill="currentColor"/><circle cx="11" cy="7" r="1.2" fill="currentColor"/></svg>,
  expand: (props) => <svg width="14" height="14" viewBox="0 0 14 14" {...props}><path d="M2 6 V2 H6 M12 8 V12 H8" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round"/></svg>,
  warn: (props) => <svg width="14" height="14" viewBox="0 0 14 14" {...props}><path d="M7 2 L13 12 H1 Z" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round"/><path d="M7 6 V8.5 M7 10 V10.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/></svg>,
  x: (props) => <svg width="14" height="14" viewBox="0 0 14 14" {...props}><path d="M3 3 L11 11 M11 3 L3 11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/></svg>,
  check: (props) => <svg width="14" height="14" viewBox="0 0 14 14" {...props}><path d="M3 7 L6 10 L11 4" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg>,
  download: (props) => <svg width="13" height="13" viewBox="0 0 14 14" {...props}><path d="M7 1.5 V9 M3.5 6 L7 9.5 L10.5 6 M2 12 H12" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round"/></svg>,
  refresh: (props) => <svg width="13" height="13" viewBox="0 0 14 14" {...props}><path d="M12 4 A5 5 0 1 0 12.5 8" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round"/><path d="M12 1.5 V4 H9.5" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg>,
  filter: (props) => <svg width="13" height="13" viewBox="0 0 14 14" {...props}><path d="M2 3 H12 L9 7 V11 L5 12 V7 Z" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinejoin="round"/></svg>,
  search: (props) => <svg width="13" height="13" viewBox="0 0 14 14" {...props}><circle cx="6" cy="6" r="4" stroke="currentColor" strokeWidth="1.4" fill="none"/><path d="M9 9 L12.5 12.5" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round"/></svg>,
  building: (props) => <svg width="14" height="14" viewBox="0 0 14 14" {...props}><rect x="2" y="3" width="10" height="9" stroke="currentColor" strokeWidth="1.2" fill="none" rx="0.5"/><path d="M5 6 H5.5 M8.5 6 H9 M5 8.5 H5.5 M8.5 8.5 H9 M5 11 H9" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"/></svg>,
  user: (props) => <svg width="14" height="14" viewBox="0 0 14 14" {...props}><circle cx="7" cy="5" r="2.2" stroke="currentColor" strokeWidth="1.3" fill="none"/><path d="M2.5 12 C3.5 9.5 10.5 9.5 11.5 12" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinecap="round"/></svg>,
  doc: (props) => <svg width="14" height="14" viewBox="0 0 14 14" {...props}><path d="M3 1.5 H8.5 L11 4 V12.5 H3 Z" stroke="currentColor" strokeWidth="1.2" fill="none" strokeLinejoin="round"/><path d="M5 6 H9 M5 8 H9 M5 10 H7.5" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round"/></svg>,
  tag: (props) => <svg width="14" height="14" viewBox="0 0 14 14" {...props}><path d="M7.5 1.5 H12.5 V6.5 L7 12 L2 7 Z" stroke="currentColor" strokeWidth="1.2" fill="none" strokeLinejoin="round"/><circle cx="10" cy="4" r="0.8" fill="currentColor"/></svg>,
  chevronRight: (props) => <svg width="12" height="12" viewBox="0 0 12 12" {...props}><path d="M4.5 2 L8.5 6 L4.5 10" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg>,
  wrench: (props) => <svg width="14" height="14" viewBox="0 0 14 14" {...props}><path d="M10.8 1.6 L8.5 3.9 L8.5 5.5 L10.1 5.5 L12.4 3.2 A3.4 3.4 0 0 1 8.4 7.9 L3.1 13.2 A1.2 1.2 0 0 1 1.4 11.5 L6.7 6.2 A3.4 3.4 0 0 1 10.8 1.6 Z" stroke="currentColor" strokeWidth="1.2" fill="none" strokeLinejoin="round" strokeLinecap="round"/></svg>,
  clock: (props) => <svg width="14" height="14" viewBox="0 0 14 14" {...props}><circle cx="7" cy="7" r="5.4" stroke="currentColor" strokeWidth="1.2" fill="none"/><path d="M7 3.5 V7 L9.5 8.5" stroke="currentColor" strokeWidth="1.2" fill="none" strokeLinecap="round"/></svg>,
  key: (props) => <svg width="14" height="14" viewBox="0 0 14 14" {...props}><circle cx="4" cy="7" r="2.4" stroke="currentColor" strokeWidth="1.2" fill="none"/><path d="M6.5 7 H12 V9 M9 7 V8.4" stroke="currentColor" strokeWidth="1.2" fill="none" strokeLinecap="round"/></svg>,
  trend: (props) => <svg width="14" height="14" viewBox="0 0 14 14" {...props}><path d="M2 11 L5 7 L8 9 L12 3" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round"/><path d="M9 3 H12 V6" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg>,
  dollar: (props) => <svg width="14" height="14" viewBox="0 0 14 14" {...props}><path d="M7 2 V12 M9.5 4.5 C9 3.5 7.8 3 7 3 C5.5 3 4.5 3.8 4.5 5 C4.5 7.5 9.5 6.5 9.5 9 C9.5 10.2 8.5 11 7 11 C6 11 4.8 10.5 4.5 9.5" stroke="currentColor" strokeWidth="1.2" fill="none" strokeLinecap="round"/></svg>,
  alert: (props) => <svg width="14" height="14" viewBox="0 0 14 14" {...props}><circle cx="7" cy="7" r="5.4" stroke="currentColor" strokeWidth="1.2" fill="none"/><path d="M7 4 V7.5 M7 9.2 V9.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/></svg>,
};

// ---------- Formatting ----------
const fmt = {
  money: (n, opts = {}) => {
    if (n == null) return '—';
    return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: opts.cents ? 2 : 0, maximumFractionDigits: opts.cents ? 2 : 0 });
  },
  moneyCompact: (n) => {
    if (n == null) return '—';
    if (Math.abs(n) >= 1000) return '$' + (n / 1000).toFixed(1) + 'k';
    return '$' + Math.round(n);
  },
  num: (n) => n == null ? '—' : n.toLocaleString('en-US'),
  pct: (n) => `${n > 0 ? '+' : ''}${n.toFixed(1)}%`,
  duration: (mins) => {
    if (mins == null) return '—';
    if (mins < 60) return `${Math.round(mins)}m`;
    if (mins < 60 * 24) return `${(mins / 60).toFixed(1)}h`;
    return `${(mins / (60 * 24)).toFixed(1)}d`;
  },
  relativeTime: (date) => {
    if (!date) return '—';
    const d = typeof date === 'string' ? new Date(date) : date;
    const s = Math.floor((Date.now() - d.getTime()) / 1000);
    if (s < 5) return 'just now';
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
  },
};

// ---------- Delta pill ----------
function Delta({ value, inverted = false, suffix = '%' }) {
  if (value == null || isNaN(value)) return null;
  const isFlat = Math.abs(value) < 0.05;
  if (isFlat) return <span className="delta flat">{Icon.flat()} 0{suffix}</span>;
  const isUp = value > 0;
  const isGood = inverted ? !isUp : isUp;
  return (
    <span className={`delta ${isGood ? 'good' : 'bad'}`}>
      {isUp ? Icon.arrowUp() : Icon.arrowDown()}
      {Math.abs(value).toFixed(1)}{suffix}
    </span>
  );
}

// ---------- KPI top stat card ----------
function StatCard({ label, value, valueUnit, sub, deltaPct, deltaInverted, accentColor, sparkData, sparkColor, onClick, alert, icon, live, tone }) {
  return (
    <div className={`stat-card ${alert ? 'alert' : ''}`} onClick={onClick} role="button" tabIndex="0">
      <div className="label">
        <span className="accent-bar" style={{ background: accentColor }}/>
        {icon}
        {label}
        {alert && <span style={{ color: 'var(--bad)', display: 'inline-flex', marginLeft: 'auto' }}>{Icon.warn()}</span>}
        {live && (
          <span className="live-tag">
            <span className="live-badge"><span className="live-dot"/>Live</span>
            <span className="live-chev">{Icon.chevronRight()}</span>
          </span>
        )}
      </div>
      <div className="value" style={tone ? { color: tone } : undefined}>
        {value}
        {valueUnit && <span className="unit">{valueUnit}</span>}
      </div>
      <div className="sub">
        {deltaPct != null && <Delta value={deltaPct} inverted={deltaInverted}/>}
        <span>{sub}</span>
      </div>
      {sparkData && (
        <div className="stat-spark">
          <Sparkline data={sparkData} color={sparkColor || accentColor} fillColor={(sparkColor || accentColor) + '22'} width={260} height={28}/>
        </div>
      )}
    </div>
  );
}

// ---------- Sparkline ----------
function Sparkline({ data, width = 80, height = 28, color = '#9c1d22', fillColor = 'rgba(156,29,34,0.10)' }) {
  if (!data || data.length === 0) return null;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const stepX = width / (data.length - 1);
  const points = data.map((v, i) => [i * stepX, height - ((v - min) / range) * (height - 4) - 2]);
  const path = points.map((p, i) => (i === 0 ? `M ${p[0]} ${p[1]}` : `L ${p[0]} ${p[1]}`)).join(' ');
  const area = `${path} L ${width} ${height} L 0 ${height} Z`;
  return (
    <svg className="spark-svg" width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
      <path d={area} fill={fillColor} stroke="none"/>
      <path d={path} stroke={color} strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round"/>
      <circle cx={points[points.length - 1][0]} cy={points[points.length - 1][1]} r="2" fill={color}/>
    </svg>
  );
}

// ---------- Donut ----------
function Donut({ segments, size = 180, stroke = 20 }) {
  const total = segments.reduce((s, x) => s + x.value, 0) || 1;
  const r = (size - stroke) / 2;
  const cx = size / 2, cy = size / 2;
  const circumference = 2 * Math.PI * r;
  let offset = 0;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <circle cx={cx} cy={cy} r={r} fill="none" stroke="#eceae6" strokeWidth={stroke}/>
      {segments.map((seg, i) => {
        const len = (seg.value / total) * circumference;
        const dasharray = `${len} ${circumference - len}`;
        const el = (
          <circle
            key={i}
            cx={cx}
            cy={cy}
            r={r}
            fill="none"
            stroke={seg.color}
            strokeWidth={stroke}
            strokeDasharray={dasharray}
            strokeDashoffset={-offset}
            transform={`rotate(-90 ${cx} ${cy})`}
            style={{ transition: 'stroke-dasharray 0.4s' }}
          />
        );
        offset += len;
        return el;
      })}
    </svg>
  );
}

// ---------- Section card ----------
function SectionCard({ title, accent, children, action, onExpand, priority, subhead }) {
  return (
    <div className={`card ${priority ? 'priority' : ''}`}>
      <div className="card-head">
        <h3>
          <span className="pip" style={{ background: accent || 'var(--tiner-red)' }}/>
          {title}
          {priority && <span className="priority-tag">Priority</span>}
        </h3>
        <div className="actions">
          {action}
          {onExpand && (
            <button className="icon-btn" onClick={onExpand} title="View details">
              {Icon.expand()}
            </button>
          )}
          <button className="icon-btn" title="More">{Icon.more()}</button>
        </div>
      </div>
      <div className="card-body">{children}</div>
    </div>
  );
}

// ---------- Metric row ----------
function MetricRow({ name, value, valueTone, glyph, glyphTone, flagged, onClick, sub }) {
  return (
    <div className={`metric-row ${flagged ? 'flagged' : ''}`} onClick={onClick}>
      <div className="name">
        {glyph && <span className={`glyph ${glyphTone || ''}`}>{glyph}</span>}
        <span>
          {name}
          {sub && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{sub}</div>}
        </span>
      </div>
      <div className={`value ${valueTone || ''}`}>{value}</div>
    </div>
  );
}

function SubheadRow({ name }) {
  return (
    <div className="metric-row subhead">
      <div className="name">{name}</div>
      <div className="value"></div>
    </div>
  );
}

// ---------- Segmented tabs ----------
function SegTabs({ value, onChange, options }) {
  return (
    <div className="seg-tabs">
      {options.map(o => (
        <button key={o.value} className={value === o.value ? 'active' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

// Export
Object.assign(window, {
  Icon, fmt, Delta, Sparkline, Donut,
  StatCard, SectionCard, MetricRow, SubheadRow, SegTabs,
});
