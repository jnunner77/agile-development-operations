import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// Runs the real deploy/ops/traffic.sh with stand-ins for iptables, ip, date, curl and sleep.
const SCRIPT = fileURLToPath(new URL('../../deploy/ops/traffic.sh', import.meta.url));
const GIB = 1024 ** 3;

// Rules are kept as lines of "chain rule"; the byte counts of the two counting rules come from a file.
const IPTABLES = `#!/usr/bin/env bash
echo "$*" >>"$STUBS/iptables.log"
[ ! -f "$STUBS/iptables-broken" ] || exit 1
rules="$STUBS/rules"; touch "$rules"
shift 3 # -w -t mangle
op=$1; shift
case "$op" in
-C) grep -qxF -- "$*" "$rules" ;;
-A) echo "$*" >>"$rules" ;;
-D) grep -vxF -- "$*" "$rules" >"$rules.tmp"; mv "$rules.tmp" "$rules" ;;
-N) touch "$STUBS/chain" ;;
-X) rm -f "$STUBS/chain" ;;
-F) grep -v "^$1 " "$rules" >"$rules.tmp"; mv "$rules.tmp" "$rules" ;;
-S) sed -n "s/^$1 /-A $1 /p" "$rules" ;;
-nL) [ -f "$STUBS/chain" ] ;;
-nvxL)
  printf 'Chain NUNNER_OUT (1 references)\\n pkts bytes target prot opt in out source destination\\n'
  read -r tcp udp <"$STUBS/bytes" 2>/dev/null
  printf '  1 %s  tcp  --  *  *  0.0.0.0/0  0.0.0.0/0\\n  1 %s  udp  --  *  *  0.0.0.0/0  0.0.0.0/0\\n' "\${tcp:-0}" "\${udp:-0}" ;;
esac
`;

const DATE = `#!/usr/bin/env bash
case "$*" in
"+%Y-%m") echo "$TZ" >"$STUBS/tz"; cat "$STUBS/month" ;;
"+%s") cat "$STUBS/epoch" ;;
*) echo "$(cat "$STUBS/month")-15T12:00:00Z" ;;
esac
`;

const temps: string[] = [];
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function server() {
  const home = mkdtempSync(join(tmpdir(), 'nunner-traffic-'));
  temps.push(home);
  const stubs = join(home, 'stubs');
  const dir = join(home, 'traffic');
  mkdirSync(stubs);
  mkdirSync(dir);
  const program = (name: string, text: string) => {
    writeFileSync(join(stubs, name), text);
    chmodSync(join(stubs, name), 0o755);
  };
  program('iptables', IPTABLES);
  program('ip', '#!/bin/sh\necho "default via 10.128.0.1 dev ens4 proto dhcp src 10.128.0.2"\n');
  program('date', DATE);
  program('curl', '#!/bin/sh\necho "$*" >>"$STUBS/curl.log"\n');
  const set = (name: string, value: string | number) => writeFileSync(join(stubs, name), `${value}\n`);
  set('month', '2027-01');
  set('epoch', 1_800_000_000);
  set('boot', 'boot-1');
  writeFileSync(join(home, 'config'), 'HC_PING_KEY=test-key\n');
  const env = {
    PATH: `${stubs}:${process.env['PATH'] ?? ''}`,
    HOME: home,
    STUBS: stubs,
    NUNNER_TRAFFIC_DIR: dir,
    NUNNER_BOOT_ID_FILE: join(stubs, 'boot'),
    NUNNER_OPS_CONFIG: join(home, 'config'),
  };
  const file = (name: string) => join(dir, name);
  const lines = (name: string) => (existsSync(join(stubs, name)) ? readFileSync(join(stubs, name), 'utf8').trim().split('\n').filter(Boolean) : []);
  const run = (...args: string[]) => spawnSync('bash', [SCRIPT, ...args], { env, encoding: 'utf8', timeout: 30_000 });
  return {
    env,
    home,
    stubs,
    dir,
    file,
    set,
    run,
    /** The counters now read this many bytes (TCP, UDP). */
    sent: (tcp: number, udp = 0) => set('bytes', `${tcp} ${udp}`),
    usage: () => JSON.parse(readFileSync(file('state/usage.json'), 'utf8')) as { month: string; usedBytes: number; limitBytes: number; over: boolean; checkedAt: string },
    over: () => existsSync(file('state/over')),
    settings: (text: string) => {
      mkdirSync(file('control'), { recursive: true });
      writeFileSync(file('control/settings'), text);
    },
    rules: () => lines('rules'),
    iptables: () => lines('iptables.log'),
    pings: () => lines('curl.log').flatMap((line) => /hc-ping\.com\/test-key\/(\S*)\?create=1/.exec(line)?.[1] ?? []),
  };
}

