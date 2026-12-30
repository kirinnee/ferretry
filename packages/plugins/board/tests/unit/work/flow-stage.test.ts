/** WHAT A FERRET MEETS WHEN WORK BEGINS (docs/board.md "Everything goes through triage"): the rarer ways, each by what is stored and what is said. */
import { describe, expect, it } from 'bun:test';
import type { Task, TaskId } from '../../../contract/index.ts';
import type { BoardCaller } from '../../../daemon/lib/board/index.ts';
import { askedAt, FIRST_MESSAGE, type HisMessage } from '../../../daemon/lib/board/held-ready.ts';
import { taskTitleFor } from '../../../daemon/lib/board/task-title.ts';
import { WorkService } from '../../../daemon/lib/work/stage-service.ts';
import { AGENT_ASK, boardTask, DIRECTORY, NOW } from '../../support/board.ts';
import { MemoryLoopDecisions } from '../../support/loop-decisions.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const OWNER: BoardCaller = { kind: 'owner' };
const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const HELPER: BoardCaller = { kind: 'ferret', ferret: 'helper' };
const F1 = 'F1' as TaskId;
const F2 = 'F2' as TaskId;
const TINY = triage({ size: 'tiny' });

type World = ReturnType<typeof workWorld>;
const stored = (world: World, id: TaskId): Task => {
  const task = world.store.cards.get(id);
  if (task === undefined) throw new Error(`no task ${id}`);
  return task;
};
/** The task of the owner's first message to a ferret. */
const first = (over: Partial<Task> = {}): Task =>
  boardTask({
    id: F1,
    ask: { text: 'On which day do we water the garden?', source: FIRST_MESSAGE },
    visibility: 'private',
    visibilitySource: 'default',
    ...over,
  });
/** The work service over `world`, with what the owner wrote since the first message. */
const reading = (world: World, laterWords: () => Promise<readonly HisMessage[]>): WorkService =>
  new WorkService({ ...world.workPorts, laterWords }, world.board);
/** A piece under &F1 that its helper holds, triaged tiny while &F1 was not at work. */
const piece = (over: Partial<Task> = {}): Task =>
  boardTask({
    id: F2,
    ask: AGENT_ASK,
    parent: { id: F1 },
    assignee: 'helper',
    work: { kind: 'make', stage: 'triage', triage: TINY },
    ...over,
  });
const atWork = (over: Partial<Task> = {}): Task =>
  boardTask({ id: F1, work: { kind: 'make', stage: 'work', triage: triage() }, ...over });

describe('a plain question that turns into work', () => {
  it('should come back into sight at its triage, with what the owner wrote since in its ask, and from when on it is work', async () => {
    const world = workWorld([first()]);
    const at = '2026-12-28T07:00:00.000Z';

    await reading(world, async () => [{ text: 'Good. Then move it to Tuesday.', at }]).triage(
      F1,
      { triage: TINY },
      LEAD,
    );

    const task = stored(world, F1);
    expect(task.visibility).toBe('public');
    expect(task.ask.text).toBe('On which day do we water the garden?\n\nGood. Then move it to Tuesday.');
    expect(askedAt(task)).toBe(at);
    expect(task.work.stage).toBe('work');
  });

  it.each([
    [
      'takes the name its triage gives when nobody named it',
      taskTitleFor(first().ask.text, 'Task'),
      'Water on Tuesday',
    ],
    ['keeps the name somebody chose', 'The garden plan', 'The garden plan'],
  ])('%s, also after a later message made it work', async (_case, title, expected) => {
    const world = workWorld([first({ title })]);

    await reading(world, async () => [{ text: 'Good. Then move it to Tuesday.', at: NOW }]).triage(
      F1,
      { triage: TINY, title: 'Water on Tuesday' },
      LEAD,
    );

    expect(stored(world, F1).title).toBe(expected);
  });

  it.each([[new Error('the talk is locked')], ['the talk is locked']])(
    'should wait, and store nothing, while what the owner wrote since cannot be read (%p)',
    async why => {
      const world = workWorld([first()]);

      await expect(
        reading(world, async () => {
          throw why;
        }).triage(F1, { triage: TINY }, LEAD),
      ).rejects.toThrow(
        'what the owner wrote after &F1 was made cannot be read right now (the talk is locked): run the same command again in a moment',
      );
      expect(stored(world, F1)).toEqual(first());
    },
  );

  it('should not ask for those words at any other task: its triage goes on without them', async () => {
    const world = workWorld([boardTask({ id: F1, ask: AGENT_ASK })]);

    await reading(world, async () => {
      throw new Error('the talk is locked');
    }).triage(F1, { triage: TINY }, LEAD);

    expect(stored(world, F1).work).toMatchObject({ stage: 'work', triage: { size: 'tiny', quick: true } });
  });
});

