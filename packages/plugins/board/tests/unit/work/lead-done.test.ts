/** A LEAD'S DONE ENDS ITS TASK: from wherever it stands, with what it lacked in its story; an open pull request, an open wait and an open question keep it open. */
import { describe, expect, it } from 'bun:test';
import { type PrLink, type Task, type WorkBlock, workSpecOf } from '../../../contract/index.ts';
import { doneStays, isDoneDue, isDoneKept, leadDone, type LeadDonePorts } from '../../../daemon/lib/work/lead-done.ts';
import { NOW } from '../../support/board.ts';
import { APPROVED_SPEC, workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const LEAD = { now: NOW, actor: { kind: 'ferret', ferret: 'lead', name: 'Nova' } } as const;
const at = (work: Partial<WorkBlock>, over: Partial<Task> = {}): Task =>
  workTask({ kind: 'make', triage: triage({ size: 'medium' }), ...work }, over);
const withPr = (task: Task, state: PrLink['state']): Task => ({
  ...task,
  links: { ...task.links, prs: [{ url: 'https://github.com/o/r/pull/2', number: 2, repo: 'o/r', state } as PrLink] },
});
const says = async (task: Task, ports: LeadDonePorts = {}, waits = false, words?: string): Promise<Task> =>
  await leadDone(task, LEAD, waits ? [{ ref: { id: 'F2' } }] : [], ports, words);
const lastNote = (task: Task): string | undefined => {
  const note = task.history.findLast(event => event.type === 'note');
  return note?.type === 'note' ? note.text : undefined;
};
const stages = (task: Task): readonly string[] =>
  task.history.flatMap(event => (event.type === 'staged' ? [event.to] : []));

describe('it ends the task', () => {
  it('a planned one with its yes, through built, in the words of its lead', async () => {
    const ended = await says(at({ stage: 'work', spec: APPROVED_SPEC }));
    expect([ended.work.stage, ended.laneId]).toEqual(['done', 'done']);
    expect(stages(ended)).toEqual(['built', 'done']);
    expect(ended.history.at(-1)).toMatchObject({ actor: { kind: 'ferret' } });
    expect(ended.history.findLast(event => event.type === 'staged')).toMatchObject({ reason: 'its lead said done' });
  });

  it.each<[string, Task, string]>([
    ['with no plan at all', at({ stage: 'triage' }), 'a plan the owner said yes to'],
    [
      'with a plan nobody said yes to',
      at({ stage: 'spec', spec: workSpecOf({ version: 1, markdown: '# Plan' }) }),
      'the owner’s yes to its plan',
    ],
    ['a Discovery with no word on what it found', at({ kind: 'find-out', stage: 'work' }), 'a word on what it found'],
  ])('%s, and says so in its story', async (_name, task, lacked) => {
    const ended = await says(task);
    expect(ended.work.stage).toBe('done');
    expect(lastNote(ended)).toContain(`moved without ${lacked}`);
  });

  it('with what else was missing beside it, and a Discovery with the words as its answer', async () => {
    const lacking = await says(at({ stage: 'work', spec: APPROVED_SPEC }), { lacking: async () => ['a look at it'] });
    expect(lastNote(lacking)).toContain('a look at it');
    const found = await says(at({ kind: 'find-out', stage: 'work' }), {}, false, 'the pipe leaks at the bend');
    expect(found.work.stage).toBe('done');
    expect(found.work.answer?.text).toBe('the pipe leaks at the bend');
  });
});

describe('it is kept while something is open', () => {
  const work = at({ stage: 'work', spec: APPROVED_SPEC });

  it('for an open pull request and for a wait, once', async () => {
    for (const kept of [await says(withPr(work, 'open')), await says(work, {}, true)]) {
      expect(kept.work).toMatchObject({ stage: 'work', doneSignalledAt: NOW });
      expect(isDoneKept(kept)).toBe(true);
      // The very same task: a done that is kept already is not written again.
      expect(await says(kept, {}, true)).toBe(kept);
    }
  });

  it('for one GitHub has not answered for, only while the watch is on', async () => {
    const linked = withPr(work, 'unknown');
    expect((await says(linked)).work.stage).toBe('work');
    expect((await says(linked, { githubWatching: () => false })).work.stage).toBe('done');
    expect((await says(withPr(work, 'closed'))).work.stage).toBe('done');
  });

  it('and is due once no pull request is open', async () => {
    const kept = { ...work, work: { ...work.work, doneSignalledAt: NOW } };
    expect([isDoneDue(withPr(kept, 'open')), isDoneDue(withPr(kept, 'merged')), isDoneDue(work)]).toEqual([
      false,
      true,
      false,
    ]);
    const slot: Task = { ...kept, work: { ...kept.work, stage: 'stalled', resumeTo: 'work' } };
    expect(isDoneKept(slot)).toBe(true);
  });
});

describe('it changes nothing', () => {
  it.each<[string, Task]>([
    [
      'on a dropped task',
      at({ stage: 'work' }, { dropped: { at: NOW, by: { kind: 'owner' }, reason: 'no' } as never }),
    ],
    ['on one that is done', at({ stage: 'done' })],
    ['on a parked one', at({ stage: 'parked', resumeTo: 'work' })],
    ['on one that is held for the owner', at({ stage: 'work', ownerHold: { by: 'rounds' } as never })],
    ['on a Watch, whose window goes on', at({ kind: 'watch', stage: 'work' })],
  ])('%s', async (_name, task) => {
    expect(await says(task)).toBe(task);
  });

  it.each<[string, Partial<WorkBlock>, string, string]>([
    ['parked', { stage: 'parked', resumeTo: 'work' }, 'it is parked', 'fy task stage F1 done'],
    [
      'stopped by its loop',
      { stage: 'work', ownerHold: { by: 'rounds' } as never },
      'its loop stopped for the owner',
      'fy task stage F1 done',
    ],
    ['a Watch', { kind: 'watch', stage: 'work' }, 'a Watch goes on until its window ends', 'fy task stage F1 done'],
    [
      'asked about',
      { stage: 'spec' },
      'a question about it waits for the owner',
      'fy signal done again once it is answered',
    ],
  ])('and says why and what moves it: %s', (_name, work, why, next) => {
    expect(doneStays(at(work, { id: 'F1' as never }))).toEqual({ why, next });
  });

  it('and says nothing where the done is kept or the task is over', () => {
    const kept = at({ stage: 'work', doneSignalledAt: NOW });
    const dropped = at({ stage: 'work' }, { dropped: { at: NOW, by: { kind: 'owner' }, reason: 'no' } as never });
    for (const task of [kept, dropped, at({ stage: 'done' })]) expect(doneStays(task)).toBeUndefined();
  });

  it('while its plan or its design waits for the owner, and nobody can say means: try again', async () => {
    const task = at({ stage: 'spec' });
    expect(await says(task, { asksOwner: async () => true })).toBe(task);
    const unread = says(task, {
      asksOwner: async () => {
        throw new Error('asks is away');
      },
    });
    await expect(unread).rejects.toThrow('asks is away');
  });
});
