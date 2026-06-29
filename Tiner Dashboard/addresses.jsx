/* Tiner — All Properties address lookup
 *
 * A master, always-on directory of every property address (independent of the
 * portfolio filter, by design). Lets the team type to "dial in" on an address
 * and clearly flags properties that aren't assigned to a portfolio yet.
 *
 * Reads the full property_directory list that the dashboard already loads —
 * no extra AppFolio calls.
 */

const { useState: uSAddr, useMemo: uMAddr } = React;

function normalizeProperty(p, i) {
  const portfolio = (p.portfolio && String(p.portfolio).trim()) || '';
  const address = (p.property_address && String(p.property_address).trim()) || '—';
  const name = (p.property_name && String(p.property_name).trim()) || '—';
  return {
    id: p.property_id || `${address}|${name}`,
    name,
    address,
    portfolio,                       // '' === unassigned
    units: Number(p.units) || 0,
  };
}

function AddressesSection({ properties }) {
  const [query, setQuery] = uSAddr('');

  const all = uMAddr(() => {
    const list = (properties || []).map(normalizeProperty);
    list.sort((a, b) => a.address.localeCompare(b.address, undefined, { numeric: true }));
    return list;
  }, [properties]);

  const unassignedCount = uMAddr(
    () => all.filter((p) => !p.portfolio).length,
    [all]
  );

  const filtered = uMAddr(() => {
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter((p) =>
      p.address.toLowerCase().includes(q) ||
      p.name.toLowerCase().includes(q) ||
      (p.portfolio || 'unassigned').toLowerCase().includes(q)
    );
  }, [all, query]);

  const countLabel = query.trim()
    ? `${filtered.length} of ${all.length}`
    : `${all.length} ${all.length === 1 ? 'property' : 'properties'}`;

  return (
    <SectionCard
      title="All Properties"
      accent={C.charcoal}
      action={<span className="addr-count">{countLabel}</span>}
    >
      <div className="addr-toolbar">
        <div className="addr-search">
          <span className="addr-search-icon">{Icon.search ? Icon.search() : '⌕'}</span>
          <input
            className="addr-search-input"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search address, property name, or portfolio…"
            aria-label="Search properties"
          />
          {query && (
            <button className="addr-clear" title="Clear" onClick={() => setQuery('')}>×</button>
          )}
        </div>
        {unassignedCount > 0 && (
          <button
            className={`addr-unassigned-chip ${query.trim().toLowerCase() === 'unassigned' ? 'active' : ''}`}
            title="Show properties with no portfolio assigned"
            onClick={() =>
              setQuery((q) => (q.trim().toLowerCase() === 'unassigned' ? '' : 'unassigned'))
            }
          >
            {unassignedCount} unassigned
          </button>
        )}
      </div>

      {all.length === 0 ? (
        <div className="addr-empty">No property data available.</div>
      ) : filtered.length === 0 ? (
        <div className="addr-empty">No properties match “{query}”.</div>
      ) : (
        <div className="addr-list">
          {filtered.map((p) => (
            <div className="addr-row" key={p.id}>
              <div className="addr-main">
                <div className="addr-line">{p.address}</div>
                <div className="addr-sub">{p.name}</div>
              </div>
              <div className="addr-meta">
                {p.portfolio ? (
                  <span className="addr-portfolio">{p.portfolio}</span>
                ) : (
                  <span className="addr-portfolio unassigned">Unassigned</span>
                )}
                <span className="addr-units">{p.units ? `${p.units} ${p.units === 1 ? 'unit' : 'units'}` : '—'}</span>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="addr-source">Every managed property · independent of the portfolio filter above.</div>
    </SectionCard>
  );
}

Object.assign(window, { AddressesSection });
