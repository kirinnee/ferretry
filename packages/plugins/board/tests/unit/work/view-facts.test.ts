import { describe, expect, test } from 'bun:test';
import {
  openNonCardBlocks,
  type Task,
  UNREAD_KIND,
  waitsOnWorld,
  waitsOnWorldNotOwner,
} from '../../../contract/index.ts';
import { BoardIndex } from '../../../daemon/lib/board/graph.ts';
import { effectiveTopicOf, goesOnOf, workViewFacts } from '../../../daemon/lib/work/view-facts.ts';
import { MACHINE, NOW, boardTask } from '../../support/board.ts';
import { TOPIC, workTask } from '../../support/work.ts';

const OTHER = { ferret: 'lead', id: 'A9' } as const;
const index = (...tasks: Task[]) => new BoardIndex(tasks, MACHINE);

describe('effectiveTopicOf', () => {
  test('a top task reads its own topic', () => {
    const top = workTask({ topic: TOPIC });
    expect(effectiveTopicOf(top, index(top))).toEqual(TOPIC);
  });

  test('a top task with no topic, or no work block, has none', () => {
    const bare = boardTask();
    expect(effectiveTopicOf(bare, index(bare))).toBeNull();
    const noTopic = workTask();
    expect(effectiveTopicOf(noTopic, index(noTopic))).toBeNull();
  });

  test('a child and a grandchild read the top task’s topic', () => {
    const top = workTask({ topic: TOPIC }, { id: 'F1' });
    const child = workTask({}, { id: 'F2', parent: { id: 'F1' } });
    const grand = boardTask({ id: 'F3', parent: { id: 'F2' } });
    const all = index(top, child, grand);
    expect([effectiveTopicOf(child, all), effectiveTopicOf(grand, all)]).toEqual([TOPIC, TOPIC]);
  });

  test('a topic stored on a child is ignored: the top task owns it', () => {
    const top = workTask({ topic: TOPIC }, { id: 'F1' });
    const child = workTask({ topic: OTHER }, { id: 'F2', parent: { id: 'F1' } });
    expect(effectiveTopicOf(child, index(top, child))).toEqual(TOPIC);
  });

  test('a parent on another machine, a missing parent or a loop ends in none', () => {
    const away = workTask({}, { id: 'F2', parent: { id: 'F1', machineId: 'machine-2' } });
    const ghost = workTask({}, { id: 'F3', parent: { id: 'F9' } });
    const a = workTask({}, { id: 'F4', parent: { id: 'F5' } });
    const b = workTask({}, { id: 'F5', parent: { id: 'F4' } });
    const all = index(away, ghost, a, b);
    expect([away, ghost, a, b].map(task => effectiveTopicOf(task, all))).toEqual([null, null, null, null]);
  });
});

describe('what an answered Discovery goes on in', () => {
  const next = (id: string, work: Partial<Task['work']>, over: Partial<Task> = {}) =>
    workTask(work, { id: id as never, ...over });

  test('counts its next tasks that did not end, whichever way', () => {
    const wish = workTask({ kind: 'find-out', stage: 'done', next: ['F2', 'F3', 'F4', 'F9'] as never }, { id: 'F1' });
    const all = [
      wish,
      next('F2', { stage: 'work' }),
      next('F3', { stage: 'done' }),
      next('F4', { stage: 'triage' }, { dropped: { reason: 'no', at: NOW } }),
    ];
    expect(goesOnOf(wish, index(...all))).toEqual({ goesOn: { open: 1, total: 4 } });
  });

  test('says nothing of a task with no next tasks', () => {
    const plain = workTask();
    expect(goesOnOf(plain, index(plain))).toEqual({});
  });
});

