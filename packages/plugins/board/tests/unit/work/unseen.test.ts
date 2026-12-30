import { describe, it } from 'bun:test';
import should from 'should';
import type { Task } from '../../../contract/index.ts';
import type { LoopDecision } from '../../../contract/loops-file.ts';
import { leaveNote } from '../../../daemon/lib/work/owner-go.ts';
import { reviewRefusal, unreviewedDoneWords } from '../../../daemon/lib/work/review-gate.ts';
import { unseenRead, wholeOfTheFour } from '../../../daemon/lib/work/unseen.ts';
import { boardTask } from '../../support/board.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const MONEY = 'Change the price of the paint';
const task = (work: Partial<Task['work']> = {}, over: Partial<Task> = {}): Task =>
  boardTask({
    id: 'F12',
    title: MONEY,
    work: { kind: 'make', stage: 'work', triage: triage(), spec: APPROVED_SPEC, ...work } as never,
    ...over,
  });
const said = (loop: 'yes' | 'no', by: 'owner' | 'ferret'): LoopDecision =>
  ({ loop, by, why: 'said', at: '2026-01-01T00:00:00.000Z' }) as LoopDecision;
const asked = async (
  held: Task,
  over: { loops?: boolean; kept?: LoopDecision | 'unreadable'; others?: readonly Task[] } = {},
): Promise<boolean> =>
  await unseenRead({
    loopsOn: () => over.loops === true,
    kept: async () => over.kept,
    get: async id => over.others?.find(each => each.id === id),
  })(held);

