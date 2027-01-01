import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createApp, createAuth } from '../../src/compose.ts';
import { emptyDatabase } from '#infrastructure/json-store/schema.ts';
import { Store } from '#infrastructure/json-store/store.ts';
import { FileTrafficControl, FileTrafficMonitor } from '#infrastructure/traffic/traffic-files.ts';
import { expect } from './support/expect.ts';
import request from './support/request.ts';

const GIB = 1024 ** 3;
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boards-traffic-app-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function publish(over: boolean) {
  fs.writeFileSync(
    path.join(dir, 'traffic/state/usage.json'),
    JSON.stringify({ month: '2027-01', usedBytes: over ? 21 * GIB : GIB, limitBytes: 20 * GIB, over, checkedAt: new Date().toISOString() }),
  );
}

async function build() {
  fs.mkdirSync(path.join(dir, 'traffic/state'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'traffic/control'), { recursive: true });
  publish(false);
  const store = new Store(path.join(dir, 'data'), () => emptyDatabase());
  const monitor = new FileTrafficMonitor(path.join(dir, 'traffic'));
  const app = createApp({ store, auth: createAuth(store), security: false, traffic: { monitor, control: new FileTrafficControl(path.join(dir, 'traffic')) } });
  const addMember = async (name: string, isAdmin: boolean) => {
    const id = (await request(app).post('/api/members').send({ name, username: name.toLowerCase() })).body.result.id as string;
    await request(app).patch(`/api/auth/accounts/${id}`).send({ isAdmin });
    await request(app).post(`/api/auth/accounts/${id}/password`).send({ password: 'correct horse', mustChange: false });
    return id;
  };
  const ada = await addMember('Ada', true);
  await addMember('Bo', false);
  const token = (await request(app).post('/api/auth/tokens').send({ name: 'ci', memberId: ada, scope: 'write' })).body.token as string;
  const signInOn = () => request(app).put('/api/auth/settings').send({ enabled: true });
  const signIn = async (username: string) => {
    const agent = request.agent(app);
    expect((await agent.post('/api/auth/login').send({ username, password: 'correct horse' })).status).toBe(200);
    return agent;
  };
  const settings = () => fs.readFileSync(path.join(dir, 'traffic/control/settings'), 'utf8');
  return { app, monitor, token, signInOn, signIn, settings };
}

describe('the monthly traffic limit over HTTP', () => {
  it('lets a signed-in administrator see it, change it and lift it', async () => {
    const { monitor, signInOn, signIn, settings } = await build();
    await signInOn();
    const ada = await signIn('ada');
    const shown = await ada.get('/api/traffic');
    expect(shown.status).toBe(200);
    expect([shown.body.counting, shown.body.limitGib, shown.body.stale, shown.body.usage.over]).toEqual([true, 20, false, false]);
    expect((await ada.post('/api/traffic/lift')).status).toBe(409);

    const changed = await ada.put('/api/traffic/limit').send({ limitGib: 25 });
    expect([changed.status, changed.body.limitGib]).toEqual([200, 25]);
    expect(settings()).toBe('limit_gib=25\n');
    for (const limitGib of [0, 501, 2.5, '5']) expect((await ada.put('/api/traffic/limit').send({ limitGib })).status).toBe(400);

    publish(true);
    monitor.refresh();
    expect((await ada.post('/api/traffic/lift')).status).toBe(200);
    expect(settings()).toBe(`limit_gib=25\nlifted_month=2027-01\nlifted_at=${21 * GIB}\n`);
  });

  it('keeps everyone else out of the settings', async () => {
    const { app, token, signInOn, signIn } = await build();
    // With sign-in off there are no administrators, and tokens never are.
    expect((await request(app).get('/api/traffic')).status).toBe(403);
    expect((await request(app).put('/api/traffic/limit').send({ limitGib: 5 })).status).toBe(403);
    await signInOn();
    const bo = await signIn('bo');
    for (const res of [await bo.get('/api/traffic'), await bo.put('/api/traffic/limit').send({ limitGib: 5 }), await bo.post('/api/traffic/lift')]) expect(res.status).toBe(403);
    const byToken = await request(app).get('/api/traffic').set('Authorization', `Bearer ${token}`);
    expect([byToken.status, byToken.body.error]).toEqual([403, "API tokens can't be used to administer the project"]);
    expect((await request(app).get('/api/traffic')).status).toBe(401);
  });

  it('past the limit lets in only signed-in administrators', async () => {
    const { app, monitor, token, signInOn, signIn } = await build();
    await signInOn();
    const bo = await signIn('bo');
    publish(true);
    monitor.refresh();

    expect((await bo.get('/api/bootstrap')).status).toBe(503);
    const byToken = await request(app).get('/api/bootstrap').set('Authorization', `Bearer ${token}`);
    expect([byToken.status, byToken.body.code]).toEqual([503, 'traffic_limit']);
    expect(byToken.body.error).toContain('API tokens are refused');
    expect((await request(app).get('/api/health')).status).toBe(200);
    const ada = await signIn('ada');
    expect((await ada.get('/api/bootstrap')).status).toBe(200);
    expect((await ada.get('/api/traffic')).body.usage.over).toBe(true);
  });

  it('counts nothing when the server is not set up for it', async () => {
    const store = new Store(path.join(dir, 'data'), () => emptyDatabase());
    const app = createApp({ store, auth: createAuth(store), security: false });
    const id = (await request(app).post('/api/members').send({ name: 'Ada', username: 'ada' })).body.result.id as string;
    await request(app).patch(`/api/auth/accounts/${id}`).send({ isAdmin: true });
    await request(app).post(`/api/auth/accounts/${id}/password`).send({ password: 'correct horse', mustChange: false });
    await request(app).put('/api/auth/settings').send({ enabled: true });
    const ada = request.agent(app);
    await ada.post('/api/auth/login').send({ username: 'ada', password: 'correct horse' });
    const shown = await ada.get('/api/traffic');
    expect([shown.status, shown.body.counting, shown.body.usage]).toEqual([200, false, null]);
    expect((await ada.put('/api/traffic/limit').send({ limitGib: 5 })).status).toBe(409);
  });
});
