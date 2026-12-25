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
const loops = (tasks: readonly string[], line?: string) => ({
  line: (task: string) => (tasks.includes(task) ? line : undefined),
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

describe('the line of a task whose loop is somewhere', () => {
  test('without a loop the card has no line', () => {
    const task = unassigned('F1');
    const facts = activityOf([task]);
    expect(facts.get('F1')?.loopNow).toBeUndefined();
    expect(viewOf(task, facts as ReadonlyMap<string, TaskActivityFacts>).loopNow).toBeUndefined();
  });

  test('Loops’s words reach the card, and no other fact of the card changes', () => {
    const task = unassigned('F1');
    const without = viewOf(task, activityOf([task]) as ReadonlyMap<string, TaskActivityFacts>);
    const facts = activityOf([task], loops(['F1'], 'Round 2 of 6. Nova reviews'));
    const view = viewOf(task, facts as ReadonlyMap<string, TaskActivityFacts>);
    expect(view.loopNow).toBe('Round 2 of 6. Nova reviews');
    expect({ ...view, loopNow: undefined }).toEqual({ ...without, loopNow: undefined });
  });

  test('a loop that ended leaves its sentence on the card', () => {
    const task = unassigned('F1');
    const view = viewOf(
      task,
      activityOf([task], loops(['F1'], 'Passed in 3 rounds')) as ReadonlyMap<string, TaskActivityFacts>,
    );
    expect(view.loopNow).toBe('Passed in 3 rounds');
  });
});
