import { describe, expect, it } from 'bun:test';
import { type PrLink, PrLinkSchema, type Task } from '../../../contract/index.ts';
import { githubMoved } from '../../../daemon/lib/work/github-moves.ts';
import { isQuick, quickFinish, quickStart } from '../../../daemon/lib/work/quick-path.ts';
import { stagedWork } from '../../../daemon/lib/work/stage-rules.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { triage } from './fixtures.ts';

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
    const started = quickStart(untriaged(), NOW);

    expect(started?.from).toBe('triage');
    expect(started?.to).toBe('work');
    expect(started?.lane).toBe('doing');
    expect(started?.reason).toBe('started without triage');
    expect(started?.work.spec).toBeUndefined();
    expect(started?.work.triage).toMatchObject({ size: 'tiny', quick: true, discovery: null });
  });

  it('should leave a task someone triaged alone, and still need its spec to reach work', () => {
    const triaged = untriaged({ work: { kind: 'make', stage: 'triage', triage: triage() } });

    expect(quickStart(triaged, NOW)).toBeNull();
    const refused = stagedWork(triaged, { stage: 'work' }, NOW);
    expect(refused.ok).toBe(false);
  });

  it('should let no one but the Board write the quick mark: a person’s triage never carries it', () => {
    const quick = quickStart(untriaged(), NOW);
    const task = { ...untriaged(), work: quick?.work as Task['work'] };

    expect(isQuick(task)).toBe(true);
    expect(isQuick(untriaged({ work: { kind: 'make', stage: 'triage', triage: triage() } }))).toBe(false);
  });

  it('should move a quick task to built on a merged green PR, with no spec to ask for it', async () => {
    const task = withPr({ ...untriaged(), work: quickStart(untriaged(), NOW)?.work as Task['work'] }, merged());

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
    const working = { ...untriaged(), work: quickStart(untriaged(), NOW)?.work as Task['work'] };
    const built = withPr(working, merged());

    const fromWork = quickFinish(working, NOW);
    const fromBuilt = quickFinish(
      { ...built, work: { ...built.work, stage: 'built', milestones: { builtAt: NOW } } },
      NOW,
    );

    expect(fromWork?.map(step => step.to)).toEqual(['built', 'done']);
    expect(fromBuilt?.map(step => step.to)).toEqual(['done']);
    expect(fromWork?.at(-1)?.lane).toBe('done');
  });

  it('should hold a quick task back while one of its PRs is open, and never finish a triaged one', () => {
    const working = { ...untriaged(), work: quickStart(untriaged(), NOW)?.work as Task['work'] };

    expect(quickFinish(withPr(working, merged({ state: 'open', mergedAt: null, mergeSha: null })), NOW)).toBeNull();
    expect(quickFinish(untriaged({ work: { kind: 'make', stage: 'work', triage: triage() } }), NOW)).toBeNull();
  });
});
