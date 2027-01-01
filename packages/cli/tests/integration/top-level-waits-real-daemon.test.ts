import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { ASKER, HELPER, MODELS, OTHER, topLevelWorld } from './support/top-level-world.ts';

/**
 * A question for a top-level ferret that waits (docs/pack-mode.md), through the real `fy` on a real daemon: what it asks for changes, or the ferret that
 * asked ends. The daemon looks at its waiting questions every three seconds here, not every thirty. The rest is in `top-level-start-real-daemon.test.ts`.
 */
setDefaultTimeout(240_000);

const world = topLevelWorld({ preload: join(import.meta.dir, 'support/quick-held-calls-preload.ts') });
const { fleet, open, press, asks, one } = world;

describe('a ferret asks for a top-level ferret', () => {
  it('a model that was changed under a card that waits: Start runs nothing, and the next card names the new one', async () => {
    expect((await asks(ASKER.id, 'Paint the wall.')).code).toBe(0);
    const old = await one(ASKER.id);
    expect(old.text).toContain('Model: claude-opus-5-5');
    const put = await world.daemon.call('PUT', '/v1/config/file', {
      path: 'model-sets/set-a.yaml',
      text: MODELS('claude-sonnet-5-5'),
    });
    expect(put.status, put.text).toBe(200);
    // Another ferret's card reads the same place: once it says the new one, the change is there.
    const until = Date.now() + 60_000;
    let seen = '';
    for (let round = 0; !seen.includes('Model: claude-sonnet-5-5') && Date.now() < until; round += 1) {
      expect((await asks(HELPER.id, `Paint the step, ${String(round)}.`)).code).toBe(0);
      seen = (await one(HELPER.id)).text;
    }
    expect(seen).toContain('Model: claude-sonnet-5-5');
    await press(HELPER.id, (await one(HELPER.id)).id, 'Not now');
    const before = await fleet();
    const answer = await press(ASKER.id, old.id, 'Start');
    expect(answer.text).toContain('was changed since this was asked');
    expect(await fleet()).toHaveLength(before.length);
    const gone = Date.now() + 30_000;
    while ((await open(ASKER.id)).length > 0 && Date.now() < gone) await Bun.sleep(250);
    expect(await open(ASKER.id)).toEqual([]);
  });

  it('a ferret that has ended takes its question with it', async () => {
    expect((await asks(OTHER.id, 'Paint the door.')).code).toBe(0);
    await one(OTHER.id);
    expect((await world.daemon.call('POST', `/v1/ferrets/${OTHER.id}/stop`, {})).status).toBe(200);
    const until = Date.now() + 90_000;
    while ((await open(OTHER.id)).length > 0 && Date.now() < until) await Bun.sleep(1_000);
    expect(await open(OTHER.id)).toEqual([]);
  });
});
