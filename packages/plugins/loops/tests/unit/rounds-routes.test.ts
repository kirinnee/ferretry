import { describe, expect, test } from 'bun:test';
import { CONFIG } from '../support/rounds-rig.ts';
import { world } from '../support/world.ts';

const BODY = { folder: '/work/lead', runtimes: CONFIG.runtimes };

describe('the round runner routes, over the daemon half as it is wired', () => {
  test('a task with no rounds is a 404, and a bad id or body is a 400 before anything is read', async () => {
    const w = await world();
    expect((await w.host.request('GET', '/v1/rounds/F12/run', {})).status).toBe(404);
    expect((await w.host.request('GET', '/v1/rounds/nope/run', {})).status).toBe(400);
    expect(
      (
        await w.host.request('POST', '/v1/rounds/F12/start', {
          body: { folder: 'relative', runtimes: CONFIG.runtimes },
        })
      ).status,
    ).toBe(400);
    expect((await w.host.request('POST', '/v1/rounds/F12/start', { body: { ...BODY, extra: true } })).status).toBe(400);
    await w.host.stop();
  });

  test('with the Board off a start is a 503 that says so, never a stored run', async () => {
    const w = await world();
    const answer = await w.host.request('POST', '/v1/rounds/F12/start', { body: { ...BODY, lead: 'fy-lead' } });
    expect(answer.status).toBe(503);
    expect(w.db.rows('SELECT task FROM round_runs')).toEqual([]);
    await w.host.stop();
  });

  test('a stop of a task with no run is a 404; the owner reads a run the daemon wrote', async () => {
    const w = await world();
    expect((await w.host.request('POST', '/v1/rounds/F12/stop', { body: {} })).status).toBe(404);
    w.db.exec(
      "INSERT INTO round_runs (task, project, lead, state, reason, config, started_at) VALUES ('F12', 'unfiled', 'fy-lead', 'active', NULL, ?, 1)",
      [JSON.stringify(CONFIG)],
    );
    const read = await w.host.request('GET', '/v1/rounds/F12/run', {});
    expect(read.status).toBe(200);
    expect(read.json<{ state: string; lead: string }>()).toMatchObject({ state: 'active', lead: 'fy-lead' });
    await w.host.stop();
  });

  test('a ferret that is not the run’s lead may not stop it', async () => {
    const w = await world();
    w.db.exec(
      "INSERT INTO round_runs (task, project, lead, state, reason, config, started_at) VALUES ('F12', 'unfiled', 'fy-lead', 'active', NULL, ?, 1)",
      [JSON.stringify(CONFIG)],
    );
    w.as(w.other);
    expect((await w.host.request('POST', '/v1/rounds/F12/stop', { body: {} })).status).toBe(403);
    await w.host.stop();
  });
});
