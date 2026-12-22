import test from 'node:test';
import assert from 'node:assert/strict';
import { diskSize, diskWindow } from '../app/new/nodes/editor/detail-model.mjs';

const as_of = '2026-12-21T07:01:00Z';
const ago = (m) => new Date(Date.parse(as_of) - m * 60000).toISOString();
const storage = { total: 1024, first_at: ago(60), at: ago(1), used: 700, first_used: 500, stable: true };
const read = (update = {}) => diskWindow({ as_of, hours: 1, storage: { ...storage, ...update } }, 1);

test('space and change use real observations, with no extrapolation across resizes or missing samples', () => {
  assert.equal(read().free, 324);
  assert.equal(read().change, 200);
  assert.equal(read({ used: 0 }).change, -500);
  assert.equal(read({ first_used: 700 }).change, 0);
  assert.equal(read({ used: 1024 }).free, 0);
  for (const patch of [{ stable: false }, { first_at: ago(1) }, { first_at: ago(61) }, { first_used: null }])
    assert.equal(read(patch).change, null);
  assert.equal(read({ at: ago(16) }).stale, true);
  assert.equal(read().stale, false);
  assert.equal(diskSize(1024 ** 3), '1 ГиБ');
  assert.equal(diskSize(-(1024 ** 2), (_, en) => en), '-1 MiB');
});

test('wrong ranges, invalid counters or missing reports never present free space as current', () => {
  for (const patch of [{ at: ago(-1) }, { at: ago(61) }, { total: 0 }, { used: null }, { used: 1025 }, { used: -1 }])
    assert.equal(read(patch), null);
  assert.equal(diskWindow({ as_of, hours: 1, storage }, 6), null);
  assert.equal(diskWindow({}, 1), null);
});
