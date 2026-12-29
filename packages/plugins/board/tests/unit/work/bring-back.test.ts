/** A dropped task that a person brings back: where it stands again, read from its story. Every name is invented. */
import { describe, expect, test } from 'bun:test';
import type { CardStage, Task, TaskId, WorkBlock } from '../../../contract/index.ts';
import { applyAction, BoardError, BoardIndex, type BoardStanding } from '../../../daemon/lib/board/index.ts';
import { backSentence, broughtBack } from '../../../daemon/lib/work/bring-back.ts';
import { boardTask, MACHINE, NOW } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';

const F1 = 'F1' as TaskId;
const F2 = 'F2' as TaskId;
const actor = { kind: 'owner' } as const;
const staged = (seq: number, to: CardStage, reason: string | null = null) =>
  ({ seq, at: NOW, actor, type: 'staged', from: null, to, reason, lane: 'doing' }) as Task['history'][number];

/** Dropped after these moves. `cut`: the start of its story is not kept any more. */
const dropped = (
  moves: readonly (readonly [CardStage, string?])[],
  work: Partial<WorkBlock> = {},
  over: Partial<Task> = {},
  cut = false,
): Task => {
  const [created] = boardTask().history;
  const events = moves.map(([to, reason], at) => staged(at + 2, to, reason ?? null));
  const last = { seq: moves.length + 2, at: NOW, actor, type: 'dropped', reason: 'no' } as Task['history'][number];
  return boardTask({
    id: F1,
    assignee: 'worker',
    work: { kind: 'make', stage: 'dropped', ...work },
    dropped: { reason: 'no', at: NOW },
    history: [...(cut ? [] : [created as Task['history'][number]]), ...events, last],
    ...over,
  });
};
const index = (...tasks: readonly Task[]) => new BoardIndex(tasks, MACHINE);
const back = (task: Task, others: readonly Task[] = [], reason?: string) =>
  broughtBack(task, reason, index(task, ...others));
const HOLD = { ask: 'loops.trip:F1:g1:2', at: NOW } as never;
const SPEC = { version: 1, markdown: '# Spec' } as never;

describe('a dropped task stands again where it was', () => {
  test.each<[string, Task, CardStage, string | undefined]>([
    ['at work', dropped([['spec'], ['work']]), 'work', undefined],
    ['at its plan', dropped([['spec']]), 'spec', undefined],
    ['built', dropped([['work'], ['built']]), 'built', undefined],
    ['never triaged', dropped([]), 'triage', undefined],
    ['parked', dropped([['work'], ['parked', 'not now']], { resumeTo: 'work' }), 'parked', 'work'],
    ['parked, and nobody wrote from where', dropped([['spec'], ['parked']]), 'parked', 'spec'],
    ['failed', dropped([['work'], ['failed']]), 'failed', undefined],
    ['waiting for a slot', dropped([['work'], ['stalled', 'waiting for a slot: 3 of 3']]), 'stalled', 'work'],
    ['stopped, with its question', dropped([['work'], ['stalled', 'x']], { ownerHold: HOLD }), 'stalled', 'work'],
    ['stopped, and the question is answered', dropped([['work'], ['stalled', 'x']]), 'parked', 'work'],
    ['dropped a second time', dropped([['spec'], ['dropped']]), 'spec', undefined],
    ['a story nobody kept, with a plan', dropped([], { spec: SPEC }, {}, true), 'spec', undefined],
    ['a story nobody kept, without one', dropped([], {}, {}, true), 'triage', undefined],
  ])('%s', (_name, task, stage, resumeTo) => {
    const { task: next, move } = back(task);
    expect(next.dropped).toBeNull();
    expect(next.assignee).toBe('worker');
    expect(next.work.stage).toBe(stage);
    expect(next.work.resumeTo).toBe(resumeTo as never);
    expect(move).toEqual({ type: 'staged', from: 'dropped', to: stage, reason: 'brought back', lane: next.laneId });
  });

  test('after a change of mind it is at its plan, and the reason stands in the story', () => {
    const task = dropped([['work']]);
    const changed = { ...staged(3, 'spec'), type: 'superseded' } as never;
    const history = [...task.history.slice(0, 2), changed, { ...task.history[2], seq: 4 }] as Task['history'];
    const { task: next, move } = back({ ...task, history }, [], 'after all');
    expect(next.work.stage).toBe('spec');
    expect(move.reason).toBe('after all');
  });

  test('one that was not dropped has nothing to come back from', () => {
    expect(() => back(boardTask({ id: F1 }))).toThrow('&F1 is not dropped: there is nothing to bring back');
  });

  test('a task made to wait on it meanwhile: its own wait on that one would be a loop, so it is refused with the way', () => {
    const waits = (on: TaskId) => [{ task: { id: on }, until: 'shipped' }] as Task['dependsOn'];
    const task = dropped([['work']], {}, { dependsOn: waits(F2) });
    const other = boardTask({ id: F2, dependsOn: waits(F1) });
    expect(() => back(task, [other])).toThrow(/close a loop: &F1 -> &F2 -> &F1. Take one of these waits off first/u);
    expect(back(task, [boardTask({ id: F2 })]).task.work.stage).toBe('work');
  });
});

describe('who may', () => {
  const act = (standing: BoardStanding) => {
    const task = dropped([['work']]);
    return applyAction(
      task,
      { action: 'bring-back' },
      { now: NOW, actor: { kind: 'owner' }, standing, index: index(task) },
    ).task;
  };
  test('a person', () => {
    const task = act('owner-human');
    expect(task?.work.stage).toBe('work');
    expect(task?.history.at(-1)).toMatchObject({ seq: 4, type: 'staged', from: 'dropped', to: 'work' });
  });
  test.each<BoardStanding>(['owner', 'ancestor', 'assignee', 'assignee-lead', 'daemon', 'reader'])(
    'never %s',
    standing => {
      expect(() => act(standing)).toThrow(BoardError);
      expect(() => act(standing)).toThrow('only the owner may bring back &F1');
    },
  );
});

test('the owner moving a dropped task by its stage hears the way back, and nothing moves', async () => {
  const world = workWorld([dropped([['work']])]);
  await expect(world.work.move(F1, { stage: 'work', reason: 'go on' }, actor)).rejects.toThrow(
    '&F1 was dropped: bring it back first (fy task bring-back F1)',
  );
  expect(world.store.cards.get(F1)?.work.stage).toBe('dropped');
});

test('its ferret reads where it stands, and what is asked meanwhile', () => {
  const at = (stage: CardStage) => boardTask({ id: F1, title: 'Bean tips', work: { kind: 'make', stage } });
  expect(backSentence(at('work'), undefined)).toBe(
    'The owner brought &F1 "Bean tips" back. It is at work again, where it was before the drop. Read it (fy task show F1), then go on with it.',
  );
  expect(backSentence(at('parked'), undefined)).toEndWith('Leave it until they say how it goes on.');
  expect(backSentence(at('spec'), 'The owner is asked about its plan.')).toEndWith(
    'The owner is asked about its plan.',
  );
});
