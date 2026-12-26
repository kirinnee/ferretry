import { describe, expect, it } from 'bun:test';
import {
  readWalkedSteps,
  rememberWalkedSteps,
  renewWalkedSteps,
  WALKED_STEPS_KEY,
  WALKED_STEPS_TTL_MS,
  type WalkedStorage,
} from '../../src/index.ts';

const memory = (initial: Record<string, string> = {}): WalkedStorage & { readonly held: Map<string, string> } => {
  const held = new Map(Object.entries(initial));
  return {
    held,
    getItem: key => held.get(key) ?? null,
    setItem: (key, value) => void held.set(key, value),
    removeItem: key => void held.delete(key),
  };
};

const NOW = 1_800_000_000_000;

describe('the steps walked in the /start stepper', () => {
  it('are remembered as labels and READ, never taken: a reload or a sign-in inside the setup keeps them', () => {
    const storage = memory();
    rememberWalkedSteps(storage, ['Computer', 'Install', 'Pair'], NOW);
    expect(readWalkedSteps(storage, NOW + 1000)).toEqual(['Computer', 'Install', 'Pair']);
    expect(readWalkedSteps(storage, NOW + 5 * 60_000)).toEqual(['Computer', 'Install', 'Pair']);
    expect(storage.held.has(WALKED_STEPS_KEY)).toBe(true);
  });

  it('are ignored after ten minutes (a setup opened an hour later looks as it always did), and a clock that went back reads nothing', () => {
    const storage = memory();
    rememberWalkedSteps(storage, ['Computer', 'Pair'], NOW);
    expect(readWalkedSteps(storage, NOW + WALKED_STEPS_TTL_MS)).toEqual(['Computer', 'Pair']);
    expect(readWalkedSteps(storage, NOW + WALKED_STEPS_TTL_MS + 1)).toEqual([]);
    expect(readWalkedSteps(storage, NOW + 60 * 60_000)).toEqual([]);
    expect(readWalkedSteps(storage, NOW - 1)).toEqual([]);
  });

  it('are renewed each time a page of the setup is shown, so the ten minutes count only while no setup is open', () => {
    const storage = memory();
    rememberWalkedSteps(storage, ['Computer', 'Install', 'Pair'], NOW);
    // a setup open for 25 minutes, a page shown every 8: still counted
    for (let minute = 8; minute <= 24; minute += 8) renewWalkedSteps(storage, NOW + minute * 60_000);
    expect(readWalkedSteps(storage, NOW + 25 * 60_000)).toEqual(['Computer', 'Install', 'Pair']);
    // then idle for 11 minutes: plain, and renewing then does not bring them back
    expect(readWalkedSteps(storage, NOW + 25 * 60_000 + 11 * 60_000)).toEqual([]);
    renewWalkedSteps(storage, NOW + 25 * 60_000 + 11 * 60_000);
    expect(readWalkedSteps(storage, NOW + 25 * 60_000 + 11 * 60_000)).toEqual([]);
    const empty = memory();
    renewWalkedSteps(empty, NOW);
    renewWalkedSteps(undefined, NOW);
    expect(empty.held.size).toBe(0);
  });

  it('hold labels and the time only: nothing else is written, and an empty walk writes nothing', () => {
    const storage = memory();
    rememberWalkedSteps(storage, [], NOW);
    expect(storage.held.size).toBe(0);
    rememberWalkedSteps(storage, ['Computer', 'Pair'], NOW);
    expect(JSON.parse(storage.held.get(WALKED_STEPS_KEY) ?? '')).toEqual({
      v: 1,
      at: NOW,
      labels: ['Computer', 'Pair'],
    });
  });

  it('read a foreign, damaged or over-long value as nothing, never as an error', () => {
    for (const raw of [
      'not json',
      '{"v":2,"at":1800000000000,"labels":["x"]}',
      '{"v":1,"at":1800000000000,"labels":"x"}',
      '{"v":1,"labels":["x"]}',
      '[]',
      'null',
    ])
      expect(readWalkedSteps(memory({ [WALKED_STEPS_KEY]: raw }), NOW)).toEqual([]);
    expect(
      readWalkedSteps(
        memory({ [WALKED_STEPS_KEY]: JSON.stringify({ v: 1, at: NOW, labels: ['ok', 3, '', 'x'.repeat(40)] }) }),
        NOW,
      ),
    ).toEqual(['ok']);
  });

  it('are nothing where storage is missing or throws', () => {
    const broken: WalkedStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('full');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    expect(() => rememberWalkedSteps(broken, ['Pair'], NOW)).not.toThrow();
    expect(readWalkedSteps(broken, NOW)).toEqual([]);
    expect(readWalkedSteps(undefined, NOW)).toEqual([]);
  });
});
