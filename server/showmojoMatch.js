/* Shared ShowMojo → AppFolio matching and offboarded-property exclusion.
 *
 * Match order:
 *   1. ShowMojo listing.external_id == AppFolio unit_directory.rentable_uid
 *   2. listing_uid / uid when a listing row is already matched
 *   3. normalized street address fallback
 *
 * Active and hidden/offboarded AppFolio properties stay in separate indexes
 * so a hidden match can be excluded without leaking into active metrics.
 */

const HIDDEN_VISIBILITY = /^(inactive|hidden|closed|archived|deleted)$/i;

const STREET_SUFFIX = {
  street: 'st', st: 'st',
  avenue: 'ave', ave: 'ave',
  road: 'rd', rd: 'rd',
  drive: 'dr', dr: 'dr',
  lane: 'ln', ln: 'ln',
  court: 'ct', ct: 'ct',
  boulevard: 'blvd', blvd: 'blvd',
  place: 'pl', pl: 'pl',
  circle: 'cir', cir: 'cir',
  terrace: 'ter', ter: 'ter',
  parkway: 'pkwy', pkwy: 'pkwy',
  highway: 'hwy', hwy: 'hwy',
  way: 'way',
};

function todayIso(today) {
  if (today && /^\d{4}-\d{2}-\d{2}$/.test(String(today))) return String(today);
  return new Date().toISOString().slice(0, 10);
}

function isHiddenVisibility(property) {
  return HIDDEN_VISIBILITY.test(String(property?.visibility || '').trim());
}

