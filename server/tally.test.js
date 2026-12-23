const test = require('node:test');
const assert = require('node:assert');
const { _t, mondayOf, lastFullWeek } = require('./tally');
const { buildPropertyIndex } = require('./showmojoMatch');

function ctxWithHidden() {
  const matchIndex = buildPropertyIndex({
    today: '2026-12-22',
    activeProperties: [{ property_id: 10, property_name: 'Oak House', property_address: '10 Large Oak Ave', visibility: 'Active', owners: 'Oak Owner LLC' }],
    hiddenProperties: [{ property_id: 99, property_name: 'Lacklens', property_address: '99 Lacklens St', visibility: 'Hidden', management_end_date: '2023-06-15', owners: 'Old Owner' }],
    activeUnits: [{ property_id: 10, rentable_uid: 'uid-oak', unit_address: '10 Large Oak Ave' }],
    hiddenUnits: [{ property_id: 99, rentable_uid: 'uid-lacklens', unit_address: '99 Lacklens St' }],
  });
  return {
    listings: new Map([
      ['L1', { uid: 'L1', external_id: 'uid-oak', address: '10 Large Oak Ave', unit: null }],
      ['L2', { uid: 'L2', external_id: 'uid-lacklens', address: '99 Lacklens St', unit: null }],
    ]),
    unitByRentable: new Map([['uid-oak', { rentable_uid: 'uid-oak', unit_id: 1, property_id: 10, address: '10 Large Oak Ave' }]]),
    unitById: new Map([[1, { rentable_uid: 'uid-oak', unit_id: 1, property_id: 10, address: '10 Large Oak Ave' }]]),
    propById: new Map([
      [10, { owner_id: 'oak', owner_name: 'Oak Owner LLC', property_name: 'Oak House', visibility: 'Active' }],
      [99, { owner_id: 'old', owner_name: 'Old Owner', property_name: 'Lacklens', visibility: 'Hidden', management_end_date: '2023-06-15' }],
    ]),
    apps: [],
    snapshotDates: ['2026-12-21'],
    appsAsOf: '2026-12-21',
    matchIndex,
    today: '2026-12-22',
    exclusions: [],
  };
}

test('mondayOf and lastFullWeek use Mon–Sun weeks', () => {
  assert.equal(mondayOf('2026-12-22'), '2026-12-21');
  assert.equal(lastFullWeek('2026-12-22'), '2026-12-14');
});

test('assembleWeek drops offboarded ShowMojo listings and records exclusions', () => {
  const ctx = ctxWithHidden();
  const sm = {
    byListing: new Map([
      ['L1', { inquiryKeys: new Set(['a']), scheduled: 1, held: 1, noShow: 0, cancelled: 0, label: '10 Large Oak Ave' }],
      ['L2', { inquiryKeys: new Set(['ghost']), scheduled: 1, held: 0, noShow: 0, cancelled: 0, label: '99 Lacklens St' }],
    ]),
    stats: {},
  };
  const rows = _t.assembleWeek('2026-12-14', ctx, {
    sm,
    vacancy: { date: '2026-12-21', byUnit: new Map() },
    dom: new Map([['L1', { dom: 12, market_status: 'On market' }], ['L2', { dom: 400, market_status: 'On market' }]]),
    onMarketUids: ['L1', 'L2'],
  }, Date.parse('2026-12-22T12:00:00Z'));

  assert.equal(rows.length, 1);
  assert.equal(rows[0].property_id, 10);
  assert.equal(rows[0].inquiries, 1);
  assert.equal(rows.some((r) => r.property_id === 99 || String(r.rentable_uid).includes('L2')), false);
  assert.ok(ctx.exclusions.length >= 1);
  assert.equal(ctx.exclusions[0].property, 'Lacklens');
  const grouped = _t.groupWeek(rows.map((r) => ({ ...r, partial: r.reasons.size > 0, partial_reasons: [...r.reasons] })));
  assert.equal(grouped.unmatched.length, 0);
  assert.equal(grouped.owners[0].owner_name, 'Oak Owner LLC');
});

test('offboarded unmatched listing does not remain as unmatched or force partial by itself', () => {
  const ctx = ctxWithHidden();
  ctx.listings.set('L2', { uid: 'L2', external_id: null, address: '99 Lacklens St', unit: null });
  const sm = {
    byListing: new Map([
      ['L2', { inquiryKeys: new Set(['ghost']), scheduled: 0, held: 0, noShow: 0, cancelled: 0, label: '99 Lacklens St' }],
    ]),
    stats: {},
  };
  const rows = _t.assembleWeek('2026-12-14', ctx, {
    sm,
    vacancy: { date: '2026-12-21', byUnit: new Map() },
    dom: new Map(),
    onMarketUids: [],
  }, Date.parse('2026-12-22T12:00:00Z'));
  assert.equal(rows.length, 0);
  assert.equal(ctx.exclusions.length, 1);
  assert.equal(rows.some((r) => r.reasons && r.reasons.size), false);
});
