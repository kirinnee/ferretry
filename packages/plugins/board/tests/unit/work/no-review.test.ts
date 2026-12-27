import { describe, it } from 'bun:test';
import should from 'should';
import type { Task, WorkStageRequest } from '../../../contract/index.ts';
import { BoardError, BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import {
  ACCEPT,
  type ItemState,
  LEAVE_OPEN,
  noReviewEntry,
  NoReviewService,
  parseNoReviewEntry,
  REVIEW_IT,
} from '../../../daemon/lib/work/no-review-service.ts';
import type { RoundsHere } from '../../../daemon/lib/work/no-rounds.ts';
import type { RealChange } from '../../../daemon/lib/work/real-change.ts';
import {
  type AskedWhy,
  type NoRoundsWhy,
  type ReviewStanding,
  reviewRefusal,
  unreviewedDoneWords,
} from '../../../daemon/lib/work/review-gate.ts';
import { reviewStandingOf } from '../../../daemon/lib/work/review-marks.ts';
import { APPROVED_SPEC, workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const SHA = 'a'.repeat(40);
const LATER = 'b'.repeat(40);
const committed = (...commits: string[]): RealChange => ({
  kind: 'read',
  commits,
  files: [{ path: 'src/badge.ts', lines: 4 }],
  uncommitted: [],
  others: [],
});
const none = (why: NoRoundsWhy, change: RealChange = committed(SHA)): RoundsHere => ({ kind: 'none', why, change });
const NO_GIT: RealChange = { kind: 'unread', lacks: 'git', why: 'the folder has no git' };
const FERRET = { kind: 'ferret', ferret: 'lead' } as const;
const FIRST = 'no-review:F1:v1:one-runtime:aaaaaaaaaa';
const CASE = { id: 'F1' as never, version: 1, why: 'one-runtime', at: 'aaaaaaaaaa' } as const;

/** One make task at work under an approved plan, on a machine where no review can run, and everything the service says and does. */
const rig = (task: Partial<Task> = {}) => {
  const world = {
    task: workTask({ spec: APPROVED_SPEC }, { id: 'F1' as never, owner: 'lead', assignee: 'child', ...task }) as
      | Task
      | undefined,
    standing: { kind: 'none' } as ReviewStanding,
    here: none('one-runtime'),
    committed: committed(SHA),
    looks: 0,
    otherwise: undefined as Error | undefined,
    raiseFails: false,
    moveFails: undefined as Error | undefined,
    openFails: false,
    items: new Map<string, ItemState>(),
    raised: [] as { entry: string; why: AskedWhy }[],
    closed: [] as string[],
    moves: [] as { request: WorkStageRequest; requestId: string }[],
    notes: [] as string[],
    noteFails: false,
    tellFails: false,
    told: [] as { text: string; key: string; start: boolean }[],
    warned: [] as string[],
  };
  const ports: ConstructorParameters<typeof NoReviewService>[0] = {
    get: async () => world.task,
    standing: async () => world.standing,
    rounds: async () => {
      world.looks += 1;
      return world.here;
    },
    change: async () => world.committed,
    otherwiseRefused: async () => world.otherwise,
    items: {
      raise: async (entry, _task, why) => {
        if (world.raiseFails) throw new Error('asks is down');
        world.raised.push({ entry, why });
        world.items.set(entry, 'open');
      },
      state: async entry => world.items.get(entry) ?? 'none',
      openUnder: async prefix => {
        if (world.openFails) throw new Error('asks is down');
        return [...world.items]
          .filter(([entry, state]) => state === 'open' && entry.startsWith(prefix))
          .map(([entry]) => ({
            entry,
            close: async () => {
              world.items.set(entry, 'again');
              world.closed.push(entry);
            },
          }));
      },
    },
    moveAsOwner: async (_id, request, requestId) => {
      if (world.moveFails !== undefined) throw world.moveFails;
      world.moves.push({ request, requestId });
      if (world.task !== undefined)
        world.task = { ...world.task, work: { ...world.task.work, stage: request.stage } } as Task;
    },
    note: async (_id, text) => {
      if (world.noteFails) throw new Error('the disk is full');
      world.notes.push(text);
    },
    tell: async (_task, text, key, start) => {
      if (world.tellFails) throw new Error('the ferret cannot be reached');
      if (!world.told.some(each => each.key === key)) world.told.push({ text, key, start });
    },
    warn: message => void world.warned.push(message),
  };
  /** `restarted`: the same Board after a restart, which remembers nothing. */
  return { world, service: new NoReviewService(ports), restarted: () => new NoReviewService(ports) };
};
const refusalOf = async (work: Promise<unknown>): Promise<Error> => {
  try {
    await work;
  } catch (error) {
    return error as Error;
  }
  throw new Error('nothing was refused');
};
const id = 'F1' as never;

describe('no review can run here: what the owner is asked', () => {
  it('should raise one item for one case, however often the ferret says it, for each reason', async () => {
    for (const why of ['one-runtime', 'no-git', 'empty-part'] as const) {
      const { world, service } = rig();
      world.here = none(why);
      await service.beforeRefusal(id);
      await service.beforeMove(id, { stage: 'built', reason: 'done' }, FERRET);
      should(world.raised).deepEqual([{ entry: `no-review:F1:v1:${why}:aaaaaaaaaa`, why }]);
      should(service.owned(id)).equal(why);
    }
  });

  it('should count his earlier yes to the same work after a step back, and ask anew for work that may be another', async () => {
    const at = '2026-01-01T00:00:00.000Z';
    const lead = { kind: 'ferret', ferret: 'lead', name: 'lead' };
    const history = [
      { seq: 1, at, actor: lead, type: 'created', laneId: 'new' },
      { seq: 2, at, actor: lead, type: 'staged', from: 'built', to: 'work', reason: 'the wrong folder', lane: 'doing' },
    ] as never;
    const entry = 'no-review:F1:v1:one-runtime:aaaaaaaaaa';

    const same = rig({ history });
    same.world.items.set(entry, 'accepted');
    should(await same.service.beforeRefusal(id)).be.true();
    should(same.world.moves).deepEqual([
      {
        request: { stage: 'built', reason: 'the owner accepted the same work without a review before' },
        requestId: `board.no-review.${entry}.2`,
      },
    ]);
    should(same.world.raised).be.empty();

    // Something lies in the folder uncommitted: nobody can say that it is the same work.
    const more = rig({ history });
    more.world.items.set(entry, 'accepted');
    more.world.here = none('one-runtime', { ...committed(SHA), uncommitted: ['src/new.ts'] } as never);
    await more.service.beforeRefusal(id);
    should(more.world.moves).be.empty();
    should(more.world.raised.map(each => each.entry)).deepEqual([`${entry}:2`]);
  });

  it('should ask nobody for a tiny, clear task: it goes straight on, and the gate learns the reason', async () => {
    for (const why of ['one-runtime', 'no-git', 'empty-part'] as const) {
      const { world, service } = rig({
        work: { ...workTask({ spec: APPROVED_SPEC }).work, triage: triage({ size: 'tiny' }) },
      });
      world.here = none(why);
      should(await service.beforeRefusal(id)).be.true();
      should(world.raised).be.empty();
      should(service.owned(id)).equal(why);
    }
  });

  describe('with the real gate reading the note the service keeps (a done, then the move to built)', () => {
    /** What the gate reads: no pass, and the reason only while the service holds its note. */
    const gate = (
      world: { task: Task | undefined },
      service: NoReviewService,
    ): { refusal: string | null; done: string | null } => {
      const noRounds = service.owned(id);
      const standing: ReviewStanding = noRounds === undefined ? { kind: 'none' } : { kind: 'none', noRounds };
      return {
        refusal: reviewRefusal(world.task as Task, 'built', standing),
        done: unreviewedDoneWords(world.task as Task, standing),
      };
    };
    const tinyRig = () => {
      const made = rig({ work: { ...workTask({ spec: APPROVED_SPEC }).work, triage: triage({ size: 'tiny' }) } });
      // The standing the rig hands in follows the note, as the real marks do.
      return made;
    };

    it('should let the move to built through at the first try after a done', async () => {
      const { world, service } = tinyRig();
      world.standing = { kind: 'none', noRounds: 'no-git' };
      await service.beforeRefusal(id); // the done
      should(gate(world, service).refusal).equal(null);
    });

    it('should say the same words after a done said twice, and refuse nothing in between', async () => {
      const { world, service } = tinyRig();
      world.here = none('no-git');
      await service.beforeRefusal(id);
      const first = gate(world, service);
      world.standing = { kind: 'none', noRounds: service.owned(id) as NoRoundsWhy };
      await service.beforeRefusal(id);
      const second = gate(world, service);
      should(second).eql(first);
      should(first.refusal).equal(null);
      should(first.done).containEql('it needs none: finish it with');
      should(service.owned(id)).equal('no-git');
    });

    it('should let the move through with no done before it, as before', async () => {
      const { world, service } = tinyRig();
      world.here = none('one-runtime');
      await service.beforeMove(id, { stage: 'built', reason: 'checked' }, FERRET);
      should(gate(world, service).refusal).equal(null);
      should(service.owned(id)).equal('one-runtime');
    });
  });

  it('should ask for a small task as before, with one runtime', async () => {
    const { world, service } = rig({
      work: { ...workTask({ spec: APPROVED_SPEC }).work, triage: triage({ size: 'small' }) },
    });
    await service.beforeRefusal(id);
    should(world.raised).have.length(1);
  });

  it('should ask nothing where a review can run, or the gate does not hold the task', async () => {
    const possible = rig();
    possible.world.here = { kind: 'possible' };
    should(await possible.service.beforeRefusal(id)).be.false();
    should(possible.world.raised).be.empty();
    const standings: ReviewStanding[] = [
      { kind: 'off' },
      { kind: 'unreadable' },
      { kind: 'merge-built', merged: false },
      { kind: 'passed', specVersion: 1 },
    ];
    for (const standing of standings) {
      const { world, service } = rig();
      world.standing = standing;
      await service.beforeRefusal(id);
      should(world.raised).be.empty();
      should(world.looks).equal(0);
    }
    const find = rig({ work: { kind: 'find-out', stage: 'work' } });
    await find.service.beforeRefusal(id);
    const gone = rig();
    gone.world.task = undefined;
    await gone.service.beforeRefusal(id);
    should([...find.world.raised, ...gone.world.raised]).be.empty();
  });

  it('should not ask while something else holds the task back, and say that instead', async () => {
    const { world, service } = rig();
    world.otherwise = new BoardError('blocked-by', 'it waits on &F7');
    should((await refusalOf(service.beforeRefusal(id))).message).equal('it waits on &F7');
    should(world.raised).be.empty();
  });

  it('should ask only for a ferret’s move to built', async () => {
    const { world, service } = rig();
    await service.beforeMove(id, { stage: 'built', reason: 'mine' }, { kind: 'owner' });
    await service.beforeMove(id, { stage: 'spec', reason: 'back' }, FERRET);
    should(world.raised).be.empty();
  });

  it('should refuse with "say it again" when the item cannot be raised or the change cannot be read now', async () => {
    const down = rig();
    down.world.raiseFails = true;
    const slow = rig();
    slow.world.here = { kind: 'unknown', why: 'git took too long', later: true };
    for (const { service, world } of [down, slow]) {
      const error = await refusalOf(service.beforeRefusal(id));
      should(error).be.instanceof(BoardUnavailableError);
      should(error.message).containEql('Say it again in a moment');
      should(world.raised).be.empty();
      // The gate may not say that the owner has an item.
      should(service.owned(id)).be.undefined();
    }
  });

  it('should ask again after "Leave it open" only for a new commit or another reason, once each', async () => {
    const { world, service } = rig();
    await service.beforeRefusal(id);
    world.items.set(FIRST, 'answered');

    const same = await refusalOf(service.beforeRefusal(id));
    should(same).be.instanceof(BoardError);
    should(same.message).containEql('the owner has answered that already');
    should(same.message).containEql('a new commit asks the owner again');
    should(service.owned(id)).be.undefined();

    world.here = none('one-runtime', committed(SHA, LATER));
    await service.beforeRefusal(id);
    await service.beforeRefusal(id);
    world.here = none('no-git', NO_GIT);
    await service.beforeRefusal(id);
    should(world.raised.map(each => each.entry)).deepEqual([
      FIRST,
      'no-review:F1:v1:one-runtime:bbbbbbbbbb',
      'no-review:F1:v1:no-git:unread',
    ]);
    // The question about the older commit is not left standing beside the newer one.
    should(world.closed).deepEqual(['no-review:F1:v1:one-runtime:bbbbbbbbbb']);
    // No commit can be seen in a folder with no git, so none is promised.
    world.items.set('no-review:F1:v1:no-git:unread', 'answered');
    should((await refusalOf(service.beforeRefusal(id))).message).containEql(
      'a new version of the plan asks the owner again',
    );
  });

  it('should close the open item when a review has become possible, and ask the same case again when it no longer is', async () => {
    const { world, service } = rig();
    await service.beforeRefusal(id);
    world.here = { kind: 'possible' };
    await service.beforeRefusal(id);
    should(world.closed).deepEqual([FIRST]);
    should(service.owned(id)).be.undefined();

    world.here = none('one-runtime');
    await service.beforeRefusal(id);
    should(world.raised.map(each => each.entry)).deepEqual([FIRST, `${FIRST}:2`]);
    should(parseNoReviewEntry(`${FIRST}:2`)).deepEqual(CASE);
    // Asked so often without an answer, it says that it could not be asked, never that the owner has it.
    for (let time = 2; time <= 20; time += 1) world.items.set(`${FIRST}:${String(time)}`, 'again');
    should((await refusalOf(service.beforeRefusal(id))).message).containEql('could not be asked about it');
    should(service.owned(id)).be.undefined();
  });

  it('should ask nobody and close nothing while nobody can say, and still name the item the owner has already', async () => {
    const { world, service } = rig();
    world.here = { kind: 'unknown', why: 'its folder cannot be found', later: false };
    const refused = await refusalOf(service.beforeRefusal(id));
    should(refused).be.instanceof(BoardError);
    should(refused.message).containEql('not known (its folder cannot be found)');
    should(refused.message).containEql('take back nothing before they have started');
    should(refused.message).not.containEql('git revert');
    should(world.raised).be.empty();

    world.here = none('one-runtime');
    await service.beforeRefusal(id);
    for (const later of [false, true]) {
      const here = { kind: 'unknown', why: 'x', later } as const;
      world.here = here;
      should(await service.beforeRefusal(id)).be.true();
      should(service.owned(id)).equal('one-runtime');
    }
    should(world.closed).be.empty();
    world.openFails = true;
    should((await refusalOf(service.beforeRefusal(id))).message).containEql('cannot be read right now');
  });

  it('should ask once more when his yes did not move the task', async () => {
    const { world, service } = rig();
    await service.beforeRefusal(id);
    world.items.set(FIRST, 'again');
    await service.beforeRefusal(id);
    should(world.raised.map(each => each.entry)).deepEqual([FIRST, `${FIRST}:2`]);
  });
});

describe('no review can run here: the item on the board’s clock', () => {
  it('should close it by itself and tell the lead to start the rounds when a review can run now', async () => {
    const { world, service } = rig();
    await service.beforeRefusal(id);
    await service.tidy();
    should(world.closed).be.empty();

    world.here = { kind: 'possible' };
    await service.tidy();
    await service.tidy();
    should(world.closed).deepEqual([FIRST]);
    should(world.told).have.length(1);
    should(world.told[0]).have.property('start', true);
    should(world.told[0]?.text).containEql('fy round start F1');
  });

  it('should close it without a word when the task moved on, and leave it when nobody can say', async () => {
    const moved = rig();
    await moved.service.beforeRefusal(id);
    moved.world.task = workTask({ spec: APPROVED_SPEC, stage: 'built' }, { id });
    await moved.service.tidy();
    should(moved.world.closed).deepEqual([FIRST]);
    should(moved.world.told).be.empty();

    const blind = rig();
    await blind.service.beforeRefusal(id);
    blind.world.standing = { kind: 'unreadable' };
    blind.world.items.set('no-review:not one of ours', 'open');
    await blind.service.tidy();
    blind.world.standing = { kind: 'none' };
    for (const later of [false, true]) {
      blind.world.here = { kind: 'unknown', why: 'x', later };
      await blind.service.tidy();
    }
    should(blind.world.closed).be.empty();
    should(blind.world.told).be.empty();
    blind.world.openFails = true;
    await blind.service.tidy();
    should(blind.world.warned).have.length(1);
  });
});

describe('no review can run here: what the owner’s press does', () => {
  it('should build the task as the owner’s act, only from the recorded answer, and once when it is replayed', async () => {
    const { world, service } = rig();
    should(await service.answered(CASE, ACCEPT, 'an1', false)).equal('applied');
    should(world.moves).be.empty();

    should(await service.answered(CASE, ACCEPT, 'an1', true)).equal('applied');
    should(await service.answered(CASE, ACCEPT, 'an1', true)).equal('applied');
    should(world.moves).deepEqual([
      {
        request: { stage: 'built', reason: 'the owner accepted it without a review, at aaaaaaaaaa' },
        requestId: 'board.no-review.an1',
      },
    ]);
    should(world.told.map(each => each.text)).deepEqual(['The owner accepted &F1 without a review: it is built.']);
    // Nothing is left to do, so a lead that ended is not started for it.
    should(world.told[0]).have.property('start', false);
  });

  it('should move nothing on "Leave it open", and say on the task and to its lead why it stands', async () => {
    const { world, service } = rig();
    await service.answered(CASE, LEAVE_OPEN, 'an1', false);
    should([...world.notes, ...world.told]).be.empty();
    should(await service.answered(CASE, LEAVE_OPEN, 'an1', true)).equal('applied');
    should(world.moves).be.empty();
    should(world.notes[0]).containEql('the owner leaves it open');
    should(world.told[0]?.text).containEql('it stays at work');
    should(world.told[0]).have.property('start', false);
  });

  it('should give a task he let begin without a plan its plan after all on "Have it reviewed", only from the recorded answer', async () => {
    const { world, service } = rig();
    should(await service.answered(CASE, REVIEW_IT, 'an1', false)).equal('applied');
    should(world.notes).be.empty();
    should(await service.answered(CASE, REVIEW_IT, 'an1', true)).equal('applied');
    should(world.moves).be.empty();
    should(world.notes).deepEqual(['the owner wants it reviewed: it gets a plan first']);
    should(world.told.map(each => each.key)).deepEqual(['no-review-an1']);
    should(world.told[0]?.text).startWith('The owner wants somebody else to look at &F1.');
    should(world.told[0]?.text).containEql('fy task spec F1');
    should(world.told[0]).have.property('start', true);
  });

  it('should refuse a press on a task that is gone, moved on, or has a newer plan', async () => {
    const gone = rig();
    gone.world.task = undefined;
    should(await gone.service.answered(CASE, ACCEPT, 'an1', false)).have.property('kind', 'gone');
    const other = rig();
    should(await other.service.answered({ ...CASE, version: 2 }, ACCEPT, 'an1', false)).have.property('kind', 'gone');
    should(await other.service.answered({ ...CASE, version: 2 }, LEAVE_OPEN, 'an1', true)).equal('applied');
    should([...other.world.moves, ...other.world.told]).be.empty();
  });

  it('should not take a yes for commits its item never showed, and have its ferret ask again', async () => {
    const { world, service } = rig();
    for (const change of [committed(SHA, LATER), committed(LATER), committed()]) {
      world.committed = change;
      const refused = await service.answered(CASE, ACCEPT, 'an1', false);
      should(refused).have.property('kind', 'final');
      should(refused).have.property('refused').which.containEql('you have not been shown all of the work');
    }
    should(world.moves).be.empty();
    // One line for each newest commit, however often he presses.
    await service.answered(CASE, ACCEPT, 'an2', false);
    should(world.told).have.length(2);
    should(world.told[0]?.text).containEql('Say built again (`fy task stage F1 built`)');
    should(world.told.map(each => each.start)).deepEqual([true, true]);

    world.committed = { kind: 'later', why: 'git took too long' };
    should(await service.answered(CASE, ACCEPT, 'an1', false))
      .have.property('refused')
      .which.containEql('Press again to accept it without that look');
    // What nobody can read any more (the folder is gone) does not take his choice away: the reason names what he was shown.
    world.committed = NO_GIT;
    should(await service.answered(CASE, ACCEPT, 'an1', false)).equal('applied');
    // Leave it open holds whatever came in between.
    world.committed = committed(SHA, LATER);
    should(await service.answered(CASE, LEAVE_OPEN, 'an1', false)).equal('applied');
  });

  it('should keep the item while anything else holds the task back, and say what', async () => {
    const { world, service } = rig();
    world.otherwise = new BoardError('blocked-by', 'it waits on &F7');
    const refused = await service.answered(CASE, ACCEPT, 'an1', false);
    should(refused).have.property('refused', '&F1 cannot be built yet, so press again later: it waits on &F7');
  });

  it('should not lose his yes to the board’s own no, and let anything else be tried again', async () => {
    const { world, service } = rig();
    world.moveFails = new BoardError('blocked-by', 'it waits on &F7');
    should(await service.answered(CASE, ACCEPT, 'an1', true)).deepEqual({ refused: 'it waits on &F7', kind: 'final' });
    should(world.told[0]?.text).containEql('the owner is asked once more');
    should(world.told[0]).have.property('start', true);
    world.told.length = 0;
    world.moveFails = new Error('the disk is full');
    should((await refusalOf(service.answered(CASE, ACCEPT, 'an1', true))).message).equal('the disk is full');
    should(world.told).be.empty();
  });

  it('should hand what he wrote instead to the task’s lead', async () => {
    const { world, service } = rig();
    await service.wrote(CASE, 'which button?', 'an1');
    should(world.told[0]?.text).containEql('which button?');
    should(world.told[0]).have.property('start', true);
  });
});

describe('one of the four, and nobody else has looked: the owner’s alone to finish', () => {
  const UNSEEN = { kind: 'none', noRounds: 'unseen' } as const;
  const ENTRY = 'no-review:F1:v1:unseen:aaaaaaaaaa';
  const SEEN = { id, version: 1, why: 'unseen', at: 'aaaaaaaaaa' } as const;
  const four = (task: Partial<Task> = {}) => {
    const made = rig(task);
    made.world.standing = UNSEEN;
    return made;
  };
  const act = { work: { ...workTask({ kind: 'act', spec: APPROVED_SPEC }).work } };

  it('should ask him once, whatever the machine could review, and keep no reason about the machine', async () => {
    const { world, service } = four();
    should(await service.beforeRefusal(id)).be.true();
    should(await service.beforeRefusal(id)).be.true();
    should(world.raised).deepEqual([{ entry: ENTRY, why: 'unseen' }]);
    should(world.looks).equal(0);
    should(service.owned(id)).be.undefined();
  });

  it('should ask at a ferret’s done of an act, and leave the done of a make task to its own rule', async () => {
    const acts = four(act);
    await acts.service.beforeMove(id, { stage: 'done', reason: 'it is gone' }, FERRET);
    should(acts.world.raised).have.length(1);
    const make = four();
    await make.service.beforeMove(id, { stage: 'done', reason: 'finished' }, FERRET);
    should(make.world.raised).be.empty();
  });

  it('should say "say it again" when what was changed cannot be read now, or the item cannot be raised', async () => {
    const slow = four();
    slow.world.committed = { kind: 'later', why: 'git took too long' } as RealChange;
    const unread = await refusalOf(slow.service.beforeRefusal(id));
    should(unread).be.instanceof(BoardUnavailableError);
    should(unread.message).containEql('what was changed for it cannot be read right now');
    // Not for ever: the second time in a row the owner gets the item all the same, once.
    should(await slow.service.beforeRefusal(id)).be.true();
    should(await slow.service.beforeRefusal(id)).be.true();
    should(slow.world.raised.map(each => each.entry)).deepEqual([ENTRY.replace(/[^:]+$/u, 'unread')]);
    should(slow.world.warned[0]).containEql('git took too long');
    // And he can answer it while git still does not.
    should(await slow.service.answered({ ...SEEN, at: 'unread' }, ACCEPT, 'an1', false)).equal('applied');
    const down = four();
    down.world.raiseFails = true;
    const failed = await refusalOf(down.service.beforeRefusal(id));
    should(failed).be.instanceof(BoardUnavailableError);
    should(failed.message).containEql('nobody else has looked at it yet');
    await should(down.service.askedInstead(id)).be.rejectedWith(BoardUnavailableError);
  });

  it('should take his yes at the second press when git stopped answering after he was asked', async () => {
    const { world, service } = four();
    await service.beforeRefusal(id);
    world.committed = { kind: 'later', why: 'git took too long' } as RealChange;
    should(await service.answered(SEEN, ACCEPT, 'an1', false)).containEql({ kind: 'final' });
    should(await service.answered(SEEN, ACCEPT, 'an2', false)).equal('applied');
    should(await service.answered(SEEN, ACCEPT, 'an2', true)).equal('applied');
    should(JSON.stringify(world.moves)).containEql('newer commits were not looked for');
    world.task = four().world.task;
    // Once it answers again, the next silence is a first one.
    world.committed = committed(SHA);
    should(await service.answered(SEEN, ACCEPT, 'an3', false)).equal('applied');
    world.committed = { kind: 'later', why: 'git took too long' } as RealChange;
    should(await service.answered(SEEN, ACCEPT, 'an4', false)).containEql({ kind: 'final' });
  });

  it('should keep the one item that names the commit while git is silent, and count his press apart', async () => {
    const { world, service } = four();
    await service.beforeRefusal(id);
    world.committed = { kind: 'later', why: 'git took too long' } as RealChange;
    await service.beforeRefusal(id).should.be.rejectedWith(/git took too long/u);
    // The ferret's silent look is not his: his first press still says that newer commits cannot be looked for.
    should(await service.answered(SEEN, ACCEPT, 'an1', false)).containEql({ kind: 'final' });
    should(await service.beforeRefusal(id)).be.true();
    world.committed = committed(SHA);
    await service.beforeRefusal(id);
    should(world.raised.map(each => each.entry)).deepEqual([ENTRY]);
    should(world.closed).deepEqual([]);
  });

  it('should ask him nothing twice when git is silent and nobody can say whether he has the item: say it again, then ask', async () => {
    const { world, service } = four();
    world.committed = { kind: 'later', why: 'git took too long' } as RealChange;
    await refusalOf(service.beforeRefusal(id));
    world.openFails = true;
    const refused = await refusalOf(service.beforeRefusal(id));
    should(refused).be.instanceof(BoardUnavailableError);
    should(refused.message).containEql('the owner could not be asked about it');
    should(world.raised).be.empty();
    world.openFails = false;
    should(await service.beforeRefusal(id)).be.true();
    should(world.raised).have.length(1);
  });

  it('should keep the owner’s item open on "Leave it open", and say it to the task and its ferret once', async () => {
    const { world, service } = four();
    await service.beforeRefusal(id);
    for (let press = 0; press < 2; press += 1)
      should(await service.answered(SEEN, LEAVE_OPEN, `an${String(press)}`, false)).eql({
        refused: 'It stays open, and this stays here. Press Accept it when you have looked.',
        kind: 'final',
      });
    // Said again it carries the same key, so the Board writes and sends it once.
    should(world.notes[0]).containEql('the question stays with the owner');
    should(new Set(world.told.map(each => each.key)).size).equal(1);
    should(world.told[0]?.text).containEql('it stays at work');
    // A task that has moved on takes the press, and the item is done with.
    world.task = undefined;
    should(await service.answered(SEEN, LEAVE_OPEN, 'an3', false)).containEql({ kind: 'gone' });
  });

  it('should make no second item after "Leave it open", also after a restart, and close the one when somebody else has looked', async () => {
    const { world, service, restarted } = four();
    await service.beforeRefusal(id);
    await service.answered(SEEN, LEAVE_OPEN, 'an1', false);
    const next = restarted();
    await next.tidy();
    await next.beforeRefusal(id);
    should(world.raised).have.length(1);
    should(world.items.get(ENTRY)).equal('open');
    // A pass of another version of the plan is no look at this one.
    world.standing = { kind: 'passed', specVersion: 9 };
    await next.tidy();
    should(world.closed).be.empty();
    world.standing = { kind: 'passed', specVersion: SEEN.version };
    await next.tidy();
    should(world.closed).eql([ENTRY]);
    await next.tidy();
    should(world.raised).have.length(1);
  });

  it('should hand on what he wrote together with "Leave it open", or say that it did not arrive', async () => {
    const { world, service } = four();
    const stays = await service.answered(SEEN, LEAVE_OPEN, 'an1', false, 'Show me the old door first.');
    should((stays as { refused: string }).refused).startWith('It stays open, and this stays here.');
    should(world.told.at(-1)).eql({
      text: 'The owner wrote about &F1, which nobody else has looked at yet: Show me the old door first.',
      key: 'no-review-an1',
      start: true,
    });
    should(world.notes.at(-1)).equal('the owner wrote: Show me the old door first.');
    world.tellFails = true;
    const lost = await service.answered(SEEN, LEAVE_OPEN, 'an2', false, 'And the new one.');
    should((lost as { refused: string }).refused).containEql('your words did not reach its ferret');
    should(world.notes.at(-1)).equal('the owner wrote: And the new one.');
    // As long as the card allows: two notes, and no letter lost.
    const long = 'a'.repeat(2_047) + 'z';
    world.tellFails = false;
    world.notes.length = 0;
    await service.answered(SEEN, LEAVE_OPEN, 'an3', false, long);
    const notes = world.notes.filter(note => note.startsWith('the owner wrote: '));
    should(notes).have.length(2);
    should(notes.every(note => note.length <= 2_048)).be.true();
    should(notes.map(note => note.slice('the owner wrote: '.length)).join('')).equal(long);
  });

  it('should say it to the owner also when the task’s history cannot be written', async () => {
    const { world, service } = four();
    world.noteFails = true;
    should(await service.answered(SEEN, LEAVE_OPEN, 'an1', false)).containEql({ kind: 'final' });
    should(world.warned).have.length(1);
  });

  // An item an older build closed on this press.
  it('should not ask the same work again after an older "Leave it open", and say why it stands', async () => {
    const { world, service } = four();
    await service.beforeRefusal(id);
    should(await service.answered(SEEN, LEAVE_OPEN, 'an1', true)).equal('applied');
    should(world.notes[0]).equal(
      'the owner leaves it open: nobody else has looked at it yet. Later a new commit asks the owner again',
    );
    should(world.told[0]?.text).not.containEql('review');
    world.items.set(ENTRY, 'answered');
    const same = await refusalOf(service.beforeRefusal(id));
    should(same).be.instanceof(BoardError);
    should(same.message).startWith('nobody else has looked at &F1 yet, and the owner has answered that already');
    should(world.raised).have.length(1);
  });

  it('should ask instead when the Board would end the task by itself, and only then', async () => {
    const { world, service } = four();
    should(await service.askedInstead(id)).be.true();
    should(world.raised).have.length(1);
    world.items.set(ENTRY, 'answered');
    should(await service.askedInstead(id)).be.true();
    const seen = rig();
    should(await seen.service.askedInstead(id)).be.false();
    seen.world.task = undefined;
    should(await seen.service.askedInstead(id)).be.false();
    should(seen.world.raised).be.empty();
  });

  it('should keep the question on the clock until somebody else can look', async () => {
    const possible: RoundsHere = { kind: 'possible' } as RoundsHere;
    for (const [task, standing, closes] of [
      [{}, UNSEEN, false],
      [act, { kind: 'none' }, false],
      [{}, { kind: 'none' }, true],
    ] as const) {
      const { world, service } = four(task);
      await service.beforeRefusal(id);
      world.standing = standing;
      world.here = possible;
      await service.tidy();
      should(world.closed).deepEqual(closes ? [ENTRY] : []);
      should(world.told).have.length(closes ? 1 : 0);
    }
  });

  it('should hand on what he wrote in words that name no review', async () => {
    const { world, service } = four();
    await service.wrote(SEEN, 'is it gone for good?', 'an1');
    should(world.told[0]?.text).equal(
      'The owner wrote about &F1, which nobody else has looked at yet: is it gone for good?',
    );
  });

  it('should be the standing of such a task alone, and only where nothing else holds it', async () => {
    const task = workTask({ spec: APPROVED_SPEC });
    const standing = async (kind: 'off' | 'no-loop' | 'none', unseen?: boolean) =>
      await reviewStandingOf(task, {
        standing: async () => ({ kind }) as ReviewStanding,
        ...(unseen === undefined ? {} : { unseen: async () => unseen }),
      });
    should(await standing('off', true)).deepEqual(UNSEEN);
    should(await standing('no-loop', true)).deepEqual(UNSEEN);
    should(await standing('off', false)).deepEqual({ kind: 'off' });
    should(await standing('off')).deepEqual({ kind: 'off' });
    should(await standing('none', true)).deepEqual({ kind: 'none' });
  });
});

describe('the name of the question', () => {
  it('should carry the plan’s version, the reason and the newest commit, and read back only its own', () => {
    const task = workTask({}, { id });
    should(noReviewEntry(task, 'no-git', NO_GIT)).equal('no-review:F1:v0:no-git:unread');
    should(noReviewEntry(task, 'one-runtime', committed())).equal('no-review:F1:v0:one-runtime:none');
    should(parseNoReviewEntry(FIRST)).deepEqual(CASE);
    should(parseNoReviewEntry('spec:F1:v1')).be.undefined();
  });
});