describe('a ferret that says "this is at work now"', () => {
  it('should let go on what was at work before anything had to be triaged, with the smallest record that is true', async () => {
    const world = workWorld([
      boardTask({ id: F1, assignee: 'lead', work: { kind: 'make', stage: 'parked', resumeTo: 'work' } }),
    ]);

    await world.work.move(F1, { stage: 'work', reason: 'the seeds came' }, LEAD);

    expect(stored(world, F1).work).toMatchObject({
      stage: 'work',
      triage: { size: 'tiny', quick: true },
      discovery: { outcome: null, assumptions: [] },
    });
    expect(stored(world, F1).work.origin).toBeUndefined();
  });

  it('should begin an untriaged piece of a triaged task as its part', async () => {
    const world = workWorld([atWork(), piece({ work: { kind: 'make', stage: 'triage' } })]);

    await world.work.move(F2, { stage: 'work', reason: 'I begin' }, HELPER);

    expect(stored(world, F2).work).toMatchObject({
      stage: 'work',
      triage: { quick: true },
      origin: { kind: 'part', of: 'F1' },
    });
  });

  it('should not begin a tiny piece while nobody can say whether it takes a loop', async () => {
    // `child` is a helper that only holds the piece (its lead is `lead`): the wall holds it.
    const held = piece({ assignee: 'child' });
    const world = workWorld([atWork(), held], { loops: new MemoryLoopDecisions('unreadable'), helpers: DIRECTORY });

    await expect(
      world.work.move(F2, { stage: 'work', reason: 'I begin' }, { kind: 'ferret', ferret: 'child' }),
    ).rejects.toThrow(
      'whether &F2 takes a loop cannot be read right now, so it does not begin: run the same command again in a moment',
    );
    expect(stored(world, F2)).toEqual(held);
    // The LEAD goes and reads what is missing: a loop that cannot be read holds a lead back from nothing.
    await world.work.move(F2, { stage: 'work', reason: 'I begin' }, LEAD);
    expect(stored(world, F2).work.stage).toBe('work');
  });
});

describe('the triage of the task above', () => {
  it('should begin the tiny piece its helper holds, which waited only for that', async () => {
    const world = workWorld([boardTask({ id: F1, assignee: 'lead' }), piece()]);

    await world.work.triage(F1, { triage: TINY }, OWNER);

    expect(stored(world, F1).work.stage).toBe('work');
    expect(stored(world, F2).work).toMatchObject({ stage: 'work', triage: { size: 'tiny', quick: true } });
    expect(stored(world, F2).history.at(-1)).toMatchObject({
      type: 'staged',
      to: 'work',
      reason: 'the task above it is at work',
      at: NOW,
    });
  });
});

it('a tiny task that stops an emergency is not begun unasked: it takes its spec, and is no quick one', async () => {
  const record = triage({ kind: 'act', size: 'tiny', emergency: true });
  const world = workWorld([
    boardTask({
      id: F1,
      ask: AGENT_ASK,
      work: { kind: 'act', stage: 'triage', origin: { kind: 'mitigation', of: 'F9' } },
    }),
  ]);

  const said = await world.work.triage(F1, { triage: record }, LEAD);

  expect(said.route).toBe('spec');
  expect(said.made).toEqual([]);
  expect(stored(world, F1).work.stage).toBe('spec');
  expect(stored(world, F1).work.triage?.quick).toBeUndefined();
});
