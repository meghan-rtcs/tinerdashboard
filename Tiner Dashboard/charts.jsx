/* Tiner — chart components (line, stacked area, grouped bars) */

const { useState: useStateC, useMemo: useMemoC, useRef: useRefC } = React;

// Anchor the tooltip's horizontal transform based on its position within the
// chart, so it never gets clipped by the card's overflow:hidden boundary.
// leftPct is the data point's center as a 0–100 percentage of chart width.
function tooltipTransform(leftPct) {
  if (leftPct < 15) return 'translate(0, -110%)';
  if (leftPct > 85) return 'translate(-100%, -110%)';
  return 'translate(-50%, -110%)';
}

// =================== Line chart ===================
// series: [{ name, color, data: [n,n,n...], dashed?, area? }]
// labels: [string]
function LineChart({ series, labels, height = 200, yFormat = (v) => v, padding = { top: 14, right: 14, bottom: 24, left: 36 }, showGrid = true, areaTopOpacity = 0.18, maxOverride, minOverride }) {
  const wrapRef = useRefC(null);
  const [hoverX, setHoverX] = useStateC(null);
  const [width, setWidth] = useStateC(560);

  React.useEffect(() => {
    if (!wrapRef.current) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, []);

  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const N = labels.length;

  const allVals = series.flatMap(s => s.data);
  let min = minOverride != null ? minOverride : Math.min(...allVals);
  let max = maxOverride != null ? maxOverride : Math.max(...allVals);
  // Pad y range nicely
  const span = max - min || 1;
  min = Math.max(0, min - span * 0.08);
  max = max + span * 0.10;
  const range = max - min;

  const xAt = (i) => padding.left + (i / (N - 1)) * innerW;
  const yAt = (v) => padding.top + (1 - (v - min) / range) * innerH;

  // y ticks
  const ticks = useMemoC(() => {
    const t = [];
    const step = (max - min) / 4;
    for (let i = 0; i <= 4; i++) t.push(min + i * step);
    return t;
  }, [min, max]);

  const onMove = (e) => {
    const rect = wrapRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const idx = Math.round(((x - padding.left) / innerW) * (N - 1));
    setHoverX(Math.max(0, Math.min(N - 1, idx)));
  };
  const onLeave = () => setHoverX(null);

  return (
    <div className="chart-frame" ref={wrapRef} style={{ position: 'relative' }} onMouseMove={onMove} onMouseLeave={onLeave}>
      <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        {/* Grid */}
        {showGrid && ticks.map((t, i) => (
          <g key={i}>
            <line className="grid-line" x1={padding.left} x2={width - padding.right} y1={yAt(t)} y2={yAt(t)}/>
            <text x={padding.left - 6} y={yAt(t)} textAnchor="end" dominantBaseline="middle" className="axis-y" style={{ font: '500 10px JetBrains Mono, monospace', fill: 'var(--text-faint)' }}>{yFormat(t)}</text>
          </g>
        ))}

        {/* X labels */}
        {labels.map((l, i) => (
          (i === 0 || i === N - 1 || i % Math.ceil(N / 6) === 0) && (
            <text key={i} x={xAt(i)} y={height - 6} textAnchor="middle" style={{ font: '500 10px JetBrains Mono, monospace', fill: 'var(--text-faint)' }}>{l}</text>
          )
        ))}

        {/* Hover crosshair */}
        {hoverX != null && (
          <line x1={xAt(hoverX)} x2={xAt(hoverX)} y1={padding.top} y2={height - padding.bottom} stroke="var(--text)" strokeWidth="1" strokeDasharray="2 3" opacity="0.35"/>
        )}

        {/* Series */}
        {series.map((s, si) => {
          const pts = s.data.map((v, i) => [xAt(i), yAt(v)]);
          const path = pts.map((p, i) => (i === 0 ? `M ${p[0]} ${p[1]}` : `L ${p[0]} ${p[1]}`)).join(' ');
          const area = `${path} L ${xAt(N - 1)} ${yAt(min)} L ${xAt(0)} ${yAt(min)} Z`;
          return (
            <g key={si}>
              {s.area && <path d={area} fill={s.color} opacity={areaTopOpacity}/>}
              <path d={path} stroke={s.color} strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" strokeDasharray={s.dashed ? '4 3' : null}/>
              {hoverX != null && (
                <circle cx={xAt(hoverX)} cy={yAt(s.data[hoverX])} r="3.5" fill="#fff" stroke={s.color} strokeWidth="2"/>
              )}
            </g>
          );
        })}
      </svg>

      {hoverX != null && (
        <div className="chart-tooltip" style={{ left: (xAt(hoverX) / width) * 100 + '%', top: padding.top - 8, transform: tooltipTransform((xAt(hoverX) / width) * 100) }}>
          <div style={{ marginBottom: 4, color: 'rgba(245,244,242,0.55)' }}>{labels[hoverX]}</div>
          {series.map((s, si) => (
            <div key={si} className="t-row">
              <span className="swatch" style={{ background: s.color }}/>
              <span className="t-label">{s.name}</span>
              <span>{yFormat(s.data[hoverX])}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// =================== Stacked area chart ===================
// series order = stack order, bottom first
function StackedAreaChart({ series, labels, height = 200, yFormat = (v) => v, padding = { top: 14, right: 14, bottom: 24, left: 44 } }) {
  const wrapRef = useRefC(null);
  const [hoverX, setHoverX] = useStateC(null);
  const [width, setWidth] = useStateC(560);

  React.useEffect(() => {
    if (!wrapRef.current) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, []);

  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const N = labels.length;

  // Compute stacked values
  const stacks = useMemoC(() => {
    const out = [];
    for (let i = 0; i < N; i++) {
      let cum = 0;
      const col = series.map(s => {
        const lo = cum;
        cum += s.data[i];
        return [lo, cum];
      });
      out.push(col);
    }
    return out;
  }, [series, N]);

  const max = Math.max(...stacks.map(c => c[c.length - 1][1]), 1) * 1.10;
  const min = 0;

  const xAt = (i) => padding.left + (i / (N - 1)) * innerW;
  const yAt = (v) => padding.top + (1 - (v - min) / (max - min)) * innerH;

  const ticks = useMemoC(() => {
    const t = [];
    const step = max / 4;
    for (let i = 0; i <= 4; i++) t.push(i * step);
    return t;
  }, [max]);

  const onMove = (e) => {
    const rect = wrapRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const idx = Math.round(((x - padding.left) / innerW) * (N - 1));
    setHoverX(Math.max(0, Math.min(N - 1, idx)));
  };
  const onLeave = () => setHoverX(null);

  return (
    <div className="chart-frame" ref={wrapRef} style={{ position: 'relative' }} onMouseMove={onMove} onMouseLeave={onLeave}>
      <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        {ticks.map((t, i) => (
          <g key={i}>
            <line className="grid-line" x1={padding.left} x2={width - padding.right} y1={yAt(t)} y2={yAt(t)}/>
            <text x={padding.left - 6} y={yAt(t)} textAnchor="end" dominantBaseline="middle" style={{ font: '500 10px JetBrains Mono, monospace', fill: 'var(--text-faint)' }}>{yFormat(t)}</text>
          </g>
        ))}
        {labels.map((l, i) => (
          (i === 0 || i === N - 1 || i % Math.ceil(N / 6) === 0) && (
            <text key={i} x={xAt(i)} y={height - 6} textAnchor="middle" style={{ font: '500 10px JetBrains Mono, monospace', fill: 'var(--text-faint)' }}>{l}</text>
          )
        ))}

        {series.map((s, si) => {
          const topPts = stacks.map((c, i) => [xAt(i), yAt(c[si][1])]);
          const botPts = stacks.map((c, i) => [xAt(i), yAt(c[si][0])]).reverse();
          const path = [
            'M', topPts[0][0], topPts[0][1],
            ...topPts.slice(1).flatMap(p => ['L', p[0], p[1]]),
            ...botPts.flatMap(p => ['L', p[0], p[1]]),
            'Z'
          ].join(' ');
          return <path key={si} d={path} fill={s.color} opacity="0.92"/>;
        })}

        {hoverX != null && (
          <line x1={xAt(hoverX)} x2={xAt(hoverX)} y1={padding.top} y2={height - padding.bottom} stroke="var(--text)" strokeWidth="1" strokeDasharray="2 3" opacity="0.5"/>
        )}
      </svg>

      {hoverX != null && (
        <div className="chart-tooltip" style={{ left: (xAt(hoverX) / width) * 100 + '%', top: padding.top - 8, transform: tooltipTransform((xAt(hoverX) / width) * 100) }}>
          <div style={{ marginBottom: 4, color: 'rgba(245,244,242,0.55)' }}>{labels[hoverX]}</div>
          {series.map((s, si) => (
            <div key={si} className="t-row">
              <span className="swatch" style={{ background: s.color }}/>
              <span className="t-label">{s.name}</span>
              <span>{yFormat(s.data[hoverX])}</span>
            </div>
          ))}
          <div className="t-row" style={{ marginTop: 4, paddingTop: 4, borderTop: '1px solid rgba(245,244,242,0.18)' }}>
            <span className="t-label">Total</span>
            <span>{yFormat(series.reduce((s, ser) => s + ser.data[hoverX], 0))}</span>
          </div>
        </div>
      )}
    </div>
  );
}

// =================== Grouped vertical bars ===================
// series: [{ name, color, data }]
function GroupedBars({ series, labels, height = 200, yFormat = (v) => v, padding = { top: 14, right: 14, bottom: 24, left: 36 } }) {
  const wrapRef = useRefC(null);
  const [width, setWidth] = useStateC(560);
  const [hover, setHover] = useStateC(null);

  React.useEffect(() => {
    if (!wrapRef.current) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, []);

  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const N = labels.length;
  const groupW = innerW / N;
  const barW = (groupW * 0.7) / series.length;

  const max = Math.max(...series.flatMap(s => s.data)) * 1.10 || 1;

  const xAt = (i) => padding.left + i * groupW + groupW * 0.15;
  const yAt = (v) => padding.top + (1 - v / max) * innerH;

  const ticks = useMemoC(() => {
    const t = [];
    const step = max / 4;
    for (let i = 0; i <= 4; i++) t.push(i * step);
    return t;
  }, [max]);

  return (
    <div className="chart-frame" ref={wrapRef} style={{ position: 'relative' }}>
      <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        {ticks.map((t, i) => (
          <g key={i}>
            <line className="grid-line" x1={padding.left} x2={width - padding.right} y1={yAt(t)} y2={yAt(t)}/>
            <text x={padding.left - 6} y={yAt(t)} textAnchor="end" dominantBaseline="middle" style={{ font: '500 10px JetBrains Mono, monospace', fill: 'var(--text-faint)' }}>{yFormat(t)}</text>
          </g>
        ))}
        {labels.map((l, i) => (
          <text key={i} x={xAt(i) + (series.length * barW) / 2} y={height - 6} textAnchor="middle" style={{ font: '500 10px JetBrains Mono, monospace', fill: 'var(--text-faint)' }}>{l}</text>
        ))}

        {labels.map((_, i) => (
          series.map((s, si) => {
            const v = s.data[i];
            const x = xAt(i) + si * barW;
            const y = yAt(v);
            const h = (height - padding.bottom) - y;
            const isHover = hover && hover.col === i && hover.row === si;
            return (
              <rect key={`${i}-${si}`} x={x} y={y} width={barW * 0.86} height={h} rx="2"
                fill={s.color} opacity={isHover ? 1 : 0.92}
                onMouseEnter={() => setHover({ col: i, row: si })}
                onMouseLeave={() => setHover(null)}/>
            );
          })
        ))}
      </svg>

      {hover && (
        <div className="chart-tooltip" style={{ left: (xAt(hover.col) + (series.length * barW) / 2) / width * 100 + '%', top: padding.top - 8, transform: tooltipTransform((xAt(hover.col) + (series.length * barW) / 2) / width * 100) }}>
          <div style={{ marginBottom: 4, color: 'rgba(245,244,242,0.55)' }}>{labels[hover.col]}</div>
          <div className="t-row">
            <span className="swatch" style={{ background: series[hover.row].color }}/>
            <span className="t-label">{series[hover.row].name}</span>
            <span>{yFormat(series[hover.row].data[hover.col])}</span>
          </div>
        </div>
      )}
    </div>
  );
}

// =================== Threshold line chart with target line ===================
// like LineChart but draws a horizontal threshold line at `threshold`
function LineChartWithThreshold({ series, labels, height = 200, threshold, thresholdLabel, yFormat = (v) => v, badAboveThreshold = true, ...rest }) {
  const wrapRef = useRefC(null);
  const [width, setWidth] = useStateC(560);
  const [hoverX, setHoverX] = useStateC(null);

  React.useEffect(() => {
    if (!wrapRef.current) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, []);

  const padding = rest.padding || { top: 14, right: 14, bottom: 24, left: 36 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const N = labels.length;

  const allVals = series.flatMap(s => s.data).concat([threshold]);
  let min = Math.min(...allVals);
  let max = Math.max(...allVals);
  const span = max - min || 1;
  min = Math.max(0, min - span * 0.10);
  max = max + span * 0.15;
  const range = max - min;
  const xAt = (i) => padding.left + (i / (N - 1)) * innerW;
  const yAt = (v) => padding.top + (1 - (v - min) / range) * innerH;
  const ticks = [];
  for (let i = 0; i <= 4; i++) ticks.push(min + (i * (max - min) / 4));

  const onMove = (e) => {
    const rect = wrapRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const idx = Math.round(((x - padding.left) / innerW) * (N - 1));
    setHoverX(Math.max(0, Math.min(N - 1, idx)));
  };
  const onLeave = () => setHoverX(null);

  // Build threshold line + colored points (red if violating)
  return (
    <div className="chart-frame" ref={wrapRef} style={{ position: 'relative' }} onMouseMove={onMove} onMouseLeave={onLeave}>
      <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        {ticks.map((t, i) => (
          <g key={i}>
            <line className="grid-line" x1={padding.left} x2={width - padding.right} y1={yAt(t)} y2={yAt(t)}/>
            <text x={padding.left - 6} y={yAt(t)} textAnchor="end" dominantBaseline="middle" style={{ font: '500 10px JetBrains Mono, monospace', fill: 'var(--text-faint)' }}>{yFormat(t)}</text>
          </g>
        ))}
        {labels.map((l, i) => (
          (i === 0 || i === N - 1 || i % Math.ceil(N / 6) === 0) && (
            <text key={i} x={xAt(i)} y={height - 6} textAnchor="middle" style={{ font: '500 10px JetBrains Mono, monospace', fill: 'var(--text-faint)' }}>{l}</text>
          )
        ))}

        {/* Threshold zone */}
        <rect x={padding.left} y={padding.top} width={innerW}
          height={Math.max(0, yAt(threshold) - padding.top)}
          fill={badAboveThreshold ? 'rgba(156,29,34,0.06)' : 'rgba(47,125,84,0.06)'}/>
        <line x1={padding.left} x2={width - padding.right} y1={yAt(threshold)} y2={yAt(threshold)} stroke="var(--bad)" strokeWidth="1.2" strokeDasharray="4 3" opacity="0.7"/>
        <text x={width - padding.right - 4} y={yAt(threshold) - 4} textAnchor="end" style={{ font: '600 10px Inter, sans-serif', fill: 'var(--bad)' }}>{thresholdLabel || `${threshold}`}</text>

        {/* Hover crosshair */}
        {hoverX != null && (
          <line x1={xAt(hoverX)} x2={xAt(hoverX)} y1={padding.top} y2={height - padding.bottom} stroke="var(--text)" strokeWidth="1" strokeDasharray="2 3" opacity="0.35"/>
        )}

        {series.map((s, si) => {
          const pts = s.data.map((v, i) => [xAt(i), yAt(v)]);
          const path = pts.map((p, i) => (i === 0 ? `M ${p[0]} ${p[1]}` : `L ${p[0]} ${p[1]}`)).join(' ');
          return (
            <g key={si}>
              <path d={path} stroke={s.color} strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round"/>
              {pts.map((p, i) => {
                const v = s.data[i];
                const violates = badAboveThreshold ? v > threshold : v < threshold;
                const isHover = hoverX === i;
                return <circle key={i} cx={p[0]} cy={p[1]} r={isHover ? 4.5 : 3} fill={violates ? 'var(--bad)' : s.color} stroke="#fff" strokeWidth={isHover ? 2 : 1.5}/>;
              })}
            </g>
          );
        })}
      </svg>

      {hoverX != null && (
        <div className="chart-tooltip" style={{ left: (xAt(hoverX) / width) * 100 + '%', top: padding.top - 8, transform: tooltipTransform((xAt(hoverX) / width) * 100) }}>
          <div style={{ marginBottom: 4, color: 'rgba(245,244,242,0.55)' }}>{labels[hoverX]}</div>
          {series.map((s, si) => {
            const v = s.data[hoverX];
            const violates = badAboveThreshold ? v > threshold : v < threshold;
            return (
              <div key={si} className="t-row">
                <span className="swatch" style={{ background: violates ? 'var(--bad)' : s.color }}/>
                <span className="t-label">{s.name}</span>
                <span style={violates ? { color: 'var(--bad)', fontWeight: 600 } : null}>{yFormat(v)}</span>
              </div>
            );
          })}
          <div className="t-row" style={{ marginTop: 4, paddingTop: 4, borderTop: '1px solid rgba(245,244,242,0.18)', color: 'rgba(245,244,242,0.55)' }}>
            <span className="t-label">{thresholdLabel || 'Target'}</span>
            <span>{yFormat(threshold)}</span>
          </div>
        </div>
      )}
    </div>
  );
}

Object.assign(window, {
  LineChart, StackedAreaChart, GroupedBars, LineChartWithThreshold,
});
