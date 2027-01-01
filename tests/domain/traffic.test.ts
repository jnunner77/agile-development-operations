import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_LIMIT_GIB, parseLimitGib, TrafficSettings } from '#domain/traffic/limit.ts';

describe('the monthly traffic limit', () => {
  it('is a whole number from 1 to 500 GiB', () => {
    for (const good of [1, 20, 500]) assert.deepEqual(parseLimitGib(good), { ok: true, value: good });
    for (const [bad, code] of [[0, 'NUMBER_OUT_OF_RANGE'], [501, 'NUMBER_OUT_OF_RANGE'], [-1, 'NUMBER_OUT_OF_RANGE'], [1.5, 'NOT_AN_INTEGER'], [Number.NaN, 'NOT_AN_INTEGER']] as const) {
      const result = parseLimitGib(bad);
      assert.equal(!result.ok && result.error.code, code, String(bad));
    }
  });

  it('falls back to 20 GiB for missing or impossible stored values', () => {
    for (const stored of [undefined, 0, 999]) assert.equal(TrafficSettings.of(stored, null).limitGib, DEFAULT_LIMIT_GIB);
    assert.equal(DEFAULT_LIMIT_GIB, 20);
  });

  it('keeps a lift when the limit changes, and a limit when lifted', () => {
    const lifted = TrafficSettings.of(30, null).lifted('2027-01', 123);
    assert.deepEqual([lifted.limitGib, lifted.lift], [30, { month: '2027-01', atBytes: 123 }]);
    const changed = lifted.withLimit(40);
    assert.ok(changed.ok);
    assert.deepEqual([changed.value.limitGib, changed.value.lift], [40, { month: '2027-01', atBytes: 123 }]);
  });
});
