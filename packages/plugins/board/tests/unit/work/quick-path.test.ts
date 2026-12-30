import { describe, expect, it } from 'bun:test';
import { type PrLink, PrLinkSchema, type Task, type TaskId } from '../../../contract/index.ts';
import { githubMoved } from '../../../daemon/lib/work/github-moves.ts';
import {
  changedUnasked,
  changedUnaskedSentence,
  isQuick,
  quickDoneOwed,
  quickFinish,
  quickRecordDone,
  quickStart,
} from '../../../daemon/lib/work/quick-path.ts';
import { stagedWork } from '../../../daemon/lib/work/stage-rules.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { triage } from './fixtures.ts';

/** What the untriaged tasks here are a part of: a triaged task at work. */
const PART = { of: 'F9' as TaskId, reads: false };

/** The task nobody triaged: born at triage with a holder and no record. */
const untriaged = (over: Partial<Task> = {}): Task => boardTask({ id: 'F1', assignee: 'helper', ...over });

const merged = (over: Partial<PrLink> = {}): PrLink =>
  PrLinkSchema.parse({
    url: 'https://github.com/kirinnee/ferretry/pull/940',
    number: 940,
    repo: 'kirinnee/ferretry',
    state: 'merged',
    draft: false,
    checks: 'passing',
    checksRevision: 'a'.repeat(40),
    mergedAt: NOW,
    mergeSha: 'a'.repeat(40),
    releasedIn: null,
    polledAt: NOW,
    ...over,
  });

const withPr = (task: Task, pr: PrLink): Task => ({ ...task, links: { ...task.links, prs: [pr] } });
const context = { now: NOW, actor: { kind: 'daemon' as const } };
const none = async () => [];

describe('a task nobody triaged takes the quick path', () => {
  it('should write the smallest true triage and move to work with no spec when a ferret starts on it', () => {
    const started = quickStart(untriaged(), NOW, [], PART);

    expect(started?.from).toBe('triage');
    expect(started?.to).toBe('work');
    expect(started?.lane).toBe('doing');
    expect(started?.reason).toBe('part of &F9, triaged there');
    expect(started?.work.spec).toBeUndefined();
    expect(started?.work.triage).toMatchObject({ size: 'tiny', quick: true, discovery: null });
  });

  it('should tell a helper why a Discovery with a pull request does not end by a word, and what to do', () => {
    const fresh = untriaged();
    const reading = { ...fresh, work: quickStart(fresh, NOW, [], { ...PART, reads: true })?.work as Task['work'] };

    expect(changedUnasked(reading)).toBe(false);
    expect(changedUnasked(withPr(reading, merged()))).toBe(true);
    expect(changedUnaskedSentence(reading)).toStartWith('&F1 is a Discovery, and a pull request hangs on it');
    expect(changedUnaskedSentence(reading)).toContain('fy task spec F1 --file <plan>');
  });

  it('should leave a task someone triaged alone, and still need its spec to reach work', () => {
    const triaged = untriaged({ work: { kind: 'make', stage: 'triage', triage: triage() } });

    expect(quickStart(triaged, NOW, [], PART)).toBeNull();
    const refused = stagedWork(triaged, { stage: 'work' }, NOW);
    expect(refused.ok).toBe(false);
  });

  it('should let no one but the Board write the quick mark: a person’s triage never carries it', () => {
    const quick = quickStart(untriaged(), NOW, [], PART);
    const task = { ...untriaged(), work: quick?.work as Task['work'] };

    expect(isQuick(task)).toBe(true);
    expect(isQuick(untriaged({ work: { kind: 'make', stage: 'triage', triage: triage() } }))).toBe(false);
  });

  it('should move a quick task to built on a merged green PR, with no spec to ask for it', async () => {
    const task = withPr(
      { ...untriaged(), work: quickStart(untriaged(), NOW, [], PART)?.work as Task['work'] },
      merged(),
    );

    const outcome = await githubMoved(task, { task: null, nudges: [] }, context, none);

    expect(outcome.task?.work.stage).toBe('built');
    expect(outcome.task?.laneId).toBe('built');
  });

  it('should not move a triaged task whose spec does not ask for the build', async () => {
    const task = withPr(untriaged({ work: { kind: 'make', stage: 'work', triage: triage() } }), merged());

    const outcome = await githubMoved(task, { task: null, nudges: [] }, context, none);

    expect(outcome.task).toBeNull();
    expect(outcome.declinedBuild).toBe(true);
  });

  it('should finish a built quick task on its helper’s done, and a worked one through built', () => {
    const working = { ...untriaged(), work: quickStart(untriaged(), NOW, [], PART)?.work as Task['work'] };
    const built = withPr(working, merged());

    const fromWork = quickFinish(working, NOW, true);
    const fromBuilt = quickFinish(
      { ...built, work: { ...built.work, stage: 'built', milestones: { builtAt: NOW } } },
      NOW,
      true,
    );

    expect(fromWork?.map(step => step.to)).toEqual(['built', 'done']);
    expect(fromBuilt?.map(step => step.to)).toEqual(['done']);
    expect(fromWork?.at(-1)?.lane).toBe('done');
  });

  it('should hold a quick task back while one of its PRs is open, and never finish a triaged one', () => {
    const working = { ...untriaged(), work: quickStart(untriaged(), NOW, [], PART)?.work as Task['work'] };

    expect(
      quickFinish(withPr(working, merged({ state: 'open', mergedAt: null, mergeSha: null })), NOW, true),
    ).toBeNull();
    expect(quickFinish(untriaged({ work: { kind: 'make', stage: 'work', triage: triage() } }), NOW, true)).toBeNull();
  });
});

