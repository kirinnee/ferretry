import { describe, it } from 'bun:test';
import should from 'should';
import { type PrLink, type Task, type TaskId, type WorkBlock, workSpecOf } from '../../../contract/index.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import {
  type ReviewStanding,
  nobodyLookedWords,
  reviewRefusal,
  roundStartLine,
  standingKey,
  unreviewedDoneWords,
} from '../../../daemon/lib/work/review-gate.ts';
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
/** A helper that only holds the card (its lead is `lead`): the wall holds it, and holds nothing of a lead. */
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

describe('the rule: a ferret does not build a task nobody else has looked at', () => {
  it('should refuse work → built with the one next step, the rounds command letter for letter', () => {
    const refused = reviewRefusal(make(), 'built', NONE);

    should(refused).equal(
      'nobody else has looked at &F12 yet: start its rounds, they move it to built when they pass (fy round start F12 --folder <path> --builder <builder-runtime> --reviewer <reviewer-runtime>). If your change is already committed, take back your own commits of this task first (git revert, by name; never a reset, push nothing unsaid; if a revert clashes, leave everything as it is and say so): the rounds build it from the plan',
    );
    should(roundStartLine('F12')).equal(
      'fy round start F12 --folder <path> --builder <builder-runtime> --reviewer <reviewer-runtime>',
    );
    should(nobodyLookedWords('F12')).equal(refused);
  });

  it('should let it through when rounds passed for the spec version that stands', () => {
    should(reviewRefusal(make(), 'built', PASSED(2))).be.null();
  });

  it('should refuse when rounds passed for version 1 and version 2 stands', () => {
    should(reviewRefusal(make(), 'built', PASSED(1))).containEql('nobody else has looked at &F12');
  });

  it('should never take an unreadable file for a pass', () => {
    should(reviewRefusal(make(), 'built', { kind: 'unreadable' })).equal(
      "whether &F12 was reviewed cannot be read: the board's file state/board/reviews.json is unreadable, so ask the owner to look at it",
    );
  });

  it('should hold nobody while Loops is off: there are no rounds', () => {
    should(reviewRefusal(make(), 'built', { kind: 'off' })).be.null();
  });

  it('should leave a quick task, another kind and a task past work as they are, and hold a tiny task like any other', () => {
    should(reviewRefusal(make({ triage: triage({ quick: true }) }), 'built', NONE)).be.null();
    should(
      reviewRefusal(make({ triage: triage({ size: 'tiny', risk: { level: 'high', tags: [] } }) }), 'built', NONE),
    ).containEql('nobody else has looked at &F12');
    should(reviewRefusal(make({ kind: 'act', triage: triage({ kind: 'act' }) }), 'done', NONE)).be.null();
    should(reviewRefusal(make({ stage: 'built' }), 'done', NONE)).be.null();
    should(reviewRefusal(make({ stage: 'built' }), 'proven', NONE)).be.null();
  });

  it('should be asked only when the caller hands a standing: the owner, a merge and the rounds hand none', () => {
    const task = make();

    should(stagedWork(task, { stage: 'built' }, NOW).ok).be.true();
    const asked = correctedWork(task, { stage: 'built' }, NOW, { review: NONE });
    should(asked.ok).be.false();
    if (!asked.ok) should(asked.error.message).containEql('start its rounds');
  });

  it('should tell a done at work the same one next step, and nothing when it is fine', () => {
    should(unreviewedDoneWords(make(), NONE)).equal(nobodyLookedWords('F12'));
    should(unreviewedDoneWords(make(), PASSED(2))).be.null();
    should(unreviewedDoneWords(make(), { kind: 'off' })).be.null();
    should(unreviewedDoneWords(make({ triage: triage({ quick: true }) }), NONE)).be.null();
    should(unreviewedDoneWords(make({ stage: 'built' }), NONE)).be.null();
    should(unreviewedDoneWords(make(), { kind: 'unreadable' })).containEql('state/board/reviews.json is unreadable');
  });
});

