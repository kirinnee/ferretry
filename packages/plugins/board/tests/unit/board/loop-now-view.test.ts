import { describe, expect, test } from 'bun:test';
import {
  BoardIndex,
  type DerivationInputs,
  deriveActivities,
  deriveView,
  type FerretRoster,
  type TaskActivityFacts,
} from '../../../daemon/lib/board/index.ts';
import { boardTask, liveSession, MACHINE, NOW, rosterOf } from './support.ts';
import { workBlock } from '../../support/work.ts';

const NOW_MS = Date.parse(NOW);
/** Where Loops says the loops are, as the Board reads it. */
const loops = (running: readonly string[], line?: string) => ({
  running: (task: string) => running.includes(task),
  line: (task: string) => (running.includes(task) ? line : undefined),
});
const nobodyAlive: FerretRoster = rosterOf([liveSession('lead', { status: 'stopped' })]);

/** A Work task with no ferret assigned (its owner has stopped). */
const unassigned = (id: string) => boardTask({ id, owner: 'lead', assignee: null, work: workBlock() });

const activityOf = (tasks: ReturnType<typeof unassigned>[], loop?: ReturnType<typeof loops>) =>
  deriveActivities({ cards: tasks, index: new BoardIndex(tasks, MACHINE), asks: new Map() }, nobodyAlive, NOW_MS, loop);

const viewOf = (task: ReturnType<typeof unassigned>, activity: ReadonlyMap<string, TaskActivityFacts>) => {
  const inputs: DerivationInputs = {
    index: new BoardIndex([task], MACHINE),
    activity: activity as DerivationInputs['activity'],
    asks: new Map(),
    now: NOW,
  };
  return deriveView(task, inputs);
};

describe('a task whose loop runs', () => {
  test('without a loop it is not active and stands in Ready', () => {
    const task = unassigned('F1');
    const facts = activityOf([task]).get('F1');
    expect(facts?.activity).not.toBe('active');
    expect(facts?.running).toBeUndefined();
    const view = viewOf(task, activityOf([task]) as ReadonlyMap<string, TaskActivityFacts>);
    expect(view.lane).toBe('ready');
    expect(view.loopNow).toBeUndefined();
  });

  test('a running loop holds it: active, never orphaned or stale, in Doing, and the card says where the loop is', () => {
    const task = unassigned('F1');
    const facts = activityOf([task], loops(['F1'], 'Round 2 of 6. Nova reviews'));
    expect(facts.get('F1')?.activity).toBe('active');
    expect(facts.get('F1')?.running).toBe(true);
    const view = viewOf(task, facts as ReadonlyMap<string, TaskActivityFacts>);
    expect(view.lane).toBe('doing');
    expect(view.activity).toBe('active');
    expect(view.loopNow).toBe('Round 2 of 6. Nova reviews');
  });

  test('a loop that ended is not running: the card keeps its sentence, the lane goes back to Ready', () => {
    const task = unassigned('F1');
    const ended = { running: () => false, line: () => 'Passed in 3 rounds' };
    const facts = activityOf([task], ended);
    expect(facts.get('F1')?.running).toBeUndefined();
    const view = viewOf(task, facts as ReadonlyMap<string, TaskActivityFacts>);
    expect(view.lane).toBe('ready');
    expect(view.loopNow).toBe('Passed in 3 rounds');
  });

  test('a parent counts its child whose loop runs as active', () => {
    const parent = boardTask({ id: 'F1', owner: 'lead', assignee: null, work: workBlock() });
    const child = boardTask({ id: 'F2', owner: 'lead', assignee: null, parent: { id: 'F1' }, work: workBlock() });
    const facts = activityOf([parent, child], loops(['F2'], 'Round 1. Checks run'));
    expect(facts.get('F1')?.activity).toBe('active');
  });
});
