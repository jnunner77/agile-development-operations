import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// Runs the real deploy/ops/nightly.sh with real git repositories in a temporary home folder, and
// stand-ins for docker, curl, openssl and sleep that write down how they were called.
const SCRIPT = fileURLToPath(new URL('../../deploy/ops/nightly.sh', import.meta.url));
const WITH_BOARDS = 'docker-compose.yml:deploy/with-boards.yml';

const DOCKER = `#!/usr/bin/env bash
echo "$(basename "$PWD")|\${COMPOSE_FILE:-}|$*" >>"$STUBS/docker.log"
case "$*" in
"compose ps -q "*) echo "id-\${*: -1}" ;;
*Config.Image*) echo "\${*: -1}" | sed 's/^id-/image-/' ;;
*State.Health*) if [ -f "$STUBS/unhealthy-\${*: -1}" ]; then echo unhealthy; else echo healthy; fi ;;
"image tag image-"*":rollback "*) rm -f "$STUBS/unhealthy-id-\${4#image-}" ;;
esac
exit 0
`;

const temps: string[] = [];
after(() => { for (const dir of temps) rmSync(dir, { recursive: true, force: true }); });

function server(apps: readonly string[]) {
  const home = mkdtempSync(join(tmpdir(), 'nunner-ops-'));
  temps.push(home);
  const stubs = join(home, 'stubs');
  mkdirSync(stubs);
  const program = (path: string, text: string) => { writeFileSync(path, text); chmodSync(path, 0o755); };
  program(join(stubs, 'docker'), DOCKER);
  program(join(stubs, 'curl'), '#!/bin/sh\necho "$*" >>"$STUBS/curl.log"\n');
  program(join(stubs, 'openssl'), '#!/bin/sh\ncat >/dev/null\necho "notAfter=Jan  1 00:00:00 2099 GMT"\n');
  program(join(stubs, 'sleep'), '#!/bin/sh\n');
  const env = {
    PATH: `${stubs}:${process.env['PATH'] ?? ''}`, HOME: home, STUBS: stubs, DOMAIN: 'example.test',
    MIN_FREE_MB: '0', REFRESH_WEEKDAY: '0',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.test',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.test',
  };
  const git = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-C', dir, ...args], { env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const source = (app: string) => join(home, 'github', app);
  const folder = (app: string) => join(home, app);
  const merge = (app: string) => {
    git(source(app), 'commit', '-q', '--allow-empty', '-m', `Change ${app}`);
    return git(source(app), 'rev-parse', 'HEAD');
  };
  for (const app of apps) {
    mkdirSync(source(app), { recursive: true });
    git(source(app), 'init', '-q', '-b', 'main');
    if (app !== 'bc-roads') {
      const name = app === 'pokemon-card-organizer' ? 'binder' : 'boards';
      mkdirSync(join(source(app), 'deploy'));
      program(join(source(app), 'deploy/backup.sh'),
        `#!/bin/sh\nmkdir -p "$HOME/${name}-backups" && echo data | gzip >"$HOME/${name}-backups/${name}-1.tar.gz"\n`);
      git(source(app), 'add', '.');
    }
    merge(app);
    git(home, 'clone', '-q', source(app), folder(app));
  }
  const lines = (file: string) => {
    const path = join(stubs, file);
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : [];
  };
  return {
    merge,
    head: (app: string) => git(folder(app), 'rev-parse', 'HEAD'),
    unhealthy: (service: string) => { writeFileSync(join(stubs, `unhealthy-id-${service}`), ''); },
    run: (...args: string[]) => spawnSync('bash', [SCRIPT, ...args], { env, encoding: 'utf8' }).stdout,
    docker: () => lines('docker.log'),
    curl: () => lines('curl.log'),
    failed: (name: string) => {
      const path = join(home, '.local/state/nunner-ops', `failed-${name}`);
      return existsSync(path) ? readFileSync(path, 'utf8').trim() : '';
    },
  };
}

describe('deploy/ops/nightly.sh', { skip: process.platform !== 'linux' && 'needs Linux' }, () => {
  it('puts a merge to BC roads live, on Boards\' network', () => {
    const vm = server(['agile-development-operations', 'bc-roads']);
    const sha = vm.merge('bc-roads');
    const out = vm.run('--watch');
    assert.equal(vm.head('bc-roads'), sha);
    assert.match(out, /- roads: updated .* healthy/);
    assert.ok(vm.docker().includes(`bc-roads|${WITH_BOARDS}|compose build roads`));
    assert.ok(vm.docker().includes(`bc-roads|${WITH_BOARDS}|compose up -d`));
    assert.ok(vm.curl().some((line) => line.endsWith('https://roads.example.test/api/health')));
  });

  it('keeps the other apps\' compose files as they are', () => {
    const vm = server(['agile-development-operations', 'bc-roads']);
    vm.merge('agile-development-operations');
    vm.merge('bc-roads');
    vm.run();
    assert.ok(vm.docker().includes('agile-development-operations||compose up -d'));
    const elsewhere = vm.docker().filter((line) => !line.startsWith('bc-roads|'));
    assert.ok(elsewhere.every((line) => line.split('|')[1] === ''), elsewhere.join('\n'));
  });

  it('rolls BC roads back when it is not healthy, and does not try that version again', () => {
    const vm = server(['agile-development-operations', 'bc-roads']);
    const old = vm.head('bc-roads');
    const sha = vm.merge('bc-roads');
    vm.unhealthy('roads');
    assert.match(vm.run('--watch'), /- roads: .* rolled back to/);
    assert.equal(vm.head('bc-roads'), old);
    assert.equal(vm.failed('roads'), sha);
    assert.equal(vm.docker().filter((line) => line === `bc-roads|${WITH_BOARDS}|compose up -d`).length, 2);
    assert.equal(vm.run('--watch'), '');
  });

  it('checks BC roads every night, with nothing to back up', () => {
    const vm = server(['agile-development-operations', 'bc-roads']);
    const out = vm.run();
    assert.match(out, /- boards: backed up to/);
    assert.match(out, /- roads: up to date/);
    assert.match(out, /- roads: https:\/\/roads\.example\.test answers/);
    assert.doesNotMatch(out, /PROBLEM: roads|roads: backed up|roads: the nightly backup/);
  });

  it('leaves BC roads out when it is not on the server', () => {
    const vm = server(['agile-development-operations']);
    assert.doesNotMatch(vm.run(), /roads/);
  });
});
