import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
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
"compose restart caddy")
  # A broken Caddyfile takes the sites down once Caddy reads it.
  if grep -q broken deploy/Caddyfile; then touch "$STUBS/site-down"; else rm -f "$STUBS/site-down"; fi ;;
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
  program(join(stubs, 'curl'), `#!/bin/sh
echo "$*" >>"$STUBS/curl.log"
case "$*" in *"/api/health") [ ! -f "$STUBS/site-down" ] || exit 22 ;; esac
`);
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
  const change = (app: string, file: string, text: string) => {
    writeFileSync(join(source(app), file), text);
    git(source(app), 'add', file);
    return merge(app);
  };
  for (const app of apps) {
    mkdirSync(source(app), { recursive: true });
    git(source(app), 'init', '-q', '-b', 'main');
    if (app !== 'bc-roads') {
      const name = app === 'pokemon-card-organizer' ? 'binder' : 'boards';
      mkdirSync(join(source(app), 'deploy'));
      program(join(source(app), 'deploy/backup.sh'),
        `#!/bin/sh\nmkdir -p "$HOME/${name}-backups" && echo data | gzip >"$HOME/${name}-backups/${name}-1.tar.gz"\n`);
      if (name === 'boards') writeFileSync(join(source(app), 'deploy/Caddyfile'), 'good\n');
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
    change,
    head: (app: string) => git(folder(app), 'rev-parse', 'HEAD'),
    unhealthy: (service: string) => { writeFileSync(join(stubs, `unhealthy-id-${service}`), ''); },
    run: (...args: string[]) => spawnSync('bash', [SCRIPT, ...args], { env, encoding: 'utf8' }).stdout,
    // Runs the script on a terminal (util-linux `script`), where git would stop and wait for a
    // password, without blocking this process, so that a server in the test can answer it.
    runOnTerminal: (...args: string[]) => new Promise<string>((resolve, reject) => {
      const child = spawn('script', ['-qec', ['bash', SCRIPT, ...args].map((word) => `'${word}'`).join(' '), '/dev/null'], { env });
      let out = '';
      child.stdout.on('data', (chunk) => { out += String(chunk); });
      const deadline = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`still running, waiting for input?\n${out}`));
      }, 20_000);
      child.on('error', reject);
      child.on('close', () => { clearTimeout(deadline); resolve(out.replaceAll('\r', '')); });
    }),
    setOrigin: (app: string, url: string) => { git(folder(app), 'remote', 'set-url', 'origin', url); },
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

  it('does not wait for a password when GitHub asks for one', async () => {
    const vm = server(['agile-development-operations', 'bc-roads']);
    const old = vm.head('bc-roads');
    vm.merge('bc-roads');
    let asked = 0;
    const github = createServer((_request, response) => {
      asked += 1;
      response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="GitHub"' }).end();
    });
    await new Promise<void>((resolve) => { github.listen(0, '127.0.0.1', resolve); });
    try {
      const address = github.address();
      assert.ok(address && typeof address === 'object');
      vm.setOrigin('bc-roads', `http://127.0.0.1:${address.port}/bc-roads.git`);
      assert.match(await vm.runOnTerminal(), /- roads: couldn't fetch from GitHub; not updated/);
      assert.ok(asked > 0);
      // The watch asks with git ls-remote first, and says nothing when that fails.
      assert.equal(await vm.runOnTerminal('--watch'), '');
      assert.equal(vm.head('bc-roads'), old);
    } finally {
      github.closeAllConnections();
      github.close();
    }
  });

  it('restarts Caddy after a change to the Caddyfile', () => {
    const vm = server(['agile-development-operations']);
    const sha = vm.change('agile-development-operations', 'deploy/Caddyfile', 'good, and new\n');
    assert.match(vm.run('--watch'), /- boards: updated .* healthy/);
    assert.equal(vm.head('agile-development-operations'), sha);
    const calls = vm.docker().map((line) => line.split('|')[2]);
    assert.equal(calls.filter((call) => call === 'compose restart caddy').length, 1);
    assert.ok(calls.indexOf('compose restart caddy') > calls.indexOf('compose up -d'));
    assert.ok(!calls.some((call) => call?.includes('caddy reload')));
  });

  it('leaves Caddy running when the Caddyfile did not change', () => {
    const vm = server(['agile-development-operations', 'bc-roads']);
    vm.merge('agile-development-operations');
    vm.merge('bc-roads');
    assert.match(vm.run('--watch'), /- boards: updated .* healthy/);
    assert.ok(!vm.docker().some((line) => line.endsWith('|compose restart caddy')));
  });

  it('rolls back a Caddyfile that stops the site answering', () => {
    const vm = server(['agile-development-operations']);
    const old = vm.head('agile-development-operations');
    const sha = vm.change('agile-development-operations', 'deploy/Caddyfile', 'broken\n');
    assert.match(vm.run('--watch'), /- boards: .* rolled back to/);
    assert.equal(vm.head('agile-development-operations'), old);
    assert.equal(vm.failed('boards'), sha);
    assert.equal(vm.docker().filter((line) => line.endsWith('|compose restart caddy')).length, 2);
    // The site answers again with the old file.
    assert.match(vm.run(), /- boards: https:\/\/example\.test answers/);
  });

  it('leaves BC roads out when it is not on the server', () => {
    const vm = server(['agile-development-operations']);
    assert.doesNotMatch(vm.run(), /roads/);
  });
});
