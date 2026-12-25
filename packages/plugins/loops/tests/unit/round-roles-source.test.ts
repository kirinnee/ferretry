import { describe, expect, test } from 'bun:test';
import { UNENDED_ROLES_MAX } from '../../daemon/lib/round-store.ts';
import { runtimesHere } from '../../daemon/lib/rounds/adapters.ts';
import { roundRolesSource } from '../../daemon/lib/rounds/round-roles-source.ts';
import { world } from '../support/world.ts';

const role = (task: string, ferret: string, project = 'P') => ({
  task,
  round: 1,
  ferret,
  role: 'reviewer',
  lead: 'lead',
  startedAt: 1,
  project,
});

test('the runtimes of the machine are read with whether each can launch now, and Runtimes being off is an error, never "none"', async () => {
  const list = async () => [
    { id: 'one', launch: { available: true } },
    { id: 'two', launch: { available: false, reason: 'signed out' } },
  ];
  expect(await runtimesHere(() => ({ list }) as never)).toEqual([
    { name: 'one', usable: true },
    { name: 'two', usable: false },
  ]);
  await runtimesHere(() => undefined).then(
    () => expect.unreachable('Runtimes is off'),
    (error: unknown) => expect(String(error)).toContain('Runtimes is not running'),
  );
});

describe('the round roles Loops gives the board', () => {
  test('answers a {task, ferret, project} row for each role ferret in the roster, and only those', async () => {
    const source = roundRolesSource({
      unendedRoles: async () => [role('F1', 'a'), role('F1', 'b', 'Q'), role('F2', 'gone')] as never,
    });
    expect(await source.liveRoles(new Set(['a', 'b']))).toEqual([
      { task: 'F1', ferret: 'a', project: 'P' },
      { task: 'F1', ferret: 'b', project: 'Q' },
    ]);
  });

  test('throws when the list is full: part of an answer is no answer', async () => {
    const full = Array.from({ length: UNENDED_ROLES_MAX }, (_, i) => role('F1', `f${i}`));
    const source = roundRolesSource({ unendedRoles: async () => full as never });
    await expect(source.liveRoles(new Set(['f0']))).rejects.toThrow('full');
  });

  const here = (...names: readonly string[]) => names.map(name => ({ name, usable: true }));
  test('says one runtime is all there is only when it was read, and nothing when nobody gave it the runtimes', async () => {
    const rounds = { unendedRoles: async () => [] as never };
    const asked = async (names: readonly string[]) =>
      await roundRolesSource(rounds, async () => here(...names)).oneRuntime?.();
    expect(await asked([])).toBe(true);
    expect(await asked(['claude-a'])).toBe(true);
    expect(await asked(['claude-a', 'codex-b'])).toBe(false);
    expect(roundRolesSource(rounds).oneRuntime).toBeUndefined();
    const down = roundRolesSource(rounds, async () => {
      throw new Error('Runtimes is off');
    });
    await expect(down.oneRuntime?.() as Promise<boolean>).rejects.toThrow('Runtimes is off');
  });

  test('says whether a round was ever started, a closed one too, and names the runtimes that can launch now', async () => {
    const known = new Map([['F1', { task: 'F1', n: 1, state: 'closed' }]]);
    const source = roundRolesSource(
      {
        unendedRoles: async () => [] as never,
        latestRoundMeta: async task => known.get(task) as never,
      },
      async () => [...here('claude-a', 'codex-b'), { name: 'codex-signed-out', usable: false }],
    );
    expect(await source.started?.('F1')).toBe(true);
    expect(await source.started?.('F2')).toBe(false);
    expect(await source.runtimes?.()).toEqual(['claude-a', 'codex-b']);
    // Nobody gave it the rounds: it does not guess.
    expect(roundRolesSource({ unendedRoles: async () => [] as never }).started).toBeUndefined();
  });

  test('names the tasks a watch runs on, and does not guess when nobody gave it the watches', async () => {
    const rounds = { unendedRoles: async () => [] as never };
    expect(await roundRolesSource(rounds, undefined, async () => ['F7']).watched?.()).toEqual(['F7']);
    expect(roundRolesSource(rounds).watched).toBeUndefined();
  });

  test('lets a store failure through for the board to read as unknown capacity', async () => {
    const source = roundRolesSource({
      unendedRoles: async () => {
        throw new Error('db down');
      },
    });
    await expect(source.liveRoles(new Set())).rejects.toThrow('db down');
  });
});

describe('Loops contributes its round roles to the board’s hook', () => {
  test('the daemon half answers board.round-roles with one source, “loops”', async () => {
    const w = await world();
    const [contribution] = w.contribution('board.round-roles') as {
      id: string;
      item: { liveRoles: unknown; watched(): Promise<unknown> };
    }[];
    expect(contribution?.id).toBe('loops');
    expect(typeof contribution?.item.liveRoles).toBe('function');
    expect(await contribution?.item.watched()).toEqual([]);
    await w.host.stop();
  });
});

describe('Loops takes the board’s scheduler orders', () => {
  test('the daemon half answers board.work-dispatch with one taker, “loops”, reading its own run store', async () => {
    const w = await world();
    const [contribution] = w.contribution('board.work-dispatch') as {
      id: string;
      item: { dispatch: (order: unknown) => Promise<unknown> };
    }[];
    expect(contribution?.id).toBe('loops');
    const order = { action: 'stop', task: 'F1', project: 'P', as: 'helper', kind: 'make', key: 'work:F1:0', why: 'x' };
    expect(await contribution?.item.dispatch(order)).toEqual({ taken: false, why: 'F1 has no active rounds' });
    await w.host.stop();
  });
});

describe('a role of a round that has closed (E6h item 1)', () => {
  test('is answered with open: false, so the board keeps its place but does not let it fill the run’s reservation; an open round’s role has no such key', async () => {
    const source = roundRolesSource({
      unendedRoles: async () =>
        [
          { ...role('F1', 'old'), open: 0 },
          { ...role('F1', 'new'), open: 1 },
        ] as never,
    });
    expect(await source.liveRoles(new Set(['old', 'new']))).toEqual([
      { task: 'F1', ferret: 'old', project: 'P', open: false },
      { task: 'F1', ferret: 'new', project: 'P' },
    ]);
  });
});
