import { describe, expect, test } from 'bun:test';
import type { Task, WorkBlock } from '../../../contract/index.ts';
import { occupancyOf } from '../../../daemon/lib/work/occupancy.ts';
import { unitStepsOf as stepsOf, type UnitContext } from '../../../daemon/lib/work/unit-steps.ts';
import { workTask } from '../../support/work.ts';

/** A leaf Work task: `files` decide the unit it is in, `assignee` is who holds it. */
const step = (id: string, files: string[], work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task => ({
  ...workTask({ kind: 'find-out', stage: 'work', ...work }, { files, ...over }),
  id,
});

const live = (...ferrets: string[]): ReadonlySet<string> => new Set(ferrets);

/** The unit steps over the ONE occupancy list: the assignees, the live rounds (`context.rounds`) and the open intents of the tasks. */
const unitStepsOf = (
  eligible: readonly Task[],
  alive: ReadonlySet<string>,
  context: Pick<UnitContext, 'all'> & { readonly rounds?: Parameters<typeof occupancyOf>[1] } = {},
) =>
  stepsOf(
    eligible,
    occupancyOf(
      [...new Map([...eligible, ...(context.all ?? [])].map(t => [t.id, t])).values()],
      context.rounds ?? [],
      alive,
    ),
    {
      ...(context.all === undefined ? {} : { all: context.all }),
      live: alive,
    },
  );
const entries = <T>(map: ReadonlyMap<string, T>): [string, T][] => [...map];

describe('the facts one agent per unit needs: the unit of a step, the busy units, and the idle agents that could take a ready step', () => {
  test('steps that share a file are ONE unit, disjoint ones are not', () => {
    const steps = unitStepsOf([step('F1', ['a.ts']), step('F2', ['a.ts']), step('F3', ['c.ts'])], live());
    expect(steps.units.get('F1')).toBe(steps.units.get('F2'));
    expect(steps.units.get('F3')).not.toBe(steps.units.get('F1'));
    expect([...steps.active]).toEqual([]);
    expect(entries(steps.candidates)).toEqual([]);
  });

  test('a unit is ACTIVE while a live ferret holds one of its steps at work', () => {
    const steps = unitStepsOf(
      [step('F1', ['a.ts'], {}, { assignee: 'h1' }), step('F2', ['a.ts']), step('F9', ['z.ts'])],
      live('h1'),
    );
    expect([...steps.active]).toEqual([steps.units.get('F1') as string]);
    expect(entries(steps.candidates)).toEqual([]);
  });

  test('the unit’s idle agent (its step is built) is the candidate for the next ready step', () => {
    const steps = unitStepsOf(
      [step('F1', ['a.ts'], { stage: 'built' }, { assignee: 'h1' }), step('F2', ['a.ts'])],
      live('h1'),
    );
    expect(entries(steps.candidates)).toEqual([['F2', ['h1']]]);
    expect([...steps.active]).toEqual([]);
  });

  test('an agent that ended, or one busy on another step at work, is nobody’s candidate', () => {
    const built = step('F1', ['a.ts'], { stage: 'built' }, { assignee: 'h1' });
    expect(entries(unitStepsOf([built, step('F2', ['a.ts'])], live()).candidates)).toEqual([]);
    const elsewhere = step('F9', ['z.ts'], {}, { assignee: 'h1' });
    expect(entries(unitStepsOf([built, step('F2', ['a.ts']), elsewhere], live('h1')).candidates)).toEqual([]);
  });

  test('the agent of a FINISHED predecessor (which is in no unit) is a candidate too', () => {
    const steps = unitStepsOf([step('F2', ['a.ts'])], live('h1'), {
      all: [step('F1', ['a.ts'], { stage: 'done' }, { assignee: 'h1' }), step('F2', ['a.ts'])],
    });
    expect(entries(steps.candidates)).toEqual([['F2', ['h1']]]);
    expect(
      entries(
        unitStepsOf([step('F2', ['a.ts'])], live(), {
          all: [step('F1', ['a.ts'], { stage: 'done' }, { assignee: 'h1' }), step('F2', ['a.ts'])],
        }).candidates,
      ),
    ).toEqual([]);
  });

  test('a make or watch task nobody holds is the lead’s own: it is no ready step, so nothing is a candidate for it', () => {
    const steps = unitStepsOf(
      [step('F1', ['a.ts'], { stage: 'built' }, { assignee: 'h1' }), step('F2', ['a.ts'], { kind: 'make' })],
      live('h1'),
    );
    expect(entries(steps.candidates)).toEqual([]);
  });

  test('a parent is no step and its holder (the lead) is never a unit’s agent', () => {
    const parent = step('F1', ['a.ts'], { kind: 'make', stage: 'built' }, { assignee: 'lead' });
    const child = step('F2', ['a.ts'], {}, { parent: { id: 'F1' } as never });
    const steps = unitStepsOf([parent, child, step('F3', ['a.ts'])], live('lead'));
    expect(entries(steps.candidates)).toEqual([]);
  });

  test('a stalled step that resumes to work is a ready step like any other', () => {
    const steps = unitStepsOf(
      [
        step('F1', ['a.ts'], { stage: 'built' }, { assignee: 'h1' }),
        step('F2', ['a.ts'], { stage: 'stalled', resumeTo: 'work' }),
      ],
      live('h1'),
    );
    expect(entries(steps.candidates)).toEqual([['F2', ['h1']]]);
  });

  test('the parents come from ALL the Work tasks, not only the eligible ones: a task at work whose only child is still at spec is a parent, not a step', () => {
    const parent = step('F3', ['a.ts']);
    const child = step('F4', [], { stage: 'spec' }, { parent: { id: 'F3' } as never });
    const built = step('F1', ['a.ts'], { stage: 'built' }, { assignee: 'h1' });
    expect(entries(unitStepsOf([parent, built], live('h1'), { all: [parent, child, built] }).candidates)).toEqual([]);
    expect(entries(unitStepsOf([parent, built], live('h1')).candidates)).toEqual([['F3', ['h1']]]);
  });
});
