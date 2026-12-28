import { describe, expect, it } from 'bun:test';
import {
  livePrs,
  type PrLink,
  requiredSections,
  type Task,
  type TaskId,
  triageDepth,
  type TriageRecord,
} from '../../../contract/index.ts';
import { type BoardCaller, BoardError } from '../../../daemon/lib/board/index.ts';
import { quickRecord } from '../../../daemon/lib/work/quick-path.ts';
import { DIRECTORY, NOW } from '../../support/board.ts';
import { MemoryLoopDecisions } from '../../support/loop-decisions.ts';
import { APPROVED_SPEC, TOPIC, workTask, workWorld } from '../../support/work.ts';
import { clarity, triage } from './fixtures.ts';

const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const OWNER: BoardCaller = { kind: 'owner' };
const F1 = 'F1' as TaskId;

const TINY: TriageRecord = triage({ size: 'tiny' });
const LARGER: TriageRecord = triage({ size: 'medium', risk: { level: 'medium', tags: [] } });

/** `lead` triaged its task tiny, and it went to work at once. */
const atWork = async (
  options: Parameters<typeof workWorld>[1] = {},
  over: Partial<Task> = {},
  others: readonly Task[] = [],
) => {
  const loops = options.loops;
  const world = workWorld(
    [workTask({ kind: 'make', stage: 'triage' }, { id: F1, owner: 'lead', assignee: 'lead', ...over }), ...others],
    options,
  );
  await world.work.triage(
    F1,
    { triage: TINY, ...(loops === undefined ? {} : { loop: { answer: 'no', why: 'one word' } }) },
    LEAD,
  );
  const task = () => world.store.cards.get(F1) as Task;
  expect(task().work).toMatchObject({ stage: 'work', triage: { size: 'tiny', quick: true } });
  return { ...world, task };
};
const refusal = async (asked: Promise<unknown>): Promise<BoardError> => {
  const error = await asked.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof BoardError)) throw new Error(`expected a refusal, got ${String(error)}`);
  return error;
};