describe('one of the four that nobody else has looked at', () => {
  it('should count a plan whose own Risk part names one of the four, together with risk medium or high', async () => {
    // The wish names no sign-in: a guest who lost the paper with the code gets a new one.
    const garden = (level: 'low' | 'medium' | 'high', risk: string, over: Partial<Task['work']> = {}): Task =>
      task(
        {
          triage: triage({ risk: { level, tags: [] } }),
          spec: { ...APPROVED_SPEC, markdown: `## Goal\n\nA new code for a guest.\n\n## Risk\n\n${risk}\n` },
          ...over,
        },
        { title: 'New code for guests' },
      );
    // The Risk part of three real plans for that wish, as their ferrets wrote it.
    const own = 'This is the sign-in. A mistake could lock guests out or keep an old pass alive.';
    should(await asked(garden('high', own))).be.true();
    should(await asked(garden('high', 'Changes who gets in. Reaches every guest.'))).be.true();
    const decides = 'This decides who gets in. A mistake could lock guests out or leave the old code working.';
    should(await asked(garden('medium', decides))).be.true();
    // Low, or none of the four in it: nobody is asked.
    should(await asked(garden('low', own))).be.false();
    should(await asked(garden('low', 'Low. This does not touch the sign-in.'))).be.false();
    should(await asked(garden('medium', 'It changes how the stored planting dates are kept.'))).be.false();
    should(await asked(garden('high', 'The list can be slow for a large garden.'))).be.false();
    // A word outside the Risk part says nothing, and neither does a plan nobody approved.
    const elsewhere = '## Goal\n\nLike the sign-in.\n\n## Risk\n\nIt can be slow.\n';
    should(await asked(garden('high', '', { spec: { ...APPROVED_SPEC, markdown: elsewhere } }))).be.false();
    const { approved: _none, ...waiting } = garden('high', own).work.spec ?? APPROVED_SPEC;
    should(await asked(garden('high', own, { spec: waiting }))).be.false();
  });

  it('should know the deleting in the Risk part whatever word its ferret takes, and leave one that says nothing goes alone', async () => {
    const plan = (risk: string): Task =>
      task(
        {
          triage: triage({ risk: { level: 'medium', tags: [] } }),
          spec: { ...APPROVED_SPEC, markdown: `## Risk\n\n${risk}\n` },
        },
        { title: 'One planting list' },
      );
    for (const risk of [
      'The old one is thrown away for good.',
      'The old list is removed for good.',
      'The spring list is wiped.',
      'It drops the table of old plants.',
      'The shed list gets cleaned out.',
      'The old folder is emptied.',
      'After this the old list is gone forever.',
      'It clears out all old notes.',
      'It empties the old folders.',
      'It throws away the old photos.',
      'The old dates are permanently lost.',
      'What it takes away cannot be brought back.',
    ])
      should(await asked(plan(risk))).equal(true, risk);
    for (const risk of [
      'Nothing is deleted.',
      'No list is thrown away for good.',
      'It never throws the old list away.',
      'The old button is removed from the page.',
      'The menu is dropped on small screens.',
      'It removes the notes column.',
      'The list can be empty for a moment.',
      'A clean start for the data.',
      'It can show empty folders.',
    ])
      should(await asked(plan(risk))).equal(false, risk);
  });

  it('should not count a tag of the triage by itself: it reaches further than the four', async () => {
    for (const level of ['low', 'high'] as const) {
      const tags = ['security', 'data', 'money', 'prod'] as const;
      const held = task({ triage: triage({ risk: { level, tags: [...tags] } }) }, { title: 'New code for guests' });
      should(await asked(held)).be.false();
    }
  });

  it('should ask about the whole alone, also when only its plan says what it is about', async () => {
    const whole = task(
      {
        triage: triage({ risk: { level: 'high', tags: [] } }),
        spec: { ...APPROVED_SPEC, markdown: '## Risk\n\nThis is the sign-in.\n' },
      },
      { id: 'F2' as never, title: 'New code for guests' },
    );
    const part = task({}, { parent: { id: 'F2' } as never });
    should(await asked(part, { others: [whole] })).be.false();
    should(await asked(whole)).be.true();
    // At the start the plan's risk counts for nothing: no yes more than before.
    should(await wholeOfTheFour(part, async () => whole)).be.undefined();
  });

  it('should be asked for a make and an act at work, tiny or not, and for no other wish, kind or stage', async () => {
    should(await asked(task())).be.true();
    should(await asked(task({ kind: 'act' }))).be.true();
    // Triaged tiny by an older build: it has no plan, and it is no word of his.
    should(await asked(task({ triage: triage({ size: 'tiny', quick: true }), spec: undefined }))).be.true();
    should(await asked(task({}, { title: 'Paint the lid' }))).be.false();
    should(await asked(task({ kind: 'find-out' }))).be.false();
    for (const stage of ['spec', 'built', 'done'] as const) should(await asked(task({ stage }))).be.false();
  });

  it('should let the owner’s own word through, and not a ferret’s', async () => {
    should(await asked(task(), { kept: said('no', 'owner') })).be.false();
    should(await asked(task(), { kept: said('no', 'ferret') })).be.true();
    should(await asked(task(), { kept: said('no', 'ferret'), loops: true })).be.true();
    should(await asked(task(), { kept: 'unreadable' })).be.true();
    // "Just do it": only the Board's own line that it found his sentence is his word. A move whose reason quotes him is none, and neither is a
    // line a ferret wrote. At work with no approved plan and no such line is no word of his.
    const at = '2026-01-01T00:00:00.000Z';
    const lead = { kind: 'ferret', ferret: 'lead', name: 'lead' };
    const daemon = { kind: 'daemon' };
    const created = { seq: 1, at, actor: lead, type: 'created', laneId: 'new' };
    const quoted = {
      ...{ seq: 2, at, actor: lead, type: 'staged', from: 'triage', to: 'work', lane: 'doing' },
      reason: 'the owner said: "just do it"',
    };
    const found = { seq: 3, at, actor: daemon, type: 'note', text: leaveNote('just do it') };
    const forged = { ...found, actor: lead };
    should(await asked(task({ spec: undefined }, { history: [created, quoted, found] as never }))).be.false();
    should(await asked(task({ spec: undefined }, { history: [created, quoted] as never }))).be.true();
    should(await asked(task({ spec: undefined }, { history: [created, quoted, forged] as never }))).be.true();
    should(await asked(task({ spec: undefined }))).be.true();
  });

  it('should leave a task to its loop while loops run, and the harm of an emergency to be stopped first', async () => {
    should(await asked(task(), { loops: true })).be.false();
    should(await asked(task(), { loops: true, kept: said('yes', 'ferret') })).be.false();
    should(await asked(task({ triage: triage({ emergency: true }) }))).be.false();
  });

  it('should ask once for a task and its helpers’ parts, and for a part whose task is about something else', async () => {
    const part = task({}, { id: 'F13', parent: { machineId: 'm', id: 'F12' } as never });
    should(await asked(part, { others: [task()] })).be.false();
    should(await asked(part, { others: [task({}, { title: 'Paint the lid' })] })).be.true();
    should(await asked(part, { others: [task({ stage: 'done' })] })).be.true();
    should(await asked(part)).be.true();
  });

  it('should say that a helper does not finish it and its lead does, for built and for done, with no word of a loop or a round', () => {
    const unseen = { kind: 'none', noRounds: 'unseen' } as const;
    const words =
      'nobody else has looked at &F12 yet, so a helper does not finish it. Tell your lead what you did and how you checked it: a lead moves it';
    should(reviewRefusal(task(), 'built', unseen)).equal(words);
    should(reviewRefusal(task({ kind: 'act' }), 'done', unseen)).equal(words);
    should(unreviewedDoneWords(task({ kind: 'act' }), unseen)).equal(words);
    should(reviewRefusal(task(), 'spec', unseen)).be.null();
    should(words).not.match(/\b(?:loop|round)/iu);
  });
});
