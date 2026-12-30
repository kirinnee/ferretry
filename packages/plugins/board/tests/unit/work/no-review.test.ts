import { describe, it } from 'bun:test';
import should from 'should';
import type { Task } from '../../../contract/index.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import {
  ACCEPT,
  LEAVE_OPEN,
  NoReviewService,
  parseNoReviewEntry,
  REVIEW_IT,
} from '../../../daemon/lib/work/no-review-service.ts';
import type { ReviewStanding } from '../../../daemon/lib/work/review-gate.ts';
import { reviewStandingOf } from '../../../daemon/lib/work/review-marks.ts';
import { APPROVED_SPEC, workTask } from '../../support/work.ts';

/** The question the Board asks no more: what an older Board left open closes by itself, and what the owner does before that still counts. */
const id = 'F1' as never;
const CASE = { id, version: 1 };

const rig = (over: Partial<Task['work']> = {}) => {
  const world = {
    task: workTask({ stage: 'work', spec: APPROVED_SPEC, ...over }, { id }) as Task | undefined,
    open: ['no-review:F1:v1:unseen:unread', 'no-review:F2:v0:one-runtime:aaaaaaaaaa:2'],
    closed: [] as string[],
    moves: [] as object[],
    told: [] as string[],
    warned: [] as string[],
    openFails: false,
    moveFails: undefined as Error | undefined,
  };
  const service = new NoReviewService({
    get: async () => world.task,
    openUnder: async prefix => {
      if (world.openFails) throw new Error('asks is down');
      return world.open
        .filter(entry => entry.startsWith(prefix))
        .map(entry => ({ entry, close: async () => void world.closed.push(entry) }));
    },
    moveAsOwner: async (_id, request, requestId) => {
      if (world.moveFails !== undefined) throw world.moveFails;
      world.moves.push({ ...request, requestId });
    },
    tell: async (_task, text) => void world.told.push(text),
    warn: message => void world.warned.push(message),
  });
  return { world, service };
};

describe('the old question whether somebody else has looked', () => {
  it('should close by itself, every one, and say so in the log when Asks is down', async () => {
    const { world, service } = rig();
    await service.closeAll();
    should(world.closed).deepEqual(world.open);
    should([world.moves, world.told]).deepEqual([[], []]);
    world.openFails = true;
    await service.closeAll();
    should(world.warned.join()).containEql('asks is down');
  });

  it('should take an Accept pressed before that as the owner’s act, once it is recorded', async () => {
    const { world, service } = rig();
    should(await service.answered(CASE, ACCEPT, 'a1', false)).equal('applied');
    should(world.moves).deepEqual([]);
    should(await service.answered(CASE, ACCEPT, 'a1', true)).equal('applied');
    should(world.moves).deepEqual([
      { stage: 'built', reason: 'the owner accepted it without a review', requestId: 'board.no-review.a1' },
    ]);
    // Said again: it is built, so only the line to its ferret may be owed.
    world.task = workTask({ stage: 'built', spec: APPROVED_SPEC }, { id });
    should(await service.answered(CASE, ACCEPT, 'a1', true)).equal('applied');
    should(world.moves).have.length(1);
  });

  it('should accept nothing for a task that is gone, moved on or has a newer plan', async () => {
    const { world, service } = rig();
    should(await service.answered({ id, version: 2 }, ACCEPT, 'a1', false)).containEql({ kind: 'gone' });
    world.task = workTask({ stage: 'spec', spec: APPROVED_SPEC }, { id });
    should(await service.answered(CASE, ACCEPT, 'a1', true)).containEql({ kind: 'gone' });
    world.task = undefined;
    should(await service.answered(CASE, ACCEPT, 'a1', true)).containEql({ refused: 'that task is gone' });
    await service.wrote(id, 'hello', 'a2');
    should(world.told).deepEqual([]);
  });

  it('should say the Board’s own no, and let anything else be tried again', async () => {
    const { world, service } = rig();
    world.moveFails = new BoardError('blocked-by', 'it waits on &F9');
    should(await service.answered(CASE, ACCEPT, 'a1', true)).deepEqual({ refused: 'it waits on &F9', kind: 'final' });
    world.moveFails = new Error('the disk is full');
    await service.answered(CASE, ACCEPT, 'a1', true).should.be.rejectedWith('the disk is full');
  });

  it('should hand every other press and what he wrote to the task’s lead, and move nothing', async () => {
    const { world, service } = rig();
    for (const choice of [LEAVE_OPEN, REVIEW_IT])
      for (const committed of [false, true])
        should(await service.answered(CASE, choice, 'a1', committed)).equal('applied');
    await service.wrote(id, 'show me first', 'a2');
    should(world.told).deepEqual([
      'The owner leaves &F1 open for now.',
      'The owner wants somebody else to look at &F1.',
      'The owner wrote about &F1: show me first',
    ]);
    should(world.moves).deepEqual([]);
  });

  it('should read back its own names only', () => {
    should(parseNoReviewEntry('no-review:F1:v1:no-git:unread')).deepEqual(CASE);
    should(parseNoReviewEntry('no-review:F1:v1:unseen:aaaaaaaaaa:3')).deepEqual(CASE);
    should(parseNoReviewEntry('spec:F1:v1')).be.undefined();
  });
});

describe('one of the four, and nobody else has looked', () => {
  it('should be the standing of such a task alone, and only where nothing else holds it', async () => {
    const task = workTask({ spec: APPROVED_SPEC });
    const standing = async (kind: 'off' | 'no-loop' | 'none', unseen?: boolean) =>
      await reviewStandingOf(task, {
        standing: async () => ({ kind }) as ReviewStanding,
        ...(unseen === undefined ? {} : { unseen: async () => unseen }),
      });
    const UNSEEN = { kind: 'none', noRounds: 'unseen' };
    should(await standing('off', true)).deepEqual(UNSEEN);
    should(await standing('no-loop', true)).deepEqual(UNSEEN);
    should(await standing('off', false)).deepEqual({ kind: 'off' });
    should(await standing('off')).deepEqual({ kind: 'off' });
    should(await standing('none', true)).deepEqual({ kind: 'none' });
  });
});