function managementEnded(property, today) {
  const end = String(property?.management_end_date || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(end) && end <= todayIso(today);
}

function isOffboardedProperty(property, today) {
  return isHiddenVisibility(property) || managementEnded(property, today);
}

function isActiveProperty(property, today) {
  return !isOffboardedProperty(property, today);
}

function propertyName(p) {
  return String(p?.property_name || p?.property || p?.name || '').trim();
}

function propertyAddress(p) {
  return String(p?.property_address || p?.address || p?.property_street || '').trim();
}

function unitAddress(u) {
  return String(u?.unit_address || u?.address || u?.unit_street || '').trim();
}

function rowAddress(row) {
  const a = String(
    row?.address || row?.showing_address_and_unit || row?.listing_address
    || row?.['Listing address'] || row?.property_address || ''
  ).trim();
  const u = String(row?.unit || '').trim();
  if (u && a && !a.toLowerCase().includes(u.toLowerCase())) return `${a} ${u}`;
  return a || u;
}

function normalizeAddress(value) {
  let s = String(value || '').toLowerCase();
  s = s.replace(/#/g, ' ');
  s = s.replace(/[^a-z0-9\s]/g, ' ');
  s = s.replace(/\b(united states|usa|us)\b/g, ' ');
  const parts = s.split(/\s+/).filter(Boolean).map((tok) => STREET_SUFFIX[tok] || tok);
  return parts.join(' ').trim();
}

function addressKeys(value) {
  const full = normalizeAddress(value);
  if (!full) return [];
  const keys = new Set([full]);
  const noZip = full.replace(/\b\d{5}(?:\d{4})?\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (noZip) keys.add(noZip);
  const street = noZip.replace(/\b(al|ak|az|ar|ca|co|ct|de|fl|ga|hi|ia|id|il|in|ks|ky|la|ma|md|me|mi|mn|mo|ms|mt|nc|nd|ne|nh|nj|nm|nv|ny|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|va|vt|wa|wi|wv|wy)\b.*$/, '').trim();
  if (street) keys.add(street);
  return [...keys];
}

function addAddress(map, value, entry) {
  for (const key of addressKeys(value)) {
    if (!map.has(key)) map.set(key, entry);
  }
}

function lookupAddress(map, value) {
  for (const key of addressKeys(value)) {
    if (map.has(key)) return map.get(key);
  }
  const needle = normalizeAddress(value);
  if (!needle) return null;
  for (const [key, entry] of map) {
    if (key.length >= 8 && (needle.includes(key) || key.includes(needle))) return entry;
  }
  return null;
}

function propertyRecord(p, status) {
  return {
    property_id: p.property_id,
    property_name: propertyName(p) || propertyAddress(p) || String(p.property_id),
    address: propertyAddress(p),
    owners: p.owners || p.owner || null,
    visibility: p.visibility || (status === 'offboarded' ? 'Hidden' : 'Active'),
    management_end_date: p.management_end_date ? String(p.management_end_date).slice(0, 10) : null,
    status,
  };
}

/**
 * Build distinct active vs hidden indexes.
 * hiddenProperties / hiddenUnits must not be mixed into the active arrays.
 */
function buildPropertyIndex({
  activeProperties = [],
  hiddenProperties = [],
  activeUnits = [],
  hiddenUnits = [],
  today,
} = {}) {
  const asOf = todayIso(today);
  const active = [];
  const hidden = [];

  for (const p of activeProperties) {
    if (isOffboardedProperty(p, asOf)) hidden.push(propertyRecord(p, 'offboarded'));
    else active.push(propertyRecord(p, 'active'));
  }
  for (const p of hiddenProperties) {
    const id = String(p.property_id);
    if (hidden.some((h) => String(h.property_id) === id)) continue;
    if (active.some((a) => String(a.property_id) === id) && !isOffboardedProperty(p, asOf)) continue;
    hidden.push(propertyRecord({ ...p, visibility: p.visibility || 'Hidden' }, 'offboarded'));
  }

  const activeById = new Map(active.map((p) => [String(p.property_id), p]));
  const hiddenById = new Map(hidden.map((p) => [String(p.property_id), p]));

  const uidActive = new Map();
  const uidHidden = new Map();
  const addrActive = new Map();
  const addrHidden = new Map();

  const indexUnits = (units, byId, uidMap, addrMap) => {
    for (const u of units) {
      const prop = byId.get(String(u.property_id));
      if (!prop) continue;
      if (u.rentable_uid) uidMap.set(String(u.rentable_uid), prop);
      addAddress(addrMap, unitAddress(u), prop);
      addAddress(addrMap, prop.address, prop);
      addAddress(addrMap, prop.property_name, prop);
    }
  };

  for (const p of active) {
    addAddress(addrActive, p.address, p);
    addAddress(addrActive, p.property_name, p);
  }
  for (const p of hidden) {
    addAddress(addrHidden, p.address, p);
    addAddress(addrHidden, p.property_name, p);
  }
  indexUnits(activeUnits, activeById, uidActive, addrActive);
  indexUnits(hiddenUnits, hiddenById, uidHidden, addrHidden);

  return {
    today: asOf,
    active,
    hidden,
    activeById,
    hiddenById,
    uidActive,
    uidHidden,
    addrActive,
    addrHidden,
  };
}

function listingExternalId(row) {
  const id = row?.external_id || row?.rentable_uid || row?.unit_external_id || null;
  return id ? String(id) : null;
}

function listingUid(row) {
  const id = row?.listing_uid || row?.uid || null;
  return id ? String(id) : null;
}

function matchAgainst(row, uidMap, addrMap) {
  const ext = listingExternalId(row);
  if (ext && uidMap.has(ext)) return { property: uidMap.get(ext), via: 'external_id' };
  const addr = lookupAddress(addrMap, rowAddress(row));
  if (addr) return { property: addr, via: 'address' };
  return null;
}

/**
 * Classify one ShowMojo listing/prospect/showing row.
 * listingByUid lets prospect rows inherit a listing match.
 */
function matchShowMojoRow(row, index, listingByUid) {
  if (!row || !index) return { status: 'unmatched', property: null, via: null };

  if (listingByUid) {
    const uid = listingUid(row);
    if (uid && listingByUid.has(uid)) {
      const listingMatch = listingByUid.get(uid);
      if (listingMatch && listingMatch.status !== 'unmatched') return listingMatch;
    }
  }

  const hiddenHit = matchAgainst(row, index.uidHidden, index.addrHidden);
  if (hiddenHit) return { status: 'offboarded', property: hiddenHit.property, via: hiddenHit.via };

  const activeHit = matchAgainst(row, index.uidActive, index.addrActive);
  if (activeHit) return { status: 'active', property: activeHit.property, via: activeHit.via };

  return { status: 'unmatched', property: null, via: null };
}

function indexListings(listingRows, index) {
  const byUid = new Map();
  for (const row of listingRows || []) {
    const uid = listingUid(row);
    if (!uid) continue;
    byUid.set(uid, matchShowMojoRow(row, index));
  }
  return byUid;
}

function exclusionEntry(row, match) {
  const p = match.property || {};
  return {
    listing_uid: listingUid(row),
    external_id: listingExternalId(row),
    property_id: p.property_id || null,
    property: p.property_name || rowAddress(row) || '—',
    address: p.address || rowAddress(row) || '—',
    status: p.visibility || 'Hidden',
    offboarded: p.management_end_date || null,
    via: match.via,
  };
}

function buildExclusionsList(entries) {
  const byKey = new Map();
  for (const e of entries || []) {
    const key = String(e.property_id || e.address || e.property);
    const cur = byKey.get(key) || { ...e, count: 0 };
    cur.count += 1;
    if (!cur.offboarded && e.offboarded) cur.offboarded = e.offboarded;
    if ((!cur.status || cur.status === 'Hidden') && e.status) cur.status = e.status;
    byKey.set(key, cur);
  }
  return [...byKey.values()].sort((a, b) => String(a.property).localeCompare(String(b.property)));
}

/** Drop ShowMojo rows that match a hidden/offboarded AppFolio property. */
function filterOffboardedRows(rows, index, listingByUid) {
  const kept = [];
  const excludedRows = [];
  const excludedEntries = [];
  for (const row of rows || []) {
    const match = matchShowMojoRow(row, index, listingByUid);
    if (match.status === 'offboarded') {
      excludedRows.push(row);
      excludedEntries.push(exclusionEntry(row, match));
    } else {
      kept.push(row);
    }
  }
  return {
    kept,
    excludedRows,
    exclusions: buildExclusionsList(excludedEntries),
    excludedCount: excludedRows.length,
  };
}

function unmatchedRows(rows, index, listingByUid) {
  return (rows || []).filter((row) => matchShowMojoRow(row, index, listingByUid).status === 'unmatched');
}

module.exports = {
  HIDDEN_VISIBILITY,
  isHiddenVisibility,
  isOffboardedProperty,
  isActiveProperty,
  normalizeAddress,
  addressKeys,
  rowAddress,
  buildPropertyIndex,
  matchShowMojoRow,
  indexListings,
  filterOffboardedRows,
  buildExclusionsList,
  unmatchedRows,
  listingUid,
  listingExternalId,
};
