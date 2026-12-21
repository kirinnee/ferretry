import { describe, expect, test } from 'bun:test';
import type { Task, WorkBlock } from '../../../contract/index.ts';
import { unitStepsOf } from '../../../daemon/lib/work/unit-steps.ts';
import { workTask } from '../../support/work.ts';

/** A leaf Work task: `files` decide the unit it is in, `held` is the live ferret that holds it. */
const step = (id: string, files: string[], work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task => ({
  ...workTask({ kind: 'find-out', stage: 'work', ...work }, { files, ...over }),
  id,
});

const live = (...ferrets: string[]): ReadonlySet<string> => new Set(ferrets);

describe('one agent per unit: which ready step runs, and who takes it', () => {
  test('two ready steps of ONE unit: the first runs, the second waits for it, and nobody has an agent yet', () => {
    const steps = unitStepsOf([step('F1', ['a.ts']), step('F2', ['a.ts'])], live());
    expect([...steps.waits]).toEqual([['F2', 'F1']]);
    expect([...steps.agents]).toEqual([]);
  });

  test('ready steps of DISJOINT units do not wait for each other', () => {
    const steps = unitStepsOf([step('F1', ['a.ts']), step('F2', ['b.ts']), step('F3', ['c.ts'])], live());
    expect([...steps.waits]).toEqual([]);
    expect([...steps.agents]).toEqual([]);
  });

  test('a step a live ferret holds at work keeps the unit busy: every ready step of it waits for that one', () => {
    const steps = unitStepsOf(
      [step('F1', ['a.ts'], {}, { assignee: 'h1' }), step('F2', ['a.ts']), step('F3', ['a.ts'])],
      live('h1'),
    );
    expect([...steps.waits]).toEqual([
      ['F2', 'F1'],
      ['F3', 'F1'],
    ]);
    expect([...steps.agents]).toEqual([]);
  });

  test('when the unit’s agent is idle (its step is built) the SAME agent takes the next step, and the third waits for that one', () => {
    const steps = unitStepsOf(
      [step('F1', ['a.ts'], { stage: 'built' }, { assignee: 'h1' }), step('F2', ['a.ts']), step('F3', ['a.ts'])],
      live('h1'),
    );
    expect([...steps.agents]).toEqual([['F2', 'h1']]);
    expect([...steps.waits]).toEqual([['F3', 'F2']]);
  });

  test('an agent that ended, or that is busy on another unit, is nobody’s: the step starts a new helper', () => {
    const built = step('F1', ['a.ts'], { stage: 'built' }, { assignee: 'h1' });
    expect([...unitStepsOf([built, step('F2', ['a.ts'])], live()).agents]).toEqual([]);
    const elsewhere = step('F9', ['z.ts'], {}, { assignee: 'h1' });
    expect([...unitStepsOf([built, step('F2', ['a.ts']), elsewhere], live('h1')).agents]).toEqual([]);
  });

  test('a make or watch task nobody holds is the lead’s own: it is no step, so it neither waits nor takes the unit', () => {
    const steps = unitStepsOf([step('F1', ['a.ts'], { kind: 'make' }), step('F2', ['a.ts'])], live());
    expect([...steps.waits]).toEqual([]);
  });

  test('a parent is no step and its holder (the lead) is never a unit’s agent', () => {
    const parent = step('F1', ['a.ts'], { kind: 'make', stage: 'built' }, { assignee: 'lead' });
    const child = step('F2', ['a.ts'], {}, { parent: { id: 'F1' } as never });
    const next = step('F3', ['a.ts'], { stage: 'work' });
    const steps = unitStepsOf([parent, child, next], live('lead'));
    expect([...steps.agents]).toEqual([]);
    expect([...steps.waits]).toEqual([['F3', 'F2']]);
  });

  test('a stalled step that resumes to work is a ready step like any other', () => {
    const steps = unitStepsOf(
      [step('F1', ['a.ts']), step('F2', ['a.ts'], { stage: 'stalled', resumeTo: 'work' })],
      live(),
    );
    expect([...steps.waits]).toEqual([['F2', 'F1']]);
  });
});
