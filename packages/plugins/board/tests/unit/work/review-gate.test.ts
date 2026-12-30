import { describe, it } from 'bun:test';
import should from 'should';
import { type PrLink, type Task, type TaskId, type WorkBlock, workSpecOf } from '../../../contract/index.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import { isUnreviewed, type ReviewStanding, roundStartLine } from '../../../daemon/lib/work/review-gate.ts';
import { correctedWork } from '../../../daemon/lib/work/stage-correction.ts';
import { stagedWork } from '../../../daemon/lib/work/stage-rules.ts';
import { boardTask, DIRECTORY, NOW } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const SHA = 'b'.repeat(40);
const MERGED_GREEN = [
  '# Make spec',
  '',
  '## Goal',
  '',
  'Ship it.',
  '',
  '## Built check',
  '',
  'merged green',
  '',
  '## Proven check',
  '',
  'none',
].join('\n');
const OWNER = { kind: 'owner' } as const;
const LEAD = { kind: 'ferret', ferret: 'lead' } as const;
/** A helper that only holds the card (its lead is `lead`): it moves nothing. */
const HELPER = { kind: 'ferret', ferret: 'child' } as const;
const HOLDERS = { helpers: DIRECTORY } as const;
/** F12 as the helper `child` holds it. */
const held = (work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  make(work, { assignee: 'child', ...over });
const approved = (version: number) =>
  workSpecOf({ version, markdown: '## Goal\n\nit is said\n', approved: { via: 'owner', at: NOW, by: 'owner' } });

/** F12, a make task at work with spec version 2 approved, held by `lead`. */
const make = (work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  boardTask({
    id: 'F12',
    owner: 'lead',
    assignee: 'lead',
    work: { kind: 'make', stage: 'work', triage: triage({ size: 'small' }), spec: approved(2), ...work },
    ...over,
  });

const stored = (world: ReturnType<typeof workWorld>): Task => world.store.cards.get('F12' as TaskId) as Task;
const stage = (world: ReturnType<typeof workWorld>): string => stored(world).work.stage;

const refusalOf = async (work: Promise<unknown>): Promise<BoardError> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof BoardError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

const NONE: ReviewStanding = { kind: 'none' };
const PASSED = (specVersion: number): ReviewStanding => ({ kind: 'passed', specVersion });

describe('the rule: a make task goes to built with a look by somebody else, or its story says that it had none', () => {
  it('should name the rounds command letter for letter', () => {
    should(roundStartLine('F12')).equal(
      'fy round start F12 --folder <path> --builder <builder-runtime> --reviewer <reviewer-runtime>',
    );
  });

  it('should count a pass only for the spec version that stands', () => {
    should(isUnreviewed(make(), 'built', NONE)).be.true();
    should(isUnreviewed(make(), 'built', PASSED(2))).be.false();
    should(isUnreviewed(make(), 'built', PASSED(1))).be.true();
  });

  it('should never take an unreadable file for a pass, and say nothing while Loops is off', () => {
    should(isUnreviewed(make(), 'built', { kind: 'unreadable' })).be.true();
    should(isUnreviewed(make(), 'built', { kind: 'off' })).be.false();
  });

  it('should leave out a quick task, another kind and a task past work, and take a tiny one of high risk like any other', () => {
    should(isUnreviewed(make({ triage: triage({ quick: true }) }), 'built', NONE)).be.false();
    const risky = triage({ size: 'tiny', risk: { level: 'high', tags: [] } });
    should(isUnreviewed(make({ triage: risky }), 'built', NONE)).be.true();
    should(isUnreviewed(make({ kind: 'act', triage: triage({ kind: 'act' }) }), 'done', NONE)).be.false();
    should(isUnreviewed(make({ stage: 'built' }), 'done', NONE)).be.false();
    should(isUnreviewed(make({ stage: 'built' }), 'proven', NONE)).be.false();
  });

  it('should be asked only when the caller hands a standing: the owner and the rounds hand none', () => {
    should(stagedWork(make(), { stage: 'built' }, NOW).ok).be.true();
    const asked = correctedWork(make(), { stage: 'built' }, NOW, { review: NONE });
    should(asked.ok && asked.value.without).deepEqual(['a look by anybody else']);
  });

  it('should ask a tiny and clear task for no look where no review can run, and every other one', () => {
    for (const noRounds of ['one-runtime', 'no-git', 'empty-part'] as const) {
      should(isUnreviewed(make({ triage: triage({ size: 'tiny' }) }), 'built', { kind: 'none', noRounds })).be.false();
      should(isUnreviewed(make(), 'built', { kind: 'none', noRounds })).be.true();
    }
    const tagged = triage({ size: 'tiny', risk: { level: 'low', tags: ['data'] } });
    should(isUnreviewed(make({ triage: tagged }), 'built', { kind: 'none', noRounds: 'no-git' })).be.true();
    should(isUnreviewed(make({ triage: triage({ size: 'tiny' }) }), 'built', NONE)).be.true();
  });

  it('should ask a plan the merge builds for its merge', () => {
    should(isUnreviewed(make(), 'built', { kind: 'merge-built', merged: false })).be.true();
    should(isUnreviewed(make(), 'built', { kind: 'merge-built', merged: true })).be.false();
    const asked = correctedWork(make(), { stage: 'built' }, NOW, { review: { kind: 'merge-built', merged: false } });
    should(asked.ok && asked.value.without).deepEqual(['its merge']);
  });
});

describe('the door: fy task stage built', () => {
  it('should refuse a helper that only holds the card and leave the task at work', async () => {
    const world = workWorld([held()], HOLDERS);
    world.reviews.mode = 'on';

    const error = await refusalOf(world.work.move('F12' as TaskId, { stage: 'built' }, HELPER));

    should(error.message).containEql('only who leads &F12 moves it, so tell your lead');
    should(stage(world)).equal('work');
  });

  it('should let the LEAD go, and say what is missing: nobody else has looked at it', async () => {
    const world = workWorld([make()], HOLDERS);
    world.reviews.mode = 'on';

    const moved = await world.work.move('F12' as TaskId, { stage: 'built' }, LEAD);

    should(stage(world)).equal('built');
    should(moved.next).containEql('Moved without a look by anybody else');
  });

  it('should count a look once a round passed, which moves nothing, and keep the move for the owner without one', async () => {
    const passed = workWorld([make()], HOLDERS);
    passed.reviews.mode = 'on';
    await passed.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 2 });
    should(stage(passed)).equal('work');
    should(passed.reviews.rows.get('F12')?.specVersion).equal(2);
    should((await passed.work.move('F12' as TaskId, { stage: 'built' }, LEAD)).next).be.undefined();
    should(stage(passed)).equal('built');

    const owner = workWorld([make()]);
    owner.reviews.mode = 'on';
    await owner.work.move('F12' as TaskId, { stage: 'built' }, OWNER);
    should(stage(owner)).equal('built');
  });

  it('should not count the pass of a plan that was replaced since', async () => {
    const world = workWorld([make()], HOLDERS);
    world.reviews.mode = 'on';
    await world.reviews.mark('F12' as TaskId, { specVersion: 1, sha: SHA, at: NOW });

    should((await world.work.move('F12' as TaskId, { stage: 'built' }, LEAD)).next).containEql(
      'Moved without a look by anybody else',
    );
    should(stage(world)).equal('built');
  });

  it('should keep a pass also while the task waits on another, so the lead moves it when the wait is over', async () => {
    const blocker = boardTask({ id: 'F1', work: { kind: 'make', stage: 'work' } });
    const waiting = make({}, { dependsOn: [{ task: { id: 'F1' }, until: 'build-after' }] });
    const world = workWorld([blocker, waiting]);
    world.reviews.mode = 'on';

    await world.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 2 });
    should(stage(world)).equal('work');
    should(world.reviews.rows.get('F12')?.specVersion).equal(2);

    world.store.cards.set('F12' as TaskId, { ...stored(world), dependsOn: [] });
    await world.work.move('F12' as TaskId, { stage: 'built' }, LEAD);
    should(stage(world)).equal('built');
  });

  it('should say nothing of a quick task or on a machine with Loops off, and say it of a tiny task of high risk', async () => {
    const quick = workWorld([make({ triage: triage({ quick: true }) })]);
    quick.reviews.mode = 'on';
    should((await quick.work.move('F12' as TaskId, { stage: 'built' }, LEAD)).next).be.undefined();
    should(stage(quick)).equal('built');
    const tiny = workWorld([make({ triage: triage({ size: 'tiny', risk: { level: 'high', tags: [] } }) })], HOLDERS);
    tiny.reviews.mode = 'on';
    should((await tiny.work.move('F12' as TaskId, { stage: 'built' }, LEAD)).next).containEql('Moved without a look');
    const off = workWorld([make()]);
    should((await off.work.move('F12' as TaskId, { stage: 'built' }, LEAD)).next).be.undefined();
    should(stage(off)).equal('built');
  });

  it('should go when the marks cannot be read, and never take that for a pass', async () => {
    const lead = workWorld([make()], HOLDERS);
    lead.reviews.mode = 'unreadable';
    should((await lead.work.move('F12' as TaskId, { stage: 'built' }, LEAD)).next).containEql('Moved without');
    should(stage(lead)).equal('built');
  });

  it('should keep today’s way for a task that already stands at built', async () => {
    const world = workWorld([make({ stage: 'built', milestones: { builtAt: NOW } })]);
    world.reviews.mode = 'on';

    await world.work.move('F12' as TaskId, { stage: 'done' }, LEAD);

    should(stage(world)).equal('done');
  });
});

