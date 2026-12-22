const test = require('node:test');
const assert = require('node:assert');
const { computeWeek, mondayOf, lastFullWeekStart, toCsv } = require('./tally');
const { buildPropertyIndex, filterOffboardedRows, indexListings } = require('./showmojoMatch');

test('mondayOf and lastFullWeekStart use Mon–Sun weeks', () => {
  assert.equal(mondayOf('2026-12-22'), '2026-12-21');
  assert.equal(lastFullWeekStart('2026-12-22'), '2026-12-14');
});

test('exclusions list is returned on the week payload', () => {
  const idx = buildPropertyIndex({
    today: '2026-12-22',
    activeProperties: [{ property_id: 1, property_name: 'A', property_address: '1 Main St', visibility: 'Active', owners: 'A Owner' }],
    hiddenProperties: [{ property_id: 2, property_name: 'B Hidden', property_address: '2 Hidden St', visibility: 'Hidden', management_end_date: '2023-01-02', owners: 'B Owner' }],
    activeUnits: [{ property_id: 1, rentable_uid: 'u1' }],
    hiddenUnits: [{ property_id: 2, rentable_uid: 'u2' }],
  });
  const listings = [
    { listing_uid: 'a', external_id: 'u1', days_on_market: 8, market_status: 'Active' },
    { listing_uid: 'b', external_id: 'u2', days_on_market: 80, market_status: 'Active' },
  ];
  const filtered = filterOffboardedRows(listings, idx);
  const week = computeWeek({
    weekStart: '2026-12-14',
    todayLA: '2026-12-22',
    listings: filtered.kept,
    prospects: [],
    applications: [],
    index: idx,
    exclusions: filtered.exclusions,
    recordedDom: true,
  });
  assert.equal(week.exclusions.length, 1);
  assert.equal(week.exclusions[0].property, 'B Hidden');
  assert.equal(week.exclusions[0].count, 1);
  assert.match(toCsv(week), /A Owner/);
  assert.doesNotMatch(toCsv(week), /B Owner/);
});

test('hidden application property_id is omitted from owner totals', () => {
  const idx = buildPropertyIndex({
    today: '2026-12-22',
    activeProperties: [{ property_id: 1, property_name: 'A', visibility: 'Active', owners: 'A Owner' }],
    hiddenProperties: [{ property_id: 2, property_name: 'B', visibility: 'Hidden', owners: 'B Owner' }],
    activeUnits: [],
    hiddenUnits: [],
  });
  const week = computeWeek({
    weekStart: '2026-12-14',
    todayLA: '2026-12-22',
    listings: [],
    prospects: [],
    applications: [
      { property_id: 1, received: '2026-12-16', status: 'New' },
      { property_id: 2, received: '2026-12-16', status: 'New' },
    ],
    index: idx,
    exclusions: [],
    recordedDom: true,
  });
  assert.equal(week.totals.applications, 1);
  assert.equal(week.owners.find((o) => o.owner === 'A Owner').applications, 1);
  assert.equal(week.owners.some((o) => o.owner === 'B Owner'), false);
});