describe('workViewFacts', () => {
  const inputs = (task: Task, extra: Partial<Parameters<typeof workViewFacts>[1]> = {}) => ({
    category: undefined,
    index: index(task),
    blockedBy: [],
    dangling: false,
    openAsks: [],
    now: NOW,
    ...extra,
  });

  test('a Work task’s lane follows its stage and its assignee, whatever lane it stored', () => {
    const ready = workTask({ stage: 'work' }, { laneId: 'new' });
    const doing = workTask({ stage: 'work' }, { assignee: 'helper' });
    expect(workViewFacts(ready, inputs(ready)).lane).toBe('ready');
    expect(workViewFacts(doing, inputs(doing)).lane).toBe('doing');
  });

  describe('a task held by a wait for the owner', () => {
    const block = (kind: string, over: Record<string, unknown> = {}) => ({
      kind,
      on: null,
      freedBy: 'by-hand',
      since: NOW,
      note: 'waiting',
      ...over,
    });
    const badgesOf = (...blocks: ReturnType<typeof block>[]) => {
      const task = workTask({ stage: 'work' }, { worldBlocks: blocks as never });
      return workViewFacts(task, inputs(task)).badges;
    };

    test.each(['decision', 'owner-action', 'approval'])('%s reads "needs you" and never "blocked"', kind => {
      expect(badgesOf(block(kind))).toEqual(['needs-you']);
    });

    test('a decision whose question lies with the ferret does not say "needs you"', () => {
      const task = workTask({ stage: 'work' }, { worldBlocks: [block('decision')] as never });
      expect(workViewFacts(task, inputs(task, { ownerWaits: false })).badges).toEqual([]);
      expect(workViewFacts(task, inputs(task, { ownerWaits: true })).badges).toEqual(['needs-you']);
    });

    test('on a done task only a question that is open now does: the block of a design outlives one the owner put away', () => {
      const task = workTask({ stage: 'done' }, { worldBlocks: [block('decision'), block('owner-action')] as never });
      // No word from Asks (not read yet, or it failed) says nothing: an old done task never lights up for a moment.
      expect(workViewFacts(task, inputs(task)).badges).toEqual([]);
      expect(workViewFacts(task, inputs(task, { openAsks: [{ ferret: 'f1', id: 'A1' }] as never })).badges).toEqual([]);
      expect(workViewFacts(task, inputs(task, { ownerWaits: false })).badges).toEqual([]);
      expect(workViewFacts(task, inputs(task, { ownerWaits: true })).badges).toEqual(['needs-you']);
    });

    test('an open owner-action wait always says "needs you", whatever Asks says', () => {
      const task = workTask({ stage: 'work' }, { worldBlocks: [block('owner-action')] as never });
      expect(workViewFacts(task, inputs(task, { ownerWaits: false })).badges).toEqual(['needs-you']);
    });

    test('a wait for someone else is blocked and does not need you', () => {
      expect(badgesOf(block('someone-else'))).toEqual(['blocked']);
    });

    test('an owner wait and a stuck one together wear both', () => {
      expect(badgesOf(block('decision'), block('event'))).toEqual(['blocked', 'needs-you']);
    });

    test('a wait the owner already freed wears nothing', () => {
      expect(badgesOf(block('decision', { freedAt: NOW }))).toEqual([]);
    });

    test('the old external wait is someone else, not the owner', () => {
      const task = workTask({ stage: 'work' }, { blocked: { reason: 'outside', since: NOW } as never });
      expect(workViewFacts(task, inputs(task)).badges).toEqual(['blocked']);
    });
  });

  test('blocks, open asks and a deadline show as badges', () => {
    const task = workTask({ stage: 'stalled', deadline: NOW });
    const facts = workViewFacts(task, inputs(task, { blockedBy: [{ id: 'F2' }], openAsks: [TOPIC] }));
    expect(facts.badges).toEqual(['blocked', 'stalled', 'needs-you', 'deadline']);
  });

  test('a result he has not read waits for him on a finished task too, holds nothing back, and is gone with the task', () => {
    const unread = { kind: UNREAD_KIND, on: null, freedBy: 'by-hand', since: NOW, note: 'x' };
    for (const stage of ['built', 'done'] as const) {
      const task = workTask({ stage }, { worldBlocks: [unread] as never });
      expect(workViewFacts(task, inputs(task, { ownerWaits: false })).badges).toEqual(['needs-you']);
      expect([openNonCardBlocks(task), waitsOnWorld(task), waitsOnWorldNotOwner(task)]).toEqual([[], false, false]);
      const over = { ...task, dropped: { reason: 'x', at: NOW } } as typeof task;
      expect(workViewFacts(over, inputs(over)).badges).toEqual(['dropped']);
      const read = { ...task, worldBlocks: [{ ...unread, freedAt: NOW }] } as typeof task;
      expect(workViewFacts(read, inputs(read)).badges).toEqual([]);
    }
  });

  test('an external wait is a block', () => {
    const task = boardTask({ blocked: { on: 'external', reason: 'waiting on legal', since: NOW } });
    expect(workViewFacts(task, inputs(task)).badges).toEqual(['blocked']);
  });
});

describe('the needs-you badge reads who a question waits on', () => {
  const facts = (inputs: { ownerWaits?: boolean; openAsks?: readonly { ferret: string; id: string }[] }) =>
    workViewFacts(workTask({}, { id: 'F1' }), {
      index: index(workTask({}, { id: 'F1' })),
      blockedBy: [],
      dangling: false,
      openAsks: (inputs.openAsks ?? []) as never,
      ...(inputs.ownerWaits === undefined ? {} : { ownerWaits: inputs.ownerWaits }),
    }).badges;

  test('a question on the page that waits for no one now (put off, a helper’s) does not call it', () => {
    expect(facts({ openAsks: [OTHER], ownerWaits: false })).not.toContain('needs-you');
  });
  test('a question that waits for the owner now does, even one with no ferret on the page (the program’s)', () => {
    expect(facts({ openAsks: [OTHER], ownerWaits: true })).toContain('needs-you');
    expect(facts({ openAsks: [], ownerWaits: true })).toContain('needs-you');
  });
  test('with no word on it the old rule stands: an open ask calls it', () => {
    expect(facts({ openAsks: [OTHER] })).toContain('needs-you');
  });
});