describe('a tiny task at work that is triaged larger', () => {
  it('should stand at triage again on its way to a plan, still held by its ferret, with what happened in its story', async () => {
    const { work, task } = await atWork();

    const answer = await work.triage(F1, { triage: LARGER }, LEAD);

    expect(answer).toMatchObject({ grew: true, route: 'spec' });
    expect(task().work).toMatchObject({ stage: 'triage', triage: { size: 'medium', risk: { level: 'medium' } } });
    expect(task().work.triage?.quick).toBeUndefined();
    expect(task().assignee).toBe('lead');
    expect(task().history.slice(-2)).toMatchObject([
      {
        type: 'staged',
        from: 'work',
        to: 'triage',
        reason: 'it turned out larger than tiny: it gets a plan now, and what was changed stays',
      },
      { type: 'triaged', size: 'medium', route: 'spec' },
    ]);
  });

  it('should need a yes from then on: neither work nor done without a plan', async () => {
    const { work, board, task } = await atWork();
    await work.triage(F1, { triage: LARGER }, LEAD);

    expect((await refusal(work.move(F1, { stage: 'work', reason: 'go on' }, LEAD))).message).toContain('spec');
    await refusal(work.move(F1, { stage: 'done', reason: 'it is built' }, LEAD));
    await board.signalDone('lead', 'it is built');

    expect(task().work.stage).toBe('triage');
  });

  it('should never be a way to something smaller, or to the same: the task stays at work', async () => {
    const { work, task } = await atWork();

    expect((await refusal(work.triage(F1, { triage: TINY }, LEAD))).message).toBe(
      '&F1 is at work as a tiny task already, so there is nothing to triage: go on with it. If it turned out larger, say so (at least --size small), and it gets its plan',
    );
    await refusal(work.triage(F1, { triage: triage({ kind: 'find-out', size: 'medium' }) }, LEAD));
    expect(task().work).toMatchObject({ stage: 'work', kind: 'make', triage: { size: 'tiny', quick: true } });

    await work.triage(F1, { triage: LARGER }, LEAD);
    expect((await refusal(work.triage(F1, { triage: TINY }, LEAD))).message).toContain('bigger, never smaller');
    expect(task().work).toMatchObject({ stage: 'triage', triage: { size: 'medium' } });
  });

  it('should be open to whoever may triage it and to nobody else', async () => {
    const helped = await atWork({ helpers: DIRECTORY });
    const refused = await refusal(helped.work.triage(F1, { triage: LARGER }, { kind: 'ferret', ferret: 'child' }));
    expect(refused.code).toBe('forbidden');
    expect(helped.task().work.stage).toBe('work');

    await helped.work.triage(F1, { triage: LARGER }, OWNER);
    expect(helped.task().work.stage).toBe('triage');
  });

  it('should go back also when helpers have parts of it, which stay as they are', async () => {
    const part = workTask(
      { kind: 'make', stage: 'work', triage: quickRecord('make'), origin: { kind: 'part', of: F1 } },
      { id: 'F2', parent: { id: F1 }, assignee: 'child' },
    );
    const { work, store, task } = await atWork({}, {}, []);
    store.cards.set('F2' as TaskId, part);

    await work.triage(F1, { triage: LARGER }, LEAD);

    expect(task().work.stage).toBe('triage');
    expect(store.cards.get('F2' as TaskId)?.work.stage).toBe('work');
  });

  it('should keep its open pull request, and the owner says yes to the plan with it in sight', async () => {
    const pull: PrLink = {
      ...{ url: 'https://github.com/o/r/pull/2', number: 2, repo: 'o/r', state: 'open', draft: false },
      ...{ checks: 'passing', checksRevision: 'a'.repeat(40), mergedAt: null, mergeSha: null, releasedIn: null },
      polledAt: NOW,
    } as PrLink;
    const { work, spec, raised, store, task } = await atWork({}, { askedBy: 'person' });
    const open = task();
    store.cards.set(F1, {
      ...open,
      work: { ...open.work, topic: TOPIC },
      links: { ...open.links, prs: [pull], commits: ['b'.repeat(40)] },
    });

    await work.triage(F1, { triage: LARGER }, LEAD);
    await work.move(F1, { stage: 'spec', reason: 'the plan comes now' }, LEAD);
    const markdown = requiredSections('make', triageDepth(LARGER))
      .map(name => `## ${name}\n\n${name === 'Decisions' ? '- as it is [rule]' : 'said'}\n`)
      .join('\n');
    const answer = await spec.write(
      F1,
      { markdown: `${markdown}\n## Fits with the open work\n\n- nothing fits: no other task is open here\n` },
      LEAD,
    );

    expect(answer.approval.state).toBe('waiting-owner');
    expect(livePrs(task())).toEqual([pull]);
    expect(task().links.commits).toEqual(['b'.repeat(40)]);
    expect(raised.approvals[0]?.pulls).toEqual([{ url: pull.url, number: 2 }]);
  });

  it('should answer something unknown with ONE way on that works: a larger task, the unknown in its plan', async () => {
    const { work, task } = await atWork();
    const unknown = triage({
      size: 'tiny',
      clarity: clarity({ noBlockingUnknowns: false }),
      discovery: ['investigation'],
    });
    const way =
      'run `fy task triage F1 --kind make --size small --risk low` and write what you do not know into its plan';
    expect((await refusal(work.triage(F1, { triage: unknown }, LEAD))).message).toContain(way);
    expect((await refusal(work.triage(F1, { triage: triage({ kind: 'find-out' }) }, LEAD))).message).toContain(way);
    // What the ferret said of the risk is not lost on the way, and where a loop is asked the command says it too.
    const risky = { ...unknown, risk: { level: 'high' as const, tags: ['security' as const] } };
    const looped = await atWork({ loops: new MemoryLoopDecisions('on') });
    expect((await refusal(looped.work.triage(F1, { triage: risky }, LEAD))).message).toContain(
      '--size small --risk high --tag security --loop <yes|no> --loop-why "<one line>"`',
    );
    expect(task().work.stage).toBe('work');

    await work.triage(F1, { triage: triage({ size: 'small' }) }, LEAD);
    expect(task().work.stage).toBe('triage');
  });

  it('should drop a done that was kept for the tiny task: it is no word for the larger one', async () => {
    const { work, store, task } = await atWork();
    const kept = task();
    store.cards.set(F1, { ...kept, work: { ...kept.work, doneSignalledAt: NOW } });

    await work.triage(F1, { triage: LARGER }, LEAD);

    expect(task().work.doneSignalledAt).toBeUndefined();
  });

  it('should ask loop or no loop again after a ferret’s "no", and never after the owner’s', async () => {
    const loops = new MemoryLoopDecisions('on');
    const { work, task } = await atWork({ loops });
    expect((await refusal(work.triage(F1, { triage: LARGER }, LEAD))).message).toContain('does a mistake here hurt?');
    expect(task().work.stage).toBe('work');

    await work.triage(F1, { triage: LARGER, loop: { answer: 'yes', why: 'many visitors' } }, LEAD);
    expect(task().work.stage).toBe('triage');
    expect(loops.rows.get('F1')?.loop).toBe('yes');

    const his = new MemoryLoopDecisions('on');
    const other = await atWork({ loops: his });
    his.rows.set('F1', { loop: 'no', why: 'he said so', by: 'owner', words: 'no loop', at: NOW });
    await other.work.triage(F1, { triage: LARGER }, LEAD);
    expect(other.task().work.stage).toBe('triage');
    expect(his.rows.get('F1')?.by).toBe('owner');
  });

  it('should answer a repeated request from the first one', async () => {
    const { work, task } = await atWork();
    const first = await work.triage(F1, { triage: LARGER }, LEAD, 'r1');
    const events = task().history.length;
    expect(await work.triage(F1, { triage: LARGER }, LEAD, 'r1')).toEqual(first);
    expect(task().history.length).toBe(events);
  });
});

describe('what is no tiny task at work keeps the rule it had', () => {
  it.each([
    ['a task with the owner’s yes to its plan', { spec: APPROVED_SPEC, triage: triage() }],
    [
      'a part of a triaged task',
      { triage: quickRecord('make'), origin: { kind: 'part' as const, of: 'F9' as TaskId } },
    ],
    ['a Discovery', { kind: 'find-out' as const, triage: quickRecord('find-out') }],
  ])('should refuse a new triage of %s and leave it at work', async (_name, work) => {
    const world = workWorld([
      workTask({ kind: 'make', stage: 'work', ...work }, { id: F1, owner: 'lead', assignee: 'lead' }),
    ]);
    const before = world.store.cards.get(F1);
    expect((await refusal(world.work.triage(F1, { triage: LARGER }, LEAD))).message).toContain(
      'a change of mind is a new spec version',
    );
    expect(world.store.cards.get(F1)).toEqual(before);
  });
});
