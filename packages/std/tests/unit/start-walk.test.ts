import { describe, expect, it } from 'bun:test';
import { rememberWalkedSteps, takeWalkedSteps, WALKED_STEPS_KEY, type WalkedStorage } from '../../src/index.ts';

const memory = (initial: Record<string, string> = {}): WalkedStorage & { readonly held: Map<string, string> } => {
  const held = new Map(Object.entries(initial));
  return {
    held,
    getItem: key => held.get(key) ?? null,
    setItem: (key, value) => void held.set(key, value),
    removeItem: key => void held.delete(key),
  };
};

describe('the steps walked in the /start stepper', () => {
  it('are remembered as labels and taken ONCE, then gone', () => {
    const storage = memory();
    rememberWalkedSteps(storage, ['Computer', 'Install', 'Pair']);
    expect(takeWalkedSteps(storage)).toEqual(['Computer', 'Install', 'Pair']);
    expect(storage.held.size).toBe(0);
    expect(takeWalkedSteps(storage)).toEqual([]);
  });

  it('hold labels only: nothing else is written, and an empty walk writes nothing', () => {
    const storage = memory();
    rememberWalkedSteps(storage, []);
    expect(storage.held.size).toBe(0);
    rememberWalkedSteps(storage, ['Computer', 'Pair']);
    expect(JSON.parse(storage.held.get(WALKED_STEPS_KEY) ?? '')).toEqual({ v: 1, labels: ['Computer', 'Pair'] });
  });

  it('read a foreign, damaged or over-long value as nothing, never as an error', () => {
    for (const raw of ['not json', '{"v":2,"labels":["x"]}', '{"v":1,"labels":"x"}', '[]', 'null', '{"v":1}'])
      expect(takeWalkedSteps(memory({ [WALKED_STEPS_KEY]: raw }))).toEqual([]);
    expect(
      takeWalkedSteps(memory({ [WALKED_STEPS_KEY]: JSON.stringify({ v: 1, labels: ['ok', 3, '', 'x'.repeat(40)] }) })),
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
    expect(() => rememberWalkedSteps(broken, ['Pair'])).not.toThrow();
    expect(takeWalkedSteps(broken)).toEqual([]);
    expect(takeWalkedSteps(undefined)).toEqual([]);
  });
});
