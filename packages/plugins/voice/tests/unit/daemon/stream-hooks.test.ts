import { describe, expect, test } from 'bun:test';
import { cap } from '@ferretry/core-gate/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { dispatchDictate, startDictate } from '../../../daemon/lib/stream/dictate.ts';
import { dropKept, keepTurn, keptRoutes, sendKept } from '../../../daemon/lib/stream/kept.ts';
import manifest from '../../../manifest.ts';

const declaredRoutes = (): readonly { key: string; caller?: string; noStore?: boolean; capability?: unknown }[] =>
  (manifest.actions?.routes ?? []) as never;

/** V-0 lays the seams later PRs fill: nothing here is on a live path, and each hook says which PR builds it. */
describe('the kept-words seam (V-5)', () => {
  test('every hook throws "not built: V-5"', () => {
    expect(() => keepTurn('s1', 1, 'words')).toThrow('not built: V-5');
    expect(() => sendKept(1)).toThrow('not built: V-5');
    expect(() => dropKept(1)).toThrow('not built: V-5');
  });

  test('the two routes the manifest declares answer 501 and nothing else', async () => {
    const declared = declaredRoutes().map(route => route.key);
    for (const key of Object.keys(keptRoutes)) expect(declared).toContain(key);
    for (const handler of Object.values(keptRoutes)) {
      const answer = Promise.resolve().then(() => handler({} as never));
      await expect(answer).rejects.toBeInstanceOf(ApiError);
      await expect(answer).rejects.toMatchObject({ status: 501, message: 'not built: V-5' });
    }
  });

  test("the routes are a person's, behind voice.use, and never cached", () => {
    for (const verb of ['send', 'drop']) {
      const route = declaredRoutes().find(r => r.key === `POST /v1/voice/kept/:turn/${verb}`);
      expect(route?.caller).toBe('person');
      expect(route?.noStore).toBe(true);
      expect(route?.capability).toEqual(cap('voice', 'use'));
    }
  });
});

describe('the machine-dictation seam (V-6a)', () => {
  test('the hook throws "not built: V-6a"', () => {
    expect(() => startDictate()).toThrow('not built: V-6a');
  });

  test('the dispatch point calls it only for a v2 dictate start', () => {
    const base = { t: 'start', v: 2, codec: 'opus', class: 'clean' };
    expect(() => dispatchDictate({ ...base, purpose: 'dictate' })).toThrow('not built: V-6a');
    expect(dispatchDictate({ ...base, purpose: 'test' })).toBe(false);
    expect(dispatchDictate({ t: 'start', v: 1, purpose: 'test' })).toBe(false);
    expect(dispatchDictate('nonsense')).toBe(false);
  });
});
