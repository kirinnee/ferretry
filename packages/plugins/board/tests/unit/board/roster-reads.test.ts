import { describe, expect, test } from 'bun:test';
import { FerretsLiveness } from '../../../daemon/adapters/ferrets.ts';
import { SqliteFerretFocus } from '../../../daemon/adapters/store/focus-store.ts';

const COUNT = 500;
const ids = Array.from({ length: COUNT }, (_, i) => `f${i}`);
const rows = ids.map(id => ({
  ferret: id,
  task: JSON.stringify({ id: `F${id.slice(1)}` }),
  anchor: null,
  skip_reason: null,
  skip_at: null,
}));

/** The real focus store over a database that counts reads of the focus table. */
const world = () => {
  const counts = { reads: 0 };
  const db = {
    read: async (_sql: string, params: readonly unknown[]) => {
      counts.reads += 1;
      return { ok: true, value: params[0] === '' ? rows : [] };
    },
  } as never;
  const focus = new SqliteFerretFocus(
    db,
    { get: async () => undefined },
    { run: async (_key, work) => await work() },
    { warn: () => undefined },
  );
  const ferrets = {
    list: async () => ids.map(id => ({ id, state: 'idle', stateAt: 'now' })) as never,
    get: async (id: string) => ({ id, state: 'idle', stateAt: 'now' }) as never,
  };
  const liveness = new FerretsLiveness(ferrets as never, focus, { run: async (_key, work) => await work() });
  return { counts, liveness };
};

describe('the board roster', () => {
  test('reads the focus table once for 500 ferrets, not once per ferret', async () => {
    const { counts, liveness } = world();
    const roster = await liveness.roster();
    expect(roster.sessions.size).toBe(COUNT);
    expect(roster.sessions.get('f7')?.focusCard).toEqual({ id: 'F7' });
    // One page of 500 rows and the empty page that ends it: two reads, never one per ferret.
    expect(counts.reads).toBe(2);
  });

  test('settled reads the focus table once for the named ferrets', async () => {
    const { counts, liveness } = world();
    await liveness.settled(ids.slice(0, 100), async fresh => {
      expect(fresh.sessions.size).toBe(100);
    });
    // One page of 500 rows and the empty page that ends it: two reads, never one per ferret.
    expect(counts.reads).toBe(2);
  });
});

describe('what a ferret of the roster waits for', () => {
  test('is the words its summary shows, and nothing when it waits for nothing', async () => {
    const line = 'waits for memory, it is next, starts by itself';
    const all = [
      { id: 'nova', state: 'starting', stateAt: 'now', waiting: { since: 'now', condition: line } },
      { id: 'mara', state: 'idle', stateAt: 'now' },
    ];
    const liveness = new FerretsLiveness(
      { list: async () => all, get: async () => undefined } as never,
      { focusOfAll: async () => new Map() },
      { run: async (_key, work) => await work() },
    );
    const { sessions } = await liveness.roster();
    expect(sessions.get('nova')?.waitsFor).toBe(line);
    expect(sessions.get('mara')).not.toHaveProperty('waitsFor');
    expect(sessions.get('nova')).not.toHaveProperty('word');
  });

  test('its own word is that it waits or works on purpose, while it runs', async () => {
    const waiting = { since: 'now', until: 'then', condition: 'a green build', peerName: 'mara' };
    const all = [
      { id: 'a', state: 'idle', stateAt: 'now', waiting },
      { id: 'b', state: 'working', stateAt: 'now', working: { since: 'now', until: 'then' } },
      { id: 'c', state: 'stopped', stateAt: 'now', waiting },
      { id: 'd', state: 'idle', stateAt: 'now', waiting: { since: 'now' } },
    ];
    const liveness = new FerretsLiveness(
      { list: async () => all, get: async () => undefined } as never,
      { focusOfAll: async () => new Map() },
      { run: async (_key, work) => await work() },
    );
    const { sessions } = await liveness.roster();
    expect(['a', 'b', 'c', 'd'].map(id => sessions.get(id)?.word)).toEqual([
      { does: 'waits', since: 'now', until: 'then', forWhom: 'mara', forWhat: 'a green build' },
      { does: 'works', since: 'now', until: 'then' },
      undefined,
      { does: 'waits', since: 'now' },
    ]);
  });
});
