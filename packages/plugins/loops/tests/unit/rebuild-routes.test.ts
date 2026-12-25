import { describe, expect, test } from 'bun:test';
import { world } from '../support/world.ts';

describe('the rebuild loop’s answer routes, over the daemon half as it is wired', () => {
  test('say the loop is not on while no engine is wired, and refuse a bad body before that', async () => {
    const w = await world();
    const bodies = { weigh: {}, checkpoint: { answer: 'go-on', why: 'fine' }, redesign: { answer: 'keep', why: 'fine' } };
    expect((await w.host.request('POST', '/v1/rounds/F12/weigh', { body: bodies.weigh })).status).toBe(400);
    for (const route of ['checkpoint', 'redesign'] as const) {
      const answer = await w.host.request('POST', `/v1/rounds/F12/${route}`, { body: bodies[route] });
      expect(answer.status).toBe(404);
    }
    expect((await w.host.request('POST', '/v1/rounds/F12/checkpoint', { body: { answer: 'maybe', why: 'x' } })).status).toBe(400);
    await w.host.stop();
  });
});