/** What `sent` bytes are counted as: 5% more for headers. */
const counted = (sent: number) => sent + Math.floor(sent / 20);

describe('deploy/ops/traffic.sh', { skip: process.platform !== 'linux' && 'needs Linux' }, () => {
  it('makes two counting rules on the default interface, once, and never one that drops traffic', () => {
    const vm = server();
    vm.run('--once');
    vm.run('--once');
    assert.deepEqual(vm.rules(), [
      'POSTROUTING -o ens4 -j NUNNER_OUT',
      'NUNNER_OUT -p tcp -m multiport --sports 80,443',
      'NUNNER_OUT -p udp --sport 443',
    ]);
    assert.doesNotMatch(vm.iptables().join('\n') + readFileSync(SCRIPT, 'utf8'), /-j (DROP|REJECT)|-P /);
  });

  it('adds up what was sent, with 5% for headers, in Pacific-time months', () => {
    const vm = server();
    vm.sent(1000, 200);
    const first = vm.run('--once');
    assert.deepEqual([first.status, first.stderr], [0, '']);
    assert.deepEqual(vm.usage(), { month: '2027-01', usedBytes: counted(1200), limitBytes: 20 * GIB, over: false, checkedAt: '2027-01-15T12:00:00Z' });
    assert.equal(readFileSync(join(vm.stubs, 'tz'), 'utf8').trim(), 'America/Los_Angeles');
    vm.sent(3000, 200);
    vm.run('--once');
    assert.equal(vm.usage().usedBytes, counted(1200) + counted(2000));
    vm.set('month', '2027-02');
    vm.sent(3100, 200);
    vm.run('--once');
    assert.deepEqual([vm.usage().month, vm.usage().usedBytes], ['2027-02', counted(100)]);
  });

  it('carries on after the counters are reset or the server restarts', () => {
    const vm = server();
    vm.sent(5000);
    vm.run('--once');
    vm.sent(100); // went down: counted from zero
    vm.run('--once');
    assert.equal(vm.usage().usedBytes, counted(5000) + counted(100));
    vm.set('boot', 'boot-2'); // higher again, but from a new boot
    vm.sent(400);
    vm.run('--once');
    assert.equal(vm.usage().usedBytes, counted(5000) + counted(100) + counted(400));
  });

  it('goes past the limit and back, says so only when it changes, and marks it for Caddy', () => {
    const vm = server();
    vm.settings('limit_gib=1\n');
    assert.equal(vm.run('--once').stdout, '');
    vm.sent(GIB);
    assert.match(vm.run('--once').stdout, /past the traffic limit/);
    assert.deepEqual([vm.usage().over, vm.over()], [true, true]);
    assert.equal(vm.run('--once').stdout, '');
    vm.set('month', '2027-02');
    assert.match(vm.run('--once').stdout, /under the traffic limit again/);
    assert.deepEqual([vm.usage().over, vm.over()], [false, false]);
  });

  it('lifts the cutoff for one more limit, and closes again when that is used', () => {
    const vm = server();
    vm.run('--set-used', '21');
    assert.equal(vm.over(), true);
    assert.equal(vm.run('--lift').status, 0);
    assert.equal(vm.over(), false);
    assert.equal(vm.usage().limitBytes, 41 * GIB);
    assert.equal(readFileSync(vm.file('control/settings'), 'utf8'), `limit_gib=20\nlifted_month=2027-01\nlifted_at=${21 * GIB}\n`);
    vm.run('--set-used', '41');
    assert.equal(vm.over(), true);
    // A lift counts only in its month.
    vm.set('month', '2027-02');
    vm.run('--once');
    assert.equal(vm.usage().limitBytes, 20 * GIB);
  });

  it('caps a lift at what has been used, and ignores bad settings', () => {
    const vm = server();
    vm.settings(`limit_gib=10\nlifted_month=2027-01\nlifted_at=${400 * GIB}\n`);
    vm.run('--set-used', '2');
    assert.equal(vm.usage().limitBytes, 12 * GIB);
    for (const bad of ['limit_gib=0\n', 'limit_gib=501\n', 'limit_gib=5; touch /tmp/x\n', 'limit_gib=$(id)\n', 'lifted_month=2027-01\nlifted_at=-5\n']) {
      vm.settings(bad);
      vm.run('--once');
      assert.equal(vm.usage().limitBytes, 20 * GIB, bad);
    }
    vm.settings('limit_gib=009\n');
    vm.run('--once');
    assert.equal(vm.usage().limitBytes, 9 * GIB);
  });

  it('does not follow a link planted in the folder Boards writes', () => {
    const vm = server();
    const secret = join(vm.home, 'secret');
    writeFileSync(secret, 'limit_gib=1\n');
    mkdirSync(vm.file('control'), { recursive: true });
    symlinkSync(secret, vm.file('control/settings'));
    vm.run('--set-used', '2');
    assert.equal(vm.usage().limitBytes, 20 * GIB);
    vm.run('--lift');
    assert.equal(readFileSync(secret, 'utf8'), 'limit_gib=1\n');
    assert.match(readFileSync(vm.file('control/settings'), 'utf8'), /^limit_gib=20\n/);
  });

  it('keeps the figures and their time when counting fails, and still applies a lift', () => {
    const vm = server();
    vm.run('--set-used', '21');
    const before = vm.usage();
    writeFileSync(join(vm.stubs, 'iptables-broken'), '');
    vm.set('month', '2027-01');
    const once = vm.run('--once');
    assert.equal(once.status, 1);
    assert.match(once.stderr, /ERROR: couldn't/);
    assert.deepEqual(vm.usage(), before);
    // No ping while nothing is counted, so that healthchecks.io notices.
    const pings = vm.pings().length;
    vm.set('epoch', 1_800_100_000);
    vm.run('--once');
    assert.equal(vm.pings().length, pings);
    vm.run('--lift');
    assert.equal(vm.over(), false);
  });

  it('keeps the last decision into a new month until it can count again', () => {
    const vm = server();
    vm.run('--set-used', '21');
    const before = vm.usage();
    writeFileSync(join(vm.stubs, 'iptables-broken'), '');
    vm.set('month', '2027-02');
    assert.equal(vm.run('--once').status, 1);
    assert.deepEqual([vm.usage(), vm.over()], [before, true]);
    // A lift saved in Boards is for the month it was shown, which is the old one.
    vm.settings(`limit_gib=20\nlifted_month=2027-01\nlifted_at=${21 * GIB}\n`);
    vm.run('--once');
    assert.deepEqual([vm.usage().month, vm.usage().limitBytes, vm.over()], ['2027-01', 41 * GIB, false]);
    vm.settings('limit_gib=20\n');
    vm.run('--once');
    assert.equal(vm.over(), true);
    // Settings changed meanwhile still apply: a higher limit, then a lift.
    vm.settings('limit_gib=30\n');
    vm.run('--once');
    assert.deepEqual([vm.usage().month, vm.usage().usedBytes, vm.usage().over, vm.over()], ['2027-01', 21 * GIB, false, false]);
    vm.settings('limit_gib=20\n');
    vm.run('--once');
    assert.equal(vm.over(), true);
    vm.run('--lift');
    assert.deepEqual([vm.usage().month, vm.usage().limitBytes, vm.over()], ['2027-01', 41 * GIB, false]);
    rmSync(join(vm.stubs, 'iptables-broken'));
    vm.run('--once');
    assert.deepEqual([vm.usage().month, vm.usage().usedBytes, vm.usage().limitBytes], ['2027-02', 0, 20 * GIB]);
  });

  it('does not wait on a pipe put where the settings are', () => {
    const vm = server();
    mkdirSync(vm.file('control'), { recursive: true });
    assert.equal(spawnSync('mkfifo', [vm.file('control/settings')]).status, 0);
    const started = Date.now();
    assert.equal(vm.run('--once').status, 0);
    assert.ok(Date.now() - started < 4000);
    assert.equal(vm.usage().limitBytes, 20 * GIB);
  });

  it('sets a starting figure, and reports it', () => {
    const vm = server();
    vm.run('--set-used', '3.5');
    assert.equal(vm.usage().usedBytes, 3.5 * GIB);
    assert.match(vm.run('--status').stdout, /used: +3\.5 GiB\nlimit: +20\.0 GiB\npast limit: +false/);
    assert.equal(vm.run('--set-used', 'three').status, 2);
    assert.equal(vm.run('--bogus').status, 2);
  });

  it('pings healthchecks.io when the state changes and every 12 hours', () => {
    const vm = server();
    vm.run('--once');
    vm.run('--once');
    assert.deepEqual(vm.pings(), ['nunner-traffic']);
    vm.run('--set-used', '21');
    assert.deepEqual(vm.pings(), ['nunner-traffic', 'nunner-traffic/fail']);
    vm.set('epoch', 1_800_000_000 + 43_199);
    vm.run('--once');
    assert.equal(vm.pings().length, 2);
    vm.set('epoch', 1_800_000_000 + 43_200);
    vm.run('--once');
    assert.deepEqual(vm.pings().slice(2), ['nunner-traffic/fail']);
    vm.run('--set-used', '0');
    assert.equal(vm.pings().at(-1), 'nunner-traffic');
    writeFileSync(join(vm.home, 'config'), 'HC_PING_KEY=\n');
    vm.run('--set-used', '21');
    assert.equal(vm.pings().length, 4);
  });

  it('removes the rules and the figures but leaves the folders the containers have mounted', () => {
    const vm = server();
    vm.settings('limit_gib=7\n');
    vm.run('--set-used', '21');
    assert.equal(vm.run('--remove').status, 0);
    assert.deepEqual(vm.rules(), []);
    assert.deepEqual([existsSync(vm.file('state/usage.json')), vm.over()], [false, false]);
    assert.ok(existsSync(vm.file('state')) && existsSync(vm.file('control/settings')));
  });

  it('stops looping once the script is updated, so the service starts the new one', () => {
    const vm = server();
    const copy = join(vm.home, 'traffic.sh');
    copyFileSync(SCRIPT, copy);
    utimesSync(copy, new Date('2026-01-01'), new Date('2026-01-01'));
    writeFileSync(join(vm.stubs, 'sleep'), `#!/bin/sh\necho x >>"$STUBS/slept"\n[ "$(wc -l <"$STUBS/slept")" -lt 3 ] || touch "${copy}"\n`);
    chmodSync(join(vm.stubs, 'sleep'), 0o755);
    const result = spawnSync('bash', [copy, '--loop'], { env: vm.env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(result.status, 0);
    assert.equal(readFileSync(join(vm.stubs, 'slept'), 'utf8'), 'x\nx\nx\n');
    assert.equal(vm.usage().over, false);
  });
});
