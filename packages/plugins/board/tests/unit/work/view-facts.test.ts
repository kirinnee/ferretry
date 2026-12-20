import { describe, expect, test } from 'bun:test';
import type { Task } from '../../../contract/index.ts';
import { BoardIndex } from '../../../daemon/lib/board/graph.ts';
import { effectiveTopicOf, workViewFacts } from '../../../daemon/lib/work/view-facts.ts';
import { MACHINE, NOW, boardTask } from '../../support/board.ts';
import { TOPIC, workTask } from '../../support/work.ts';

const OTHER = { ferret: 'lead', id: 'A9' } as const;
const LATER = '2026-10-30T10:00:01.000Z';
const EARLIER = '2026-10-30T09:59:59.000Z';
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
    const ready = workTask({ stage: 'work' }, { laneId: 'todo' });
    const doing = workTask({ stage: 'work' }, { assignee: 'helper' });
    expect(workViewFacts(ready, inputs(ready)).lane).toBe('ready');
    expect(workViewFacts(doing, inputs(doing)).lane).toBe('doing');
  });

  test('a task from before the block reads its lane from the category of its old lane', () => {
    const task = boardTask();
    expect(workViewFacts(task, inputs(task, { category: 'verify' })).lane).toBe('proving');
  });

  test('a task from before the block snoozed in its lane is Parked; once moved on the snooze no longer holds', () => {
    const held = boardTask({ snoozed: { until: LATER, laneId: 'todo' } });
    const moved = boardTask({ laneId: 'plan', snoozed: { until: LATER, laneId: 'todo' } });
    expect(workViewFacts(held, inputs(held, { category: 'backlog' })).lane).toBe('parked');
    expect(workViewFacts(moved, inputs(moved, { category: 'active' })).lane).toBe('doing');
  });

  test('a snooze that has run out no longer parks the task: before, at and after its deadline', () => {
    const snoozed = (until: string) => boardTask({ snoozed: { until, laneId: 'todo' } });
    const lane = (until: string) => workViewFacts(snoozed(until), inputs(snoozed(until), { category: 'backlog' })).lane;
    expect([lane(LATER), lane(NOW), lane(EARLIER)]).toEqual(['parked', 'new', 'new']);
  });

  test('the same task reads Parked again at an earlier clock: the stored task is never touched', () => {
    const task = boardTask({ snoozed: { until: NOW, laneId: 'todo' } });
    const at = (now: string) => workViewFacts(task, inputs(task, { category: 'backlog', now })).lane;
    expect([at(EARLIER), at(NOW)]).toEqual(['parked', 'new']);
    expect(task.snoozed).toEqual({ until: NOW, laneId: 'todo' });
  });

  test('a dropped pre-block task is Done and wears dropped', () => {
    const task = boardTask({ dropped: { reason: 'no', at: NOW, by: { kind: 'owner' } } as never });
    const facts = workViewFacts(task, inputs(task, { category: 'backlog' }));
    expect([facts.lane, facts.badges]).toEqual(['done', ['dropped']]);
  });

  test('blocks, open asks and a deadline show as badges', () => {
    const task = workTask({ stage: 'stalled', deadline: NOW });
    const facts = workViewFacts(task, inputs(task, { blockedBy: [{ id: 'F2' }], openAsks: [TOPIC] }));
    expect(facts.badges).toEqual(['blocked', 'stalled', 'needs-you', 'deadline']);
  });

  test('an external wait is a block', () => {
    const task = boardTask({ blocked: { on: 'external', reason: 'waiting on legal', since: NOW } });
    expect(workViewFacts(task, inputs(task)).badges).toEqual(['blocked']);
  });
});
