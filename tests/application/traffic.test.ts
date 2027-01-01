import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { exemptFromRateLimits, isSignedInAdmin, requireSignedInAdmin } from '#application/access.ts';
import type { TrafficUsage } from '#application/contracts/traffic.ts';
import type { Identity } from '#application/sign-in/identity.ts';
import { ChangeTrafficLimit } from '#application/traffic/change-traffic-limit.ts';
import { GetTraffic } from '#application/traffic/get-traffic.ts';
import { LiftTrafficCutoff } from '#application/traffic/lift-traffic-cutoff.ts';
import { MemoryTrafficControl, MemoryTrafficMonitor } from '#infrastructure/memory/traffic.ts';

const member = { id: 'm1', name: 'Ann', username: 'ann', email: '', color: '#0078d4', active: true };
const admin: Identity = { signInEnabled: true, member, isAdmin: true, via: 'session', token: null, invalidToken: false };
const others: [string, Identity, 'token' | 'not-admin'][] = [
  ['an administrator’s API token', { ...admin, via: 'token' }, 'token'],
  ['a member', { ...admin, isAdmin: false }, 'not-admin'],
  ['a visitor', { ...admin, member: null, isAdmin: false, via: 'none' }, 'not-admin'],
  ['anyone with sign-in off', { ...admin, signInEnabled: false }, 'not-admin'],
];

const NOW = new Date('2027-01-15T12:00:00Z');
const usage = (over: boolean, checkedAt = NOW.toISOString()): TrafficUsage => ({ month: '2027-01', usedBytes: 21 * 1024 ** 3, limitBytes: 20 * 1024 ** 3, over, checkedAt });

function build(initial: TrafficUsage | null = usage(true)) {
  const monitor = new MemoryTrafficMonitor(initial);
  const control = new MemoryTrafficControl();
  const deps = { monitor, control, clock: { now: () => NOW } };
  return { monitor, control, get: new GetTraffic(deps), change: new ChangeTrafficLimit(deps), lift: new LiftTrafficCutoff(deps) };
}

describe('who may manage the traffic limit', () => {
  it('only an administrator signed in with a session', () => {
    assert.ok(isSignedInAdmin(admin) && exemptFromRateLimits(admin) && requireSignedInAdmin(admin).ok);
    for (const [who, identity, reason] of others) {
      assert.equal(isSignedInAdmin(identity), false, who);
      assert.deepEqual(requireSignedInAdmin(identity), { ok: false, error: { code: 'ADMIN_ONLY', reason } }, who);
      const { get, change, lift, control } = build();
      for (const result of [get.execute({ identity }), change.execute({ identity, limitGib: 5 }), lift.execute({ identity })]) {
        assert.equal(!result.ok && result.error.code, 'ADMIN_ONLY', who);
      }
      assert.deepEqual([control.read().limitGib, control.read().lift], [20, null]);
    }
  });
});

describe('the traffic use cases', () => {
  it('show the figures, and say when they are old', () => {
    const shown = build().get.execute({ identity: admin });
    assert.deepEqual(shown, { ok: true, value: { counting: true, usage: usage(true), limitGib: 20, stale: false } });
    const old = build(usage(false, '2027-01-15T11:54:59Z')).get.execute({ identity: admin });
    assert.equal(old.ok && old.value.stale, true);
    const none = build(null).get.execute({ identity: admin });
    assert.deepEqual(none, { ok: true, value: { counting: false, usage: null, limitGib: 20, stale: false } });
  });

  it('change the limit', () => {
    const { change, control } = build();
    const changed = change.execute({ identity: admin, limitGib: 50 });
    assert.equal(changed.ok && changed.value.limitGib, 50);
    assert.equal(control.read().limitGib, 50);
    const bad = change.execute({ identity: admin, limitGib: 501 });
    assert.equal(!bad.ok && bad.error.code, 'NUMBER_OUT_OF_RANGE');
  });

  it('lift the cutoff from what has been used, only when past it', () => {
    const { lift, control } = build();
    assert.ok(lift.execute({ identity: admin }).ok);
    assert.deepEqual(control.read().lift, { month: '2027-01', atBytes: 21 * 1024 ** 3 });
    const open = build(usage(false)).lift.execute({ identity: admin });
    assert.equal(!open.ok && open.error.code, 'TRAFFIC_NOT_OVER');
  });

  it('change nothing on a server that does not count traffic', () => {
    const { change, lift } = build(null);
    for (const result of [change.execute({ identity: admin, limitGib: 5 }), lift.execute({ identity: admin })]) {
      assert.equal(!result.ok && result.error.code, 'TRAFFIC_NOT_COUNTED');
    }
  });
});
