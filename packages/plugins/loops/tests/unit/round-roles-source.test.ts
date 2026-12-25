import { describe, expect, test } from 'bun:test';
import { UNENDED_ROLES_MAX } from '../../daemon/lib/round-store.ts';
import { courseSource } from '../../daemon/lib/course-source.ts';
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

const course = (
  roles: readonly unknown[],
  watched: () => Promise<readonly string[]> = async () => [],
  run: (task: string) => Promise<unknown> = async () => undefined,
) => courseSource({ unendedRoles: async () => roles as never }, watched, { get: run as never });

describe('the round roles Loops gives the board', () => {
  test('answers a {task, ferret, project} row for each role ferret in the roster, and only those', async () => {
    const source = course([role('F1', 'a'), role('F1', 'b', 'Q'), role('F2', 'gone')]);
    expect(await source.workers?.(new Set(['a', 'b']))).toEqual([
      { task: 'F1', ferret: 'a', project: 'P' },
      { task: 'F1', ferret: 'b', project: 'Q' },
    ]);
  });

  test('throws when the list is full: part of an answer is no answer', async () => {
    const full = Array.from({ length: UNENDED_ROLES_MAX }, (_, i) => role('F1', `f${i}`));
    const source = course(full);
    await expect(source.workers?.(new Set(['f0'])) as Promise<unknown>).rejects.toThrow('full');
  });

  const here = (...names: readonly string[]) => names.map(name => ({ name, usable: true }));
  test('says one runtime is all there is only when it was read, and nothing when nobody gave it the runtimes', async () => {
    const rounds = {};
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
        latestRoundMeta: async task => known.get(task) as never,
      },
      async () => [...here('claude-a', 'codex-b'), { name: 'codex-signed-out', usable: false }],
    );
    expect(await source.started?.('F1')).toBe(true);
    expect(await source.started?.('F2')).toBe(false);
    expect(await source.runtimes?.()).toEqual(['claude-a', 'codex-b']);
    // Nobody gave it the rounds: it does not guess.
    expect(roundRolesSource({}).started).toBeUndefined();
  });

  test('names the tasks a watch runs on, and lets a failure to read them through', async () => {
    expect(await course([], async () => ['F7']).open?.()).toEqual(['F7']);
    const down = course([], async () => {
      throw new Error('db down');
    });
    await expect(down.open?.() as Promise<unknown>).rejects.toThrow('db down');
  });

  test('holds only a task a loop has really taken, and names the way out', async () => {
    const runs = new Map([
      ['F1', { state: 'active', generation: 2 }],
      ['F2', { state: 'stopped' }],
    ]);
    const held = await course([], undefined, async task => runs.get(task)).holds?.([
      { task: 'F1', planVersion: 1 },
      { task: 'F2' },
      { task: 'F3' },
    ]);
    expect([...(held ?? [])]).toEqual([
      [
        'F1',
        {
          why: 'a loop works on &F1 now and moves it to built when it passes: wait for its word, or end the loop first (fy round stop F1)',
          key: 'run-2',
        },
      ],
    ]);
  });

  test('lets a store failure through for the board to read as unknown capacity', async () => {
    const source = courseSource(
      {
        unendedRoles: async () => {
          throw new Error('db down');
        },
      },
      async () => [],
      { get: async () => undefined },
    );
    await expect(source.workers?.(new Set()) as Promise<unknown>).rejects.toThrow('db down');
  });
});

describe('Loops contributes its round roles to the board’s hook', () => {
  test('the daemon half answers board.course with one source, “loops”', async () => {
    const w = await world();
    const [contribution] = w.contribution('board.course') as {
      id: string;
      item: { workers: unknown; open(): Promise<unknown> };
    }[];
    expect(contribution?.id).toBe('loops');
    expect(typeof contribution?.item.workers).toBe('function');
    expect(await contribution?.item.open()).toEqual([]);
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
    const source = course([
      { ...role('F1', 'old'), open: 0 },
      { ...role('F1', 'new'), open: 1 },
    ]);
    expect(await source.workers?.(new Set(['old', 'new']))).toEqual([
      { task: 'F1', ferret: 'old', project: 'P', open: false },
      { task: 'F1', ferret: 'new', project: 'P' },
    ]);
  });
});
