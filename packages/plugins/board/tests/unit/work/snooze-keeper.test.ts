/** Waking: once, also after a stop in the middle; never a stopped ferret; and what happens when nothing can wake a task any more. */
import { describe, expect, test } from 'bun:test';
import type { SnoozeEnd, Task, TaskId } from '../../../contract/index.ts';
import { SnoozeSeen } from '../../../daemon/lib/github/snooze-seen.ts';
import type { RepositoryAnswer } from '../../../daemon/lib/github/query.ts';
import { SnoozeKeeper, type SnoozeKeeperPorts, taskStandings } from '../../../daemon/lib/work/snooze-keeper.ts';
import { boardTask, MemoryBoardStore, NOW, PROJECT } from '../../support/board.ts';

const TIME: SnoozeEnd = { kind: 'time', at: '2026-11-02T17:00:00.000Z' };
const PR: SnoozeEnd = { kind: 'merged', repo: 'O/r', number: 41 };
const by = { kind: 'ferret', ferret: 'nova', name: 'nova' } as const;
const asleep = (ends: SnoozeEnd[], over: Partial<Task> = {}): Task =>
  boardTask({ work: { kind: 'make', stage: 'work', snooze: { since: NOW, by, why: 'not yet', ends } }, ...over });

const answer = (state: 'open' | 'merged' | 'closed'): RepositoryAnswer =>
  ({
    prs: new Map([[41, { number: 41, headRefName: 'x', observation: { state } }]]),
    branches: new Map(),
    releases: null,
  }) as never;

const world = (task: Task, over: Partial<SnoozeKeeperPorts> = {}) => {
  const store = new MemoryBoardStore([task]);
  const seen = new SnoozeSeen();
  const said: { ferret: string; line: string; id: string }[] = [];
  const warned: string[] = [];
  const clock = { now: NOW };
  const keeper = new SnoozeKeeper({
    candidates: async () => (await store.read('open')).cards,
    write: async (id, decide) => await store.write(id, decide),
    changed: () => undefined,
    now: () => clock.now,
    factsFor: async each => ({
      ...seen.factsFor(each),
      task: await taskStandings(each, async id => await store.get(id)),
    }),
    alive: async () => true,
    say: async (ferret, line, id) => {
      if (!said.some(each => each.id === id)) said.push({ ferret, line, id });
      return true;
    },
    ask: async () => false,
    questions: async () => new Map(),
    settle: async () => undefined,
    diagnostics: { warn: text => void warned.push(text) },
    ...over,
  });
  const stored = async (id = 'F1') => (await store.get(id as TaskId)) as Task;
  return { store, seen, said, warned, clock, keeper, stored };
};

describe('waking', () => {
  test('a time that passed while the computer was off wakes the task at the first look, once', async () => {
    const w = world(asleep([TIME]));
    expect(await w.keeper.tick()).toEqual({ woke: [], never: [] });
    w.clock.now = '2026-11-09T08:00:00.000Z';
    expect((await w.keeper.tick()).woke).toEqual(['F1']);
    expect((await w.keeper.tick()).woke).toEqual([]);
    const task = await w.stored();
    expect(task.work.snooze).toBeUndefined();
    expect(task.laneId).toBe('ready');
    expect(task.history.at(-1)).toMatchObject({
      type: 'unblocked',
      actor: { kind: 'daemon' },
      reason: 'its time has come',
    });
    expect(w.said.map(each => [each.ferret, each.line])).toEqual([['lead', '&F1 is awake: its time has come.']]);
  });

  test('a stop between the line and the write says it once and wakes it at the next look', async () => {
    const w = world(asleep([TIME]));
    w.clock.now = '2026-11-02T17:00:00.000Z';
    const write = w.store.write.bind(w.store);
    w.store.write = async () => {
      throw new Error('the computer stopped');
    };
    expect((await w.keeper.tick()).woke).toEqual([]);
    expect(w.warned).toHaveLength(1);
    w.store.write = write;
    expect((await w.keeper.tick()).woke).toEqual(['F1']);
    expect(w.said).toHaveLength(1);
  });

  test('a ferret that is not alive is sent nothing: a wake starts nobody', async () => {
    const w = world(asleep([TIME]), { alive: async () => false });
    w.clock.now = '2026-11-03T00:00:00.000Z';
    expect((await w.keeper.tick()).woke).toEqual(['F1']);
    expect(w.said).toEqual([]);
  });

  test('a snooze that was replaced between the look and the write is left alone', async () => {
    const w = world(asleep([TIME]), {
      say: async () => {
        const other = asleep([PR]);
        w.store.cards.set('F1' as TaskId, {
          ...other,
          work: { ...other.work, snooze: { since: '2026-10-31T00:00:00.000Z', by, why: 'again', ends: [PR] } },
        });
        return true;
      },
    });
    w.clock.now = '2026-11-03T00:00:00.000Z';
    await w.keeper.tick();
    expect((await w.stored()).work.snooze?.why).toBe('again');
  });

  test('another task that is done wakes it', async () => {
    const w = world(asleep([{ kind: 'done', task: 'F9' }]));
    w.store.cards.set('F9' as TaskId, boardTask({ id: 'F9', laneId: 'doing' }));
    expect((await w.keeper.tick()).woke).toEqual([]);
    w.store.cards.set('F9' as TaskId, boardTask({ id: 'F9', laneId: 'done' }));
    expect((await w.keeper.tick()).woke).toEqual(['F1']);
  });
});