describe('the rounds’ pass writes its mark', () => {
  it('should mark a task that stands at built already', async () => {
    const world = workWorld([make({ stage: 'built', milestones: { builtAt: NOW } })]);
    world.reviews.mode = 'on';

    await world.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 2 });

    should(world.reviews.rows.get('F12')?.sha).equal(SHA);
  });

  it('should write no mark for a spec version that does not stand', async () => {
    const world = workWorld([make()]);
    world.reviews.mode = 'on';
    await refusalOf(world.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 1 }));
    should(world.reviews.rows.size).equal(0);
  });

  it('should throw when the mark cannot be written, so the pass is told again and is not lost', async () => {
    const world = workWorld([make()]);
    world.reviews.mode = 'write-fails';

    let failure: unknown;
    try {
      await world.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 2 });
    } catch (error) {
      failure = error;
    }

    should(String(failure)).containEql('cannot be written');
    should(stage(world)).equal('work');
  });
});

describe('the door for a plan the merge builds', () => {
  const pr = (overrides: Partial<PrLink> = {}): PrLink => ({
    url: 'https://github.com/o/r/pull/1',
    number: 1,
    repo: 'o/r',
    state: 'merged',
    draft: false,
    checks: 'none',
    checksRevision: 'c'.repeat(40),
    mergedAt: NOW,
    mergeSha: 'a'.repeat(40),
    releasedIn: null,
    polledAt: NOW,
    // Linked under the spec version that stands (an older one's PR is history, never a live PR of this task).
    specVersion: 2,
    ...overrides,
  });
  const withPrs = (prs: readonly PrLink[]): Task => {
    const base = make({
      spec: workSpecOf({ version: 2, markdown: MERGED_GREEN, approved: { via: 'owner', at: NOW, by: 'owner' } }),
    });
    return { ...base, links: { ...base.links, prs: [...prs] } };
  };

  it('should let the lead move it when every pull request is merged, though its checks never read as passing', async () => {
    const world = workWorld([withPrs([pr()])]);
    world.reviews.mode = 'on';

    await world.work.move('F12' as TaskId, { stage: 'built' }, LEAD);

    should(stage(world)).equal('built');
    should(world.reviews.rows.size).equal(0);
  });

  it('should let a closed unmerged pull request go, as the watcher does: one closed and one merged may move', async () => {
    const world = workWorld([
      withPrs([
        pr(),
        pr({ number: 2, url: 'https://github.com/o/r/pull/2', state: 'closed', mergedAt: null, mergeSha: null }),
      ]),
    ]);
    world.reviews.mode = 'on';

    await world.work.move('F12' as TaskId, { stage: 'built' }, LEAD);

    should(stage(world)).equal('built');
  });

  it('should say that the merge is missing while a pull request is open, when only closed ones are left, or when there is none', async () => {
    const closed = pr({ state: 'closed', mergedAt: null, mergeSha: null });
    const open = pr({ number: 2, url: 'https://github.com/o/r/pull/2', state: 'open', mergedAt: null, mergeSha: null });
    for (const prs of [[open], [pr(), open], [closed], []]) {
      const lead = workWorld([withPrs(prs)], HOLDERS);
      lead.reviews.mode = 'on';
      should((await lead.work.move('F12' as TaskId, { stage: 'built' }, LEAD)).next).containEql(
        'Moved without its merge',
      );
      should(stage(lead)).equal('built');
    }
  });
});
