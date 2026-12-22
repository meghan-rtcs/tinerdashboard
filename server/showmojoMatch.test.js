const test = require('node:test');
const assert = require('node:assert');
const {
  buildPropertyIndex,
  matchShowMojoRow,
  filterOffboardedRows,
  isOffboardedProperty,
  normalizeAddress,
} = require('./showmojoMatch');
const { computeWeek } = require('./tally');

const today = '2026-12-22';

function sampleIndex() {
  return buildPropertyIndex({
    today,
    activeProperties: [
      { property_id: 10, property_name: 'Oak House', property_address: '10 Large Oak Ave, Sacramento, CA 95814', visibility: 'Active', owners: 'Oak Owner LLC' },
    ],
    hiddenProperties: [
      { property_id: 99, property_name: 'Lacklens', property_address: '99 Lacklens St, Sacramento, CA 95814', visibility: 'Hidden', management_end_date: '2023-06-15', owners: 'Old Owner' },
    ],
    activeUnits: [
      { property_id: 10, rentable_uid: 'uid-oak', unit_address: '10 Large Oak Ave' },
    ],
    hiddenUnits: [
      { property_id: 99, rentable_uid: 'uid-lacklens', unit_address: '99 Lacklens St' },
    ],
  });
}

test('hidden visibility and past management_end_date count as offboarded', () => {
  assert.equal(isOffboardedProperty({ visibility: 'Hidden' }, today), true);
  assert.equal(isOffboardedProperty({ visibility: 'Active', management_end_date: '2023-06-15' }, today), true);
  assert.equal(isOffboardedProperty({ visibility: 'Active', management_end_date: '2027-01-01' }, today), false);
  assert.equal(isOffboardedProperty({ visibility: 'Active' }, today), false);
  assert.equal(isOffboardedProperty({ visibility: '' }, today), false);
});

test('active and hidden directories stay distinct', () => {
  const idx = sampleIndex();
  assert.equal(idx.active.length, 1);
  assert.equal(idx.hidden.length, 1);
  assert.equal(idx.active[0].property_id, 10);
  assert.equal(idx.hidden[0].property_id, 99);
  assert.equal(idx.activeById.has('99'), false);
  assert.equal(idx.hiddenById.has('10'), false);
});

test('matches ShowMojo on external_id / rentable_uid, then normalized address', () => {
  const idx = sampleIndex();
  const byUid = matchShowMojoRow({ external_id: 'uid-lacklens', address: 'somewhere else' }, idx);
  assert.equal(byUid.status, 'offboarded');
  assert.equal(byUid.via, 'external_id');
  assert.equal(byUid.property.property_id, 99);

  const byAddr = matchShowMojoRow({ address: '99 Lacklens Street, Sacramento CA' }, idx);
  assert.equal(byAddr.status, 'offboarded');
  assert.equal(byAddr.via, 'address');

  const active = matchShowMojoRow({ external_id: 'uid-oak' }, idx);
  assert.equal(active.status, 'active');
  assert.equal(active.property.property_id, 10);
});

test('normalizeAddress collapses suffix and punctuation', () => {
  assert.equal(normalizeAddress('99 Lacklens Street.'), normalizeAddress('99 lacklens st'));
});

test('filterOffboardedRows drops hidden listings and builds an exclusions list', () => {
  const idx = sampleIndex();
  const rows = [
    { listing_uid: 'L1', external_id: 'uid-oak', address: '10 Large Oak Ave', days_on_market: 12 },
    { listing_uid: 'L2', external_id: 'uid-lacklens', address: '99 Lacklens St', days_on_market: 400 },
    { listing_uid: 'L3', address: '99 Lacklens St', days_on_market: 401 },
  ];
  const { kept, exclusions, excludedCount } = filterOffboardedRows(rows, idx);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].listing_uid, 'L1');
  assert.equal(excludedCount, 2);
  assert.equal(exclusions.length, 1);
  assert.equal(exclusions[0].property, 'Lacklens');
  assert.equal(exclusions[0].offboarded, '2023-06-15');
  assert.equal(exclusions[0].status, 'Hidden');
  assert.equal(exclusions[0].count, 2);
});

test('offboarded ShowMojo rows do not flag a completed week as partial', () => {
  const idx = sampleIndex();
  const listings = [
    { listing_uid: 'L1', external_id: 'uid-oak', address: '10 Large Oak Ave', days_on_market: 12, market_status: 'On Market' },
    { listing_uid: 'L2', external_id: 'uid-lacklens', address: '99 Lacklens St', days_on_market: 400, market_status: 'On Market' },
  ];
  const prospects = [
    { listing_uid: 'L1', email: 'a@example.com', created_at: '2026-12-15', showtime: '2026-12-16', showing_was_scheduled: 'Yes', current_status: 'Confirmed' },
    { listing_uid: 'L2', email: 'ghost@example.com', created_at: '2026-12-15', showtime: '2026-12-16', showing_was_scheduled: 'Yes', current_status: 'Confirmed' },
  ];
  const listingFilter = filterOffboardedRows(listings, idx);
  const prospectFilter = filterOffboardedRows(prospects, idx, require('./showmojoMatch').indexListings(listings, idx));

  const cleaned = computeWeek({
    weekStart: '2026-12-14',
    todayLA: '2026-12-22',
    listings: listingFilter.kept,
    prospects: prospectFilter.kept,
    applications: [{ property_id: 10, received: '2026-12-15', status: 'Approved' }],
    index: idx,
    exclusions: listingFilter.exclusions,
    recordedDom: true,
  });
  assert.equal(cleaned.partial, false);
  assert.equal(cleaned.unmatched_count, 0);
  assert.equal(cleaned.totals.inquiries, 1);
  assert.equal(cleaned.exclusions[0].property, 'Lacklens');
  assert.equal(cleaned.owners.some((o) => o.owner === 'Old Owner'), false);

  const dirty = computeWeek({
    weekStart: '2026-12-14',
    todayLA: '2026-12-22',
    listings,
    prospects,
    applications: [],
    index: buildPropertyIndex({
      today,
      activeProperties: [{ property_id: 10, property_name: 'Oak House', property_address: '10 Large Oak Ave', visibility: 'Active', owners: 'Oak Owner LLC' }],
      hiddenProperties: [],
      activeUnits: [{ property_id: 10, rentable_uid: 'uid-oak', unit_address: '10 Large Oak Ave' }],
      hiddenUnits: [],
    }),
    exclusions: [],
    recordedDom: true,
  });
  assert.equal(dirty.partial, true);
  assert.ok(dirty.unmatched_count >= 1);
});

test('active listing DOM is unchanged when a hidden listing is present', () => {
  const idx = sampleIndex();
  const listings = [
    { listing_uid: 'L1', external_id: 'uid-oak', days_on_market: 12, market_status: 'On Market' },
    { listing_uid: 'L2', external_id: 'uid-lacklens', days_on_market: 900, market_status: 'On Market' },
  ];
  const { kept } = filterOffboardedRows(listings, idx);
  const doms = kept.map((r) => Number(r.days_on_market));
  assert.deepEqual(doms, [12]);
});
