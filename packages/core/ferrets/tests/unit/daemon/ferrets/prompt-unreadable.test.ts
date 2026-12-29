import { describe, expect, test } from 'bun:test';
import type { FerretPrompt } from '../../../../contract/index.ts';
import { additivesFixture } from './additives-fixture.ts';

/**
 * `FerretsApi.prompt` tells "nothing is asked" from "could not look": a reader that keeps a receipt of a key it pressed (the Warden)
 * must never take a failed read for an empty screen.
 */
describe('FerretsApi.prompt: a failed read is not an empty one', () => {
  test('answers {} when the state was read and nothing is asked', async () => {
    const f = additivesFixture({ promptState: async () => ({}) });
    expect(await f.service.prompt(f.id)).toEqual({});
  });

  test('answers what the state shows when it was read', async () => {
    const shown: FerretPrompt = { turnState: 'needs-input', prompt: 'proceed?' };
    const f = additivesFixture({ promptState: async () => shown });
    expect(await f.service.prompt(f.id)).toEqual(shown);
  });

  test('answers unreadable when the state read throws', async () => {
    const f = additivesFixture({
      promptState: async () => {
        throw new Error('the state file is locked');
      },
    });
    expect(await f.service.prompt(f.id)).toEqual({ unreadable: true });
  });

  test('answers unreadable when nothing is bound to read the state', async () => {
    const f = additivesFixture();
    expect(await f.service.prompt(f.id)).toEqual({ unreadable: true });
  });

  test('an archived ferret has no pane: {} without a look at its state, and undefined once it is deleted', async () => {
    let looked = 0;
    const f = additivesFixture({
      promptState: async () => {
        looked += 1;
        return {};
      },
    });
    const held = f.registry.get(f.id);
    if (held === undefined) throw new Error('the seeded ferret');
    f.registry.put({ ...held, state: 'stopped', mode: 'auto' });
    expect(f.registry.evict(f.id)).toBe(true);
    expect(await f.service.prompt(f.id)).toEqual({});
    f.registry.lineage.setPurge(f.id, 'done');
    expect(await f.service.prompt(f.id)).toBeUndefined();
    expect(looked).toBe(0);
  });

  test('answers undefined for a ferret this daemon does not know', async () => {
    const f = additivesFixture({ empty: true, promptState: async () => ({}) });
    expect(await f.service.prompt(f.id)).toBeUndefined();
  });
});
