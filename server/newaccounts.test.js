const test = require('node:test'); const assert = require('node:assert');
const { buildRows } = require('./newaccounts');
test('dates, ordering and statuses', () => {
  const props = [
    { property_id: 1, property_name: 'A', management_start_date: '2026-09-01' },
    { property_id: 2, property_name: 'B', management_start_date: '2026-09-01' },
    { property_id: 3, property_name: 'C', management_start_date: '2026-09-01' },
    { property_id: 4, property_name: 'old', management_start_date: '2020-01-01' },
  ];
  const units = [1, 2, 3].map((i) => ({ property_id: i, rentable_uid: 'u' + i }));
  const listings = [{ external_id: 'u1', created_at: '2026-09-11T20:00:00Z' }, { external_id: 'u2', created_at: '2026-09-05T20:00:00Z' }];
  const moveIns = new Map([[1, ['2026-09-30']], [3, ['2025-01-01']]]);
  const { rows, summary } = buildRows({ props, units, listings, moveIns, since: '2026-01-01' });
  const by = Object.fromEntries(rows.map((r) => [r.property_name, r]));
  assert.equal(rows.length, 3);
  assert.deepEqual([by.A.days_to_list, by.A.days_to_rent, by.A.status], [10, 19, 'rented']);
  assert.deepEqual([by.B.status, by.B.move_in_date, by.B.days_to_rent], ['on_market', null, null]);
  assert.equal(by.C.status, 'tenant_in_place');
  assert.equal(summary.median_days_to_list, 7);
});
