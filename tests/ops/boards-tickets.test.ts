import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// Runs the real boards.py against a stub Boards server, to check the line it stops with when it
// can't tell who the token acts as.
const SCRIPT = fileURLToPath(new URL('../../.claude/skills/boards-tickets/boards.py', import.meta.url));
const TOKEN = 'boards_fake-token-for-tests';
const python = spawnSync('python3', ['--version']).status === 0;

let reply: { status: number; body: unknown } = { status: 200, body: {} };
let stub: Server;
let url = '';

before(async () => {
  stub = createServer((req, res) => {
    res.writeHead(reply.status, { 'Content-Type': 'application/json' });
    // A refusal that repeats the path, so a token pasted into BOARDS_URL comes back from the server.
    res.end(JSON.stringify(reply.status === 200 ? reply.body : { error: `not signed in for ${req.url ?? ''}` }));
  });
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  const address = stub.address();
  assert.ok(address !== null && typeof address === 'object');
  url = `http://127.0.0.1:${address.port}`;
});
after(() => { stub.close(); });

function whoami(boardsUrl: string): Promise<{ code: number | string; stderr: string; output: string }> {
  const env = { PATH: process.env['PATH'] ?? '', BOARDS_URL: boardsUrl, BOARDS_TOKEN: TOKEN };
  return new Promise((resolve) => {
    execFile('python3', [SCRIPT, 'whoami'], { env }, (error, stdout, stderr) => {
      resolve({ code: error?.code ?? 0, stderr, output: stdout + stderr });
    });
  });
}

/** Runs whoami with BOARDS_URL as given and with the token pasted into it; returns both error lines. */
async function stops(status: number, body: unknown): Promise<string[]> {
  reply = { status, body };
  const lines: string[] = [];
  for (const boardsUrl of [url, `${url}/${TOKEN}`]) {
    const run = await whoami(boardsUrl);
    assert.equal(run.code, 1);
    assert.equal(run.stderr.trimEnd().split('\n').length, 1, run.stderr);
    assert.ok(!run.output.includes(TOKEN), 'the token was printed');
    lines.push(run.stderr.trimEnd());
  }
  return lines;
}

describe('boards.py whoami when it cannot tell who the token acts as', { skip: !python && 'python3 is not installed' }, () => {
  it('says sign-in is off when the server has it off', async () => {
    for (const line of await stops(200, { enabled: false, user: null })) {
      assert.match(line, /has sign-in off, so it doesn't report who the token acts as/);
    }
  });

  it("says the member wasn't found when sign-in is on", async () => {
    for (const line of await stops(200, { enabled: true, user: null })) {
      assert.match(line, /has sign-in on, but the member BOARDS_TOKEN acts as wasn't found\. Ask a person for a new token\.$/);
      assert.doesNotMatch(line, /sign-in off/);
    }
  });

  it('reports a refused token in one line', async () => {
    for (const line of await stops(401, null)) {
      assert.match(line, /^GET \/api\/auth\/status: HTTP 401 /);
    }
  });
});