const open = (): PrLink => merged({ state: 'open', mergedAt: null, mergeSha: null });
const closed = (): PrLink => merged({ state: 'closed', mergedAt: null, mergeSha: null });

/** A quick task at work whose PR is open and whose helper has signalled done: the done is on the task, not lost. */
const signalledWhileOpen = (): Task => {
  const working = { ...untriaged(), work: quickStart(untriaged(), NOW, [], PART)?.work as Task['work'] };
  const task = withPr(working, open());
  const recorded = quickRecordDone(task, NOW, true);
  return { ...task, work: recorded as Task['work'] };
};

describe('a done that arrives while a PR is still open is not lost', () => {
  it('should record the done as a typed field, once, and only on a quick task with an open PR', () => {
    const working = { ...untriaged(), work: quickStart(untriaged(), NOW, [], PART)?.work as Task['work'] };
    const task = withPr(working, open());

    const recorded = quickRecordDone(task, NOW, true);

    expect(recorded?.doneSignalledAt).toBe(NOW);
    expect(quickRecordDone({ ...task, work: recorded as Task['work'] }, NOW, true)).toBeNull();
    expect(quickRecordDone(working, NOW, true)).toBeNull();
    expect(quickRecordDone(withPr(working, merged()), NOW, true)).toBeNull();
    expect(
      quickRecordDone(
        withPr({ ...working, dropped: { at: NOW, by: { kind: 'daemon' }, reason: 'x' } } as Task, open()),
        NOW,
        true,
      ),
    ).toBeNull();
    expect(
      quickRecordDone(
        withPr(untriaged({ work: { kind: 'make', stage: 'work', triage: triage() } }), open()),
        NOW,
        true,
      ),
    ).toBeNull();
    expect(
      quickRecordDone(withPr({ ...working, work: { ...working.work, stage: 'spec' } } as Task, open()), NOW, true),
    ).toBeNull();
  });

  it('should owe the finish only when the done is recorded and no PR is open', () => {
    const task = signalledWhileOpen();

    expect(quickDoneOwed(task)).toBe(false);
    expect(quickDoneOwed(withPr(task, merged()))).toBe(true);
    expect(quickDoneOwed(withPr(task, closed()))).toBe(true);
    expect(quickDoneOwed({ ...withPr(task, merged()), work: { ...task.work, stage: 'done' } })).toBe(false);
    expect(quickDoneOwed({ ...withPr(task, merged()), work: { ...task.work, doneSignalledAt: undefined } })).toBe(
      false,
    );
    expect(
      quickDoneOwed({ ...withPr(task, merged()), dropped: { at: NOW, by: { kind: 'daemon' }, reason: 'x' } } as Task),
    ).toBe(false);
  });

  it('should go to Done when the last open PR merges green: start, PR open, signal done, merge', async () => {
    const task = withPr(signalledWhileOpen(), merged());

    const outcome = await githubMoved(task, { task: null, nudges: [] }, context, none);

    expect(outcome.task?.work.stage).toBe('done');
    expect(outcome.task?.laneId).toBe('done');
    expect(outcome.task?.work.spec).toBeUndefined();
    expect(outcome.task?.history.slice(-2).map(each => each.type)).toEqual(['staged', 'staged']);
  });

  it('should go to Done just so when the merge comes while it waits for a slot, and be held back by the same rules', async () => {
    const held = withPr(signalledWhileOpen(), closed());
    const task: Task = { ...held, work: { ...held.work, stage: 'stalled', resumeTo: 'work' } };

    expect(quickDoneOwed(task)).toBe(true);
    const outcome = await githubMoved(task, { task: null, nudges: [] }, context, none);
    expect(outcome.task?.work.stage).toBe('done');
    expect(outcome.task?.work.resumeTo).toBeUndefined();
    const waits = await githubMoved(
      task,
      { task: null, nudges: [] },
      context,
      async () => [{ ref: { id: 'F2' } }] as never,
    );
    expect(waits.task).toBeNull();
  });

  it('should go to Done when its last open PR closes unmerged: start, PR open, signal done, close', async () => {
    const task = withPr(signalledWhileOpen(), closed());

    const outcome = await githubMoved(task, { task: null, nudges: [] }, context, none);

    expect(outcome.task?.work.stage).toBe('done');
    expect(outcome.task?.laneId).toBe('done');
  });

  it('should stay put while another PR of it is still open', async () => {
    const task = signalledWhileOpen();
    const second = { ...task, links: { ...task.links, prs: [merged(), open()] } };

    const outcome = await githubMoved(second, { task: null, nudges: [] }, context, none);

    expect(outcome.task).toBeNull();
  });

  it('should still go to Built, not Done, when it merges green with no done recorded; a later done finishes it', async () => {
    const working = { ...untriaged(), work: quickStart(untriaged(), NOW, [], PART)?.work as Task['work'] };
    const task = withPr(working, merged());

    const outcome = await githubMoved(task, { task: null, nudges: [] }, context, none);
    const built = outcome.task as Task;

    expect(built.work.stage).toBe('built');
    expect(quickDoneOwed(built)).toBe(false);
    expect(quickFinish(built, NOW, true)?.map(step => step.to)).toEqual(['done']);
  });

  it('should leave a triaged task alone: a recorded done is never read on it', async () => {
    const triaged = withPr(
      untriaged({ work: { kind: 'make', stage: 'work', triage: triage(), doneSignalledAt: NOW } }),
      merged(),
    );

    const outcome = await githubMoved(triaged, { task: null, nudges: [] }, context, none);

    expect(quickDoneOwed(triaged)).toBe(false);
    expect(outcome.task).toBeNull();
    expect(outcome.declinedBuild).toBe(true);
  });
});

