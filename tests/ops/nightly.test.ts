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
  // The server's global IPv6 addresses, none unless a test sets them; never this machine's.
  program(join(stubs, 'ip'), '#!/bin/sh\ncat "$STUBS/ipv6" 2>/dev/null || true\n');
  const env = {
    PATH: `${stubs}:${process.env['PATH'] ?? ''}`, HOME: home, STUBS: stubs, DOMAIN: 'example.test',
    MIN_FREE_MB: '0', REFRESH_WEEKDAY: '0', HC_PING_KEY: 'test-key', NUNNER_TRAFFIC_DIR: join(home, 'traffic'),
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
  // What deploy/ops/traffic.sh would have published, last counted `minutesAgo`.
  const traffic = (usedGib: number, over: boolean, minutesAgo = 0) => {
    mkdirSync(join(home, 'traffic/state'), { recursive: true });
    const checkedAt = new Date(Date.now() - minutesAgo * 60_000).toISOString().replace(/\.\d+Z$/, 'Z');
    writeFileSync(join(home, 'traffic/state/usage.json'),
      `{"month":"2027-01","usedBytes":${usedGib * 1024 ** 3},"limitBytes":${20 * 1024 ** 3},"over":${over},"checkedAt":"${checkedAt}"}\n`);
  };
  return {
    traffic,
    ipv6: (address: string) => { writeFileSync(join(stubs, 'ipv6'), `2: ens4    inet6 ${address} scope global\n`); },
    merge,
    change,
    source,
    // The healthchecks.io pings so far, as the check's name, with /fail when it reports down.
    pings: () => lines('curl.log').flatMap((line) => {
      const ping = /hc-ping\.com\/test-key\/(.*)\?create=1/.exec(line);
      return ping ? [ping[1]] : [];
    }),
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
    lastWatch: () => readFileSync(join(home, '.local/state/nunner-ops/last-watch.txt'), 'utf8'),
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
      // The watch asks with git ls-remote first, and says nothing the first time that fails.
      assert.equal(await vm.runOnTerminal('--watch'), '');
      assert.equal(vm.head('bc-roads'), old);
    } finally {
      github.closeAllConnections();
      github.close();
    }
  });

  const NOWHERE = '/nowhere/bc-roads.git';
  // A server whose BC roads repository has been unreadable for `checks` checks.
  const unreadable = (checks: number) => {
    const vm = server(['agile-development-operations', 'bc-roads']);
    vm.setOrigin('bc-roads', NOWHERE);
    for (let i = 0; i < checks; i += 1) vm.run('--watch');
    return vm;
  };

  it('reports a repository it cannot read at the third check in a row, once', () => {
    const vm = unreadable(0);
    assert.equal(vm.run('--watch'), '');
    assert.equal(vm.run('--watch'), '');
    assert.deepEqual(vm.pings(), []);
    const out = vm.run('--watch');
    assert.match(out, /- roads: can't read its repository on GitHub \(3 checks in a row/);
    assert.match(out, /so it isn't updated: .*\/nowhere\/bc-roads\.git/);
    assert.match(vm.lastWatch(), /3 checks in a row/);
    assert.deepEqual(vm.pings(), ['nunner-updates/fail']);
    assert.equal(vm.run('--watch'), '');
    assert.deepEqual(vm.pings(), ['nunner-updates/fail']);
  });

  it('keeps the updates check down when another app is updated meanwhile', () => {
    const vm = unreadable(3);
    vm.merge('agile-development-operations');
    const out = vm.run('--watch');
    assert.match(out, /- boards: updated .* healthy/);
    assert.match(out, /- roads: still can't read its repository on GitHub/);
    assert.deepEqual(vm.pings(), ['nunner-updates/fail', 'nunner-updates/fail']);
  });

  it('says when the repository can be read again, and updates from it', () => {
    const vm = unreadable(3);
    const sha = vm.merge('bc-roads');
    vm.setOrigin('bc-roads', vm.source('bc-roads'));
    const out = vm.run('--watch');
    assert.match(out, /- roads: its repository can be read again/);
    assert.match(out, /- roads: updated .* healthy/);
    assert.equal(vm.head('bc-roads'), sha);
    assert.deepEqual(vm.pings(), ['nunner-updates/fail', 'nunner-updates']);
  });

  it('reports a recovery with nothing to update', () => {
    const vm = unreadable(3);
    vm.setOrigin('bc-roads', vm.source('bc-roads'));
    assert.match(vm.run('--watch'), /- roads: its repository can be read again/);
    assert.deepEqual(vm.pings(), ['nunner-updates/fail', 'nunner-updates']);
    assert.equal(vm.run('--watch'), '');
  });

  it('counts only failed checks in a row', () => {
    const vm = unreadable(2);
    vm.setOrigin('bc-roads', vm.source('bc-roads'));
    assert.equal(vm.run('--watch'), '');
    vm.setOrigin('bc-roads', NOWHERE);
    assert.equal(vm.run('--watch'), '');
    assert.equal(vm.run('--watch'), '');
    assert.deepEqual(vm.pings(), []);
  });

  it('leaves a password in the repository address out of what it reports', async () => {
    const vm = server(['agile-development-operations', 'bc-roads']);
    const github = createServer((_request, response) => { response.writeHead(404).end(); });
    await new Promise<void>((resolve) => { github.listen(0, '127.0.0.1', resolve); });
    try {
      const address = github.address();
      assert.ok(address && typeof address === 'object');
      vm.setOrigin('bc-roads', `http://user:secret@127.0.0.1:${address.port}/bc-roads.git`);
      let out = '';
      for (let i = 0; i < 3; i += 1) out += await vm.runOnTerminal('--watch');
      out += await vm.runOnTerminal();
      assert.match(out, /- roads: can't read its repository on GitHub/);
      assert.match(out, /- roads: couldn't fetch from GitHub; not updated: .*127\.0\.0\.1/);
      assert.doesNotMatch(out + vm.lastWatch() + vm.curl().join('\n'), /secret/);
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

  it('updates BC roads as usual past the traffic limit', () => {
    const vm = server(['agile-development-operations', 'bc-roads']);
    vm.traffic(21, true);
    const sha = vm.merge('bc-roads');
    const out = vm.run('--watch');
    assert.match(out, /- roads: updated .* healthy/);
    assert.doesNotMatch(out, /rolled back/);
    assert.equal(vm.head('bc-roads'), sha);
  });

  it('keeps /api/health answering on BC roads past the traffic limit', () => {
    const caddyfile = readFileSync(fileURLToPath(new URL('../../deploy/Caddyfile', import.meta.url)), 'utf8');
    const roads = caddyfile.slice(caddyfile.indexOf('roads.{$DOMAIN} {'));
    assert.match(roads, /@trafficOver \{\s+file \{\s+root \/traffic\s+try_files \/over\s+\}\s+not path \/api\/health\s+\}\s+respond @trafficOver .* 503/);
  });

  it('reports the traffic counted this month', () => {
    const vm = server(['agile-development-operations']);
    vm.traffic(3.2, false);
    const out = vm.run();
    assert.match(out, /- traffic: 3\.2 of 20 GiB this month\n/);
    vm.traffic(21, true);
    assert.match(vm.run(), /- traffic: 21\.0 of 20 GiB this month, only administrators are let in/);
  });

  it('reports traffic counting that has stopped or was never set up', () => {
    const vm = server(['agile-development-operations']);
    assert.match(vm.run(), /NEEDS YOU: traffic: nothing is counted yet; run deploy\/ops\/install\.sh/);
    vm.traffic(3, false, 11);
    assert.match(vm.run(), /PROBLEM: traffic: not counted since /);
  });

  it('asks for you when the server has a public IPv6 address, which is not counted', () => {
    const vm = server(['agile-development-operations']);
    const warning = /NEEDS YOU: traffic: this server has a public IPv6 address, .*isn't counted/;
    vm.traffic(3.2, false);
    assert.doesNotMatch(vm.run(), /IPv6/);
    vm.ipv6('fd00:dead:beef::1/64');
    assert.doesNotMatch(vm.run(), /IPv6/);
    vm.ipv6('2600:1900:4000:1::1/128');
    const out = vm.run();
    assert.match(out, warning);
    assert.match(out, /- traffic: 3\.2 of 20 GiB this month\n/);
    vm.traffic(3, false, 11);
    const stopped = vm.run();
    assert.match(stopped, warning);
    assert.match(stopped, /PROBLEM: traffic: not counted since /);
  });

  it('leaves BC roads out when it is not on the server', () => {
    const vm = server(['agile-development-operations']);
    assert.doesNotMatch(vm.run(), /roads/);
  });
});
