import { describe, expect, test } from 'bun:test';
import { world } from '../support/world.ts';

const ROUTES = {
  weigh: { good: { sha: 'a'.repeat(40), places: [], earlier: [], keep: [] }, bad: { sha: 'short' } },
  checkpoint: { good: { answer: 'go-on', why: 'fine' }, bad: { answer: 'maybe', why: 'x' } },
  redesign: { good: { answer: 'keep', why: 'fine' }, bad: { answer: 'new', why: 'no page' } },
} as const;

describe('the rebuild loop’s answer routes, over the daemon half as it is wired', () => {
  test('refuse a wrong body with 400 and a caller that holds no seat with 403, on every route', async () => {
    const w = await world();
    for (const [route, body] of Object.entries(ROUTES)) {
      const url = `/v1/rounds/F12/${route}`;
      expect((await w.host.request('POST', url, { body: body.bad })).status, `${route} wrong body`).toBe(400);
      expect((await w.host.request('POST', url, { body: body.good })).status, `${route} no seat`).toBe(403);
    }
    await w.host.stop();
  });
});