const unpolled = (): PrLink =>
  merged({ state: 'unknown', checks: 'none', mergedAt: null, mergeSha: null, polledAt: null });

describe('a PR just linked, which GitHub has not answered for yet, holds the done like an open one', () => {
  const working = () => ({ ...untriaged(), work: quickStart(untriaged(), NOW, [], PART)?.work as Task['work'] });

  it('should record the done and hold the task at work while the watch is on', () => {
    const task = withPr(working(), unpolled());

    expect(quickRecordDone(task, NOW, true)?.doneSignalledAt).toBe(NOW);
    expect(quickFinish(task, NOW, true)).toBeNull();
    expect(quickDoneOwed({ ...task, work: { ...task.work, doneSignalledAt: NOW } })).toBe(false);
  });

  it('should finish at once when the watch is off: nothing would ever resolve the row', () => {
    const task = withPr(working(), unpolled());

    expect(quickRecordDone(task, NOW, false)).toBeNull();
    expect(quickFinish(task, NOW, false)?.map(step => step.to)).toEqual(['built', 'done']);
    // A polled open PR still holds it, watch or no watch.
    expect(quickFinish(withPr(working(), open()), NOW, false)).toBeNull();
    expect(quickRecordDone(withPr(working(), open()), NOW, false)?.doneSignalledAt).toBe(NOW);
  });

  it('should go to Done when the first poll says merged green: link, signal done, poll', async () => {
    const linked = withPr(working(), unpolled());
    const recorded = { ...linked, work: quickRecordDone(linked, NOW, true) as Task['work'] };

    const outcome = await githubMoved(withPr(recorded, merged()), { task: null, nudges: [] }, context, none);

    expect(outcome.task?.work.stage).toBe('done');
  });
});