describe('the door: fy task stage built', () => {
  it('should refuse a helper that only holds the card and leave the task at work (the case seen with real models)', async () => {
    const world = workWorld([held()], HOLDERS);
    world.reviews.mode = 'on';

    const error = await refusalOf(world.work.move('F12' as TaskId, { stage: 'built' }, HELPER));

    should(error.message).containEql('nobody else has looked at &F12 yet');
    should(error.message).containEql('fy round start F12 --folder <path>');
    should(stage(world)).equal('work');
  });

  it('should let the LEAD go, and say what is missing: nobody else has looked at it', async () => {
    const world = workWorld([make()], HOLDERS);
    world.reviews.mode = 'on';

    const moved = await world.work.move('F12' as TaskId, { stage: 'built' }, LEAD);

    should(stage(world)).equal('built');
    should(moved.next).containEql('Moved without a look by anybody else');
  });

  it('should move it once a round passed, and keep the move for the owner without one', async () => {
    const passed = workWorld([make()]);
    passed.reviews.mode = 'on';
    await passed.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 2 });
    should(stage(passed)).equal('built');
    should(passed.reviews.rows.get('F12')?.specVersion).equal(2);

    const owner = workWorld([make()]);
    owner.reviews.mode = 'on';
    await owner.work.move('F12' as TaskId, { stage: 'built' }, OWNER);
    should(stage(owner)).equal('built');
  });

  it('should refuse again when the spec was replaced after the pass', async () => {
    const world = workWorld([held()], HOLDERS);
    world.reviews.mode = 'on';
    await world.reviews.mark('F12' as TaskId, { specVersion: 1, sha: SHA, at: NOW });

    const error = await refusalOf(world.work.move('F12' as TaskId, { stage: 'built' }, HELPER));

    should(error.message).containEql('nobody else has looked at &F12');
    should(stage(world)).equal('work');
    // The lead goes on, and reads that the pass of the older plan does not count.
    await world.work.move('F12' as TaskId, { stage: 'built' }, LEAD);
    should(stage(world)).equal('built');
  });

  it('should keep a pass that an open wait refused, so the lead moves it by hand when the wait is over', async () => {
    const blocker = boardTask({ id: 'F1', work: { kind: 'make', stage: 'work' } });
    const waiting = make({}, { dependsOn: [{ task: { id: 'F1' }, until: 'build-after' }] });
    const world = workWorld([blocker, waiting]);
    world.reviews.mode = 'on';

    const refused = await refusalOf(world.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 2 }));
    should(refused.code).equal('blocked-by');
    should(stage(world)).equal('work');
    should(world.reviews.rows.get('F12')?.specVersion).equal(2);

    world.store.cards.set('F12' as TaskId, { ...stored(world), dependsOn: [] });
    await world.work.move('F12' as TaskId, { stage: 'built' }, LEAD);
    should(stage(world)).equal('built');
  });

  it('should leave a quick task and a Loops-off machine as they are, and hold a tiny task of high risk', async () => {
    const quick = workWorld([make({ triage: triage({ quick: true }) })]);
    quick.reviews.mode = 'on';
    await quick.work.move('F12' as TaskId, { stage: 'built' }, LEAD);
    should(stage(quick)).equal('built');
    const tiny = workWorld([held({ triage: triage({ size: 'tiny', risk: { level: 'high', tags: [] } }) })], HOLDERS);
    tiny.reviews.mode = 'on';
    await refusalOf(tiny.work.move('F12' as TaskId, { stage: 'built' }, HELPER));
    should(stage(tiny)).equal('work');
    const off = workWorld([make()]);
    await off.work.move('F12' as TaskId, { stage: 'built' }, LEAD);
    should(stage(off)).equal('built');
  });

  it('should refuse with its own words when the marks cannot be read, never take it for a pass', async () => {
    const world = workWorld([held()], HOLDERS);
    world.reviews.mode = 'unreadable';

    const error = await refusalOf(world.work.move('F12' as TaskId, { stage: 'built' }, HELPER));

    should(error.message).containEql('state/board/reviews.json is unreadable');
    should(stage(world)).equal('work');
    // A lead is not held by a file it cannot read: it goes, and the answer says it moved without a look.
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
  it('should mark a task a merge or the owner built before the pass arrived, and answer already', async () => {
    const world = workWorld([make({ stage: 'built', milestones: { builtAt: NOW } })]);
    world.reviews.mode = 'on';

    const answer = await world.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 2 });

    should(answer).deepEqual({ outcome: 'already', stage: 'built' });
    should(world.reviews.rows.get('F12')?.sha).equal(SHA);
  });

  it('should write no mark for a spec version that does not stand, nor for a deadline that passed', async () => {
    const world = workWorld([make()]);
    world.reviews.mode = 'on';
    await refusalOf(world.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 1 }));
    should(world.reviews.rows.size).equal(0);

    const late = workWorld([make({ deadline: '2000-01-01T00:00:00.000Z' })]);
    late.reviews.mode = 'on';
    await refusalOf(late.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 2 }));
    should(late.reviews.rows.size).equal(0);
  });

  it('should still build a task whose mark cannot be written: the pass is the proof', async () => {
    const world = workWorld([make()]);
    world.reviews.mode = 'write-fails';

    const answer = await world.rounds.passed('F12' as TaskId, { sha: SHA, specVersion: 2 });

    should(answer).deepEqual({ outcome: 'moved', stage: 'built' });
  });

  it('should throw the failed mark when a wait refused the move, so the pass is asked again and the mark is not lost', async () => {
    const blocker = boardTask({ id: 'F1', work: { kind: 'make', stage: 'work' } });
    const waiting = make({}, { dependsOn: [{ task: { id: 'F1' }, until: 'build-after' }] });
    const world = workWorld([blocker, waiting]);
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

describe('when it is known that no review can run here', () => {
  it('should say why, tell the helper to tell its lead, and never guess when nothing is known', () => {
    const words = reviewRefusal(make(), 'built', { kind: 'none', noRounds: 'one-runtime' });

    should(words).containEql('no review can run here: only one runtime is set up');
    should(words).containEql('a lead moves it');
    should(reviewRefusal(make(), 'built', { kind: 'none', noRounds: 'no-git' })).containEql('the folder has no git');
    should(reviewRefusal(make(), 'built', { kind: 'none', noRounds: 'empty-part' })).containEql(
      'its own part of the plan is empty',
    );
    should(unreviewedDoneWords(make(), { kind: 'none', noRounds: 'no-git' })).containEql('no review can run here');
  });
});

describe('a tiny, clear task where no review can run goes straight on, with no loop', () => {
  const tiny = (): Task => make({ triage: triage({ size: 'tiny' }) });
  it('should let a tiny and clear task through for every reason in a move, and say in a done the one next step', () => {
    for (const noRounds of ['one-runtime', 'no-git', 'empty-part'] as const) {
      should(reviewRefusal(tiny(), 'built', { kind: 'none', noRounds })).equal(null);
      should(unreviewedDoneWords(tiny(), { kind: 'none', noRounds })).equal(
        'no review can run here and it needs none: finish it with `fy task stage F12 built --reason "<what you checked>"`. If the owner asked for a loop, tell the owner why none could run: "You asked for a loop. None could run: <why>."',
      );
    }
  });
  it('should say nothing of a done once the task is built: the rule holds only at work', () => {
    const built = make({ stage: 'built', triage: triage({ size: 'tiny' }) });
    should(unreviewedDoneWords(built, { kind: 'none', noRounds: 'no-git' })).equal(null);
  });
  it('should hold a small task as before, and a tiny one when a review is possible or nobody knows', () => {
    const small = make({ triage: triage({ size: 'small' }) });
    should(reviewRefusal(small, 'built', { kind: 'none', noRounds: 'one-runtime' })).containEql('a lead moves it');
    should(reviewRefusal(tiny(), 'built', { kind: 'none' })).equal(nobodyLookedWords('F12'));
    should(unreviewedDoneWords(tiny(), { kind: 'none' })).equal(nobodyLookedWords('F12'));
  });
  it('should hold a tiny task that carries a risk tag: it is not clear', () => {
    const tagged = make({ triage: triage({ size: 'tiny', risk: { level: 'low', tags: ['data'] } }) });
    should(reviewRefusal(tagged, 'built', { kind: 'none', noRounds: 'no-git' })).containEql('a lead moves it');
  });
});

describe('a plan the merge builds: no round reads it, so no revert and no rounds line', () => {
  const merged = (): Task =>
    make({
      spec: workSpecOf({ version: 2, markdown: MERGED_GREEN, approved: { via: 'owner', at: NOW, by: 'owner' } }),
    });

  it('should hold it until every pull request is merged, naming the merge and never the rounds or a revert', () => {
    const words = reviewRefusal(merged(), 'built', { kind: 'merge-built', merged: false });

    should(words).equal("&F12's plan is built by the merge: wait for its pull request to be merged green");
    should(unreviewedDoneWords(merged(), { kind: 'merge-built', merged: false })).equal(words);
  });

  it('should let a ferret move it, as today, once every pull request is merged, with no mark', () => {
    should(reviewRefusal(merged(), 'built', { kind: 'merge-built', merged: true })).be.null();
    should(unreviewedDoneWords(merged(), { kind: 'merge-built', merged: true })).be.null();
  });
});

describe('the key of a done told again', () => {
  it('should differ with the kind of answer and with a known reason', () => {
    should(standingKey({ kind: 'none' })).equal('none');
    should(standingKey({ kind: 'none', noRounds: 'no-git' })).equal('none-no-git');
    should(standingKey({ kind: 'unreadable' })).equal('unreadable');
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

  it('should hold it while a pull request is open, when only closed ones are left, or when there is none', async () => {
    const closed = pr({ state: 'closed', mergedAt: null, mergeSha: null });
    const open = pr({ number: 2, url: 'https://github.com/o/r/pull/2', state: 'open', mergedAt: null, mergeSha: null });
    for (const prs of [[open], [pr(), open], [closed], []]) {
      const world = workWorld([{ ...withPrs(prs), assignee: 'child' }], HOLDERS);
      world.reviews.mode = 'on';

      const error = await refusalOf(world.work.move('F12' as TaskId, { stage: 'built' }, HELPER));

      should(error.message).containEql('plan is built by the merge');
      should(error.message).not.containEql('git revert');
      should(stage(world)).equal('work');
      // The lead goes on, and reads that the merge is not there yet.
      const lead = workWorld([withPrs(prs)], HOLDERS);
      lead.reviews.mode = 'on';
      should((await lead.work.move('F12' as TaskId, { stage: 'built' }, LEAD)).next).containEql(
        'Moved without its merge',
      );
      should(stage(lead)).equal('built');
    }
  });
});
