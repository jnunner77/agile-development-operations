import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { TrafficSettings } from '#domain/traffic/limit.ts';
import { FileTrafficControl, FileTrafficMonitor } from '#infrastructure/traffic/traffic-files.ts';

const temps: string[] = [];
after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

function folder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boards-traffic-'));
  temps.push(dir);
  fs.mkdirSync(path.join(dir, 'state'));
  fs.mkdirSync(path.join(dir, 'control'));
  return dir;
}

const usage = (over: boolean) => ({ month: '2027-01', usedBytes: 5, limitBytes: 10, over, checkedAt: '2027-01-15T12:00:00Z' });
const publish = (dir: string, text: string) => fs.writeFileSync(path.join(dir, 'state/usage.json'), text);

describe('the traffic counter’s files', () => {
  it('let everyone in while there is no file', () => {
    const monitor = new FileTrafficMonitor(folder());
    assert.deepEqual([monitor.usage(), monitor.closed()], [null, false]);
  });

  it('say once when the server goes from open to closed', () => {
    const dir = folder();
    publish(dir, JSON.stringify(usage(false)));
    const monitor = new FileTrafficMonitor(dir);
    let told = 0;
    const stop = monitor.onClosed(() => told++);
    publish(dir, JSON.stringify(usage(true)));
    monitor.refresh();
    monitor.refresh();
    assert.deepEqual([monitor.closed(), told, monitor.usage()], [true, 1, usage(true)]);
    publish(dir, JSON.stringify(usage(false)));
    monitor.refresh();
    stop();
    publish(dir, JSON.stringify(usage(true)));
    monitor.refresh();
    assert.equal(told, 1);
  });

  it('keep the last decision when the file is malformed or unreadable, and open when it is gone', () => {
    const dir = folder();
    publish(dir, JSON.stringify(usage(true)));
    const monitor = new FileTrafficMonitor(dir);
    for (const bad of ['', '{', 'null', '[]', '{"over":false}', JSON.stringify({ ...usage(false), over: 'no' })]) {
      publish(dir, bad);
      monitor.refresh();
      assert.equal(monitor.closed(), true, bad);
    }
    // A folder in its place can't be read.
    fs.rmSync(path.join(dir, 'state/usage.json'));
    fs.mkdirSync(path.join(dir, 'state/usage.json'));
    monitor.refresh();
    assert.equal(monitor.closed(), true);
    fs.rmdirSync(path.join(dir, 'state/usage.json'));
    monitor.refresh();
    assert.deepEqual([monitor.usage(), monitor.closed()], [null, false]);
  });

  it('read and write the settings the script reads', () => {
    const dir = folder();
    const control = new FileTrafficControl(dir);
    assert.deepEqual([control.read().limitGib, control.read().lift], [20, null]);
    control.save(TrafficSettings.of(30, { month: '2027-01', atBytes: 99 }));
    assert.equal(fs.readFileSync(path.join(dir, 'control/settings'), 'utf8'), 'limit_gib=30\nlifted_month=2027-01\nlifted_at=99\n');
    assert.deepEqual([control.read().limitGib, control.read().lift], [30, { month: '2027-01', atBytes: 99 }]);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'control')), ['settings']);
    control.save(TrafficSettings.of(5, null));
    assert.equal(fs.readFileSync(path.join(dir, 'control/settings'), 'utf8'), 'limit_gib=5\n');
    fs.writeFileSync(path.join(dir, 'control/settings'), 'limit_gib=abc\nlifted_at=5\n');
    assert.deepEqual([control.read().limitGib, control.read().lift], [20, null]);
  });
});
