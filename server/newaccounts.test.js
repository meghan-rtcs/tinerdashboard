const test = require('node:test'); const assert = require('node:assert');
const { buildRows, filterRowsByManager, summarizeRows, managerOptions } = require('./newaccounts');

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
  assert.equal(by.A.property_manager, 'Unassigned');
});

test('property manager from property_group_directory, portfolio fallback, Unassigned', () => {
  const props = [
    { property_id: 10, property_name: 'Group Match', management_start_date: '2026-09-01', portfolio: 'Portfolio Name' },
    { property_id: '11', property_name: 'String Id', management_start_date: '2026-09-02', portfolio: 'Should Not Win' },
    { property_id: 12, property_name: 'Name Only', management_start_date: '2026-09-03' },
    { property_id: 13, property_name: 'Portfolio Fallback', management_start_date: '2026-09-04', portfolio: 'Alexis' },
    { property_id: 14, property_name: 'No Manager', management_start_date: '2026-09-05' },
    { property_id: 15, property_name: 'Two Groups', management_start_date: '2026-09-06', portfolio: 'Amber' },
  ];
  const units = props.map((p) => ({ property_id: p.property_id, rentable_uid: 'uid-' + p.property_id }));
  const listings = props.map((p) => ({ external_id: 'uid-' + p.property_id, created_at: '2026-09-10T20:00:00Z' }));
  const groups = [
    { property_id: 10, property_group_id: 1, property_group_name: 'Amber' },
    { property_id: 11, property_group_id: 2, property_group_name: 'Jennifer' },
    { property_name: 'Name Only', property_group_id: 3, property_group_name: "Kate's Onboarding" },
    { property_id: 15, property_group_id: 1, property_group_name: 'Amber' },
    { property_id: 15, property_group_id: 4, property_group_name: "Kate's Onboarding" },
  ];
  const { rows } = buildRows({ props, units, listings, moveIns: new Map(), since: '2026-01-01', groups });
  const by = Object.fromEntries(rows.map((r) => [r.property_name, r]));
  assert.equal(by['Group Match'].property_manager, 'Amber');
  assert.equal(by['String Id'].property_manager, 'Jennifer');
  assert.equal(by['Name Only'].property_manager, "Kate's Onboarding");
  assert.equal(by['Portfolio Fallback'].property_manager, 'Alexis');
  assert.equal(by['No Manager'].property_manager, 'Unassigned');
  assert.deepEqual(by['Two Groups'].property_managers, ['Amber', "Kate's Onboarding"]);
  assert.equal(by['Two Groups'].property_manager, "Amber, Kate's Onboarding");
  // ShowMojo match still uses rentable_uid; manager mapping does not change listing dates.
  assert.equal(by['Group Match'].listing_date, '2026-09-10');
  assert.equal(by['Group Match'].status, 'on_market');
});

test('manager filter and KPI recalculation', () => {
  const props = [
    { property_id: 1, property_name: 'A', management_start_date: '2026-09-01' },
    { property_id: 2, property_name: 'B', management_start_date: '2026-09-01' },
    { property_id: 3, property_name: 'C', management_start_date: '2026-09-01', portfolio: 'Alexis' },
    { property_id: 4, property_name: 'D', management_start_date: '2026-09-01' },
  ];
  const units = [1, 2, 3, 4].map((i) => ({ property_id: i, rentable_uid: 'u' + i }));
  const listings = [
    { external_id: 'u1', created_at: '2026-09-11T20:00:00Z' },
    { external_id: 'u2', created_at: '2026-09-05T20:00:00Z' },
    { external_id: 'u3', created_at: '2026-09-21T20:00:00Z' },
  ];
  const moveIns = new Map([[1, ['2026-09-30']]]);
  const groups = [
    { property_id: 1, property_group_name: 'Amber' },
    { property_id: 2, property_group_name: 'Amber' },
  ];
  const { rows } = buildRows({ props, units, listings, moveIns, since: '2026-01-01', groups });
  assert.deepEqual(managerOptions(rows), ['Alexis', 'Amber', 'Unassigned']);

  const amber = filterRowsByManager(rows, 'Amber');
  const amberSum = summarizeRows(amber);
  assert.equal(amber.length, 2);
  assert.equal(amberSum.properties, 2);
  assert.equal(amberSum.rented, 1);
  assert.equal(amberSum.on_market, 1);
  assert.equal(amberSum.median_days_to_list, 7);

  const alexis = filterRowsByManager(rows, 'Alexis');
  assert.equal(alexis.length, 1);
  assert.equal(summarizeRows(alexis).on_market, 1);
  assert.equal(summarizeRows(alexis).median_days_to_list, 20);

  const unassigned = filterRowsByManager(rows, 'Unassigned');
  assert.equal(unassigned.length, 1);
  assert.equal(unassigned[0].property_name, 'D');

  const all = filterRowsByManager(rows, 'all');
  assert.equal(all.length, 4);
  assert.equal(summarizeRows(all).manager_counts.Amber, 2);
  assert.equal(summarizeRows(all).manager_counts.Unassigned, 1);
});