describe('what GitHub said', () => {
  test('it is asked for the pull request a snooze names, linked to a task or not; no answer keeps it asleep', async () => {
    const w = world(asleep([PR]));
    const wants = w.seen.wants([await w.stored()], []);
    expect(wants).toEqual([{ repo: 'O/r', number: 41 }]);
    expect(w.seen.unknown(wants)).toEqual(wants);
    expect((await w.keeper.tick()).woke).toEqual([]);
    w.seen.learn('o/R', answer('merged'));
    expect(w.seen.unknown(wants)).toEqual([]);
    expect((await w.keeper.tick()).woke).toEqual(['F1']);
    // Nothing names it any more: it is forgotten.
    w.seen.wants([await w.stored()], []);
    expect(w.seen.unknown(wants)).toEqual(wants);
  });

  test('"the next release" is the one of the task’s own project', async () => {
    const w = world(asleep([{ kind: 'release' }]));
    const own = [{ id: PROJECT, name: 'made up', repo: 'o/r' }] as never;
    expect(w.seen.wants([await w.stored()], own)).toEqual([{ repo: 'o/r', releases: true }]);
    const release = { tag: 'v5.0.2', version: '5.0.2', publishedAt: '2026-10-30T11:00:00.000Z' };
    w.seen.learn('o/r', { prs: new Map(), branches: new Map(), releases: [release] });
    expect((await w.keeper.tick()).woke).toEqual(['F1']);
  });
});

describe('when nothing can wake it any more', () => {
  test('it stays asleep and its ferret is told once', async () => {
    const w = world(asleep([PR]));
    w.seen.learn('o/r', answer('closed'));
    expect((await w.keeper.tick()).never).toEqual(['F1']);
    expect((await w.keeper.tick()).never).toEqual([]);
    expect(w.said).toHaveLength(1);
    expect(w.said[0]?.line).toContain('pull request 41 was closed without a merge');
    expect((await w.stored()).work.snooze?.toldAt).toBe(NOW);
    expect((await w.stored()).laneId).toBe('parked');
  });

  test('a pull request that was opened again and merged still wakes it', async () => {
    const w = world(asleep([PR]));
    w.seen.learn('o/r', answer('closed'));
    await w.keeper.tick();
    w.seen.learn('o/r', answer('merged'));
    expect((await w.keeper.tick()).woke).toEqual(['F1']);
  });

  test('with no live ferret, or one whose chat is the owner’s own, the owner is asked once; the question closes when the task wakes', async () => {
    for (const nobody of [{ alive: async () => false }, { say: async () => false }]) {
      const asked: string[] = [];
      const settled: string[] = [];
      const w = world(asleep([PR]), {
        ...nobody,
        ask: async task => asked.push(task.id) > 0,
        settle: async id => void settled.push(id),
      });
      w.seen.learn('o/r', answer('closed'));
      await w.keeper.tick();
      await w.keeper.tick();
      expect(asked).toEqual(['F1']);
      expect(settled).toEqual([]);
      w.seen.learn('o/r', answer('merged'));
      await w.keeper.tick();
      await w.keeper.tick();
      await w.keeper.tick();
      expect(settled).toEqual(['F1']);
    }
  });

  test('the question closes too when the task woke before the next look, and when it woke while the daemon was off', async () => {
    const settled: string[] = [];
    const settle = async (id: string, since: string) => void settled.push(`${id} ${since}`);
    const w = world(asleep([PR]), { alive: async () => false, ask: async () => true, settle });
    w.seen.learn('o/r', answer('closed'));
    await w.keeper.tick();
    w.store.cards.set('F1' as TaskId, boardTask());
    await w.keeper.tick();
    await w.keeper.tick();
    expect(settled).toEqual([`F1 ${NOW}`]);
    const after = world(boardTask(), { settle, questions: async () => new Map([['F1' as TaskId, NOW]]) });
    await after.keeper.tick();
    await after.keeper.tick();
    expect(settled).toHaveLength(2);
  });

  test('when nobody can be asked either it is not marked as told, and is tried again', async () => {
    const w = world(asleep([PR]), { alive: async () => false });
    w.seen.learn('o/r', answer('closed'));
    expect((await w.keeper.tick()).never).toEqual([]);
    expect((await w.stored()).work.snooze?.toldAt).toBeUndefined();
  });
});
