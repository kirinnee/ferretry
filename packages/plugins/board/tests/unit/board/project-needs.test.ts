/**
 * WHAT WAITS ON THE OWNER IN ONE PROJECT (`ProjectNeedsReader`), over the board's reads as fakes that answer from tables
 * and record how each was asked: the tasks that wait in the to-test lanes, the asks no counted task stands for, and the
 * reads that cannot be complete.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { AskRef, BoardProjectId, LaneSet, TaskId } from '../../../contract/index.ts';
import {
  ProjectNeedsIncomplete,
  ProjectNeedsReader,
  askKey,
  type OwnerAsk,
  type ProjectNeedsPorts,
} from '../../../daemon/lib/board/index.ts';
import { OTHER_PROJECT, PROJECT, lanes } from './support.ts';

/** An ask `ferret` raised: on that ferret's board, and a tap opens it there. */
const raised = (id: string, ferret: string): OwnerAsk => ({ id, from: ferret, ferret });

/** An ask no ferret raised (the Warden's move approval), about `about`: on that ferret's board, where a tap opens it. */
const unraised = (id: string, about: string): OwnerAsk => ({ id, ferret: about });

/** One read of a lane: which project was asked, and for which lanes. */
interface LaneRead {
  readonly project: BoardProjectId;
  readonly lanes: readonly string[];
}

/** What the board answers the reader: each read a table, and a record of how each was asked. */
class FakeBoard implements ProjectNeedsPorts {
  /** Each read of the lane counts. */
  readonly counted: LaneRead[] = [];
  /** Each look-up of the one waiting task. */
  readonly named: LaneRead[] = [];
  /** Each match of linked tasks against the lanes, with the ids asked about. */
  readonly matched: (LaneRead & { readonly ids: readonly TaskId[] })[] = [];
  /** Each read of the owner's asks, by project. */
  readonly askedFor: BoardProjectId[] = [];
  /** Each read of the link from an ask to its task, with the asks named. */
  readonly linked: (readonly AskRef[])[] = [];

  constructor(
    private readonly options: {
      /** The project's own lane set; absent, it has none. */
      readonly laneSet?: LaneSet;
      /** Per to-test lane: how many tasks wait there. */
      readonly waiting?: Readonly<Record<string, number>>;
      /** The one waiting task, for a project where exactly one waits. */
      readonly one?: TaskId;
      /** Of the tasks an ask is linked to: the ones that wait in a counted lane. */
      readonly standing?: readonly TaskId[];
      /** The owner's open asks on the project's ferrets' boards. */
      readonly asks?: readonly OwnerAsk[];
      /** Per ask (`ferret/id`): the tasks that carry it. */
      readonly links?: Readonly<Record<string, readonly TaskId[]>>;
      /** Set: Asks cannot be read, and this is what the read throws. */
      readonly asksFail?: unknown;
      /** `true`: the link between an ask and its task was not read in full. */
      readonly linksIncomplete?: boolean;
    } = {},
  ) {}

  async laneSet(): Promise<LaneSet | null> {
    return this.options.laneSet ?? null;
  }

  async waitingIn(project: BoardProjectId, lanes: readonly string[]): Promise<Readonly<Record<string, number>>> {
    this.counted.push({ project, lanes });
    return this.options.waiting ?? {};
  }

  async waitingOne(project: BoardProjectId, lanes: readonly string[]): Promise<TaskId | undefined> {
    this.named.push({ project, lanes });
    return this.options.one;
  }

  async waitingAmong(
    project: BoardProjectId,
    lanes: readonly string[],
    ids: readonly TaskId[],
  ): Promise<ReadonlySet<TaskId>> {
    this.matched.push({ project, lanes, ids });
    const standing = this.options.standing ?? [];
    return new Set(ids.filter(id => standing.includes(id)));
  }

  async ownerAsks(project: BoardProjectId): Promise<readonly OwnerAsk[]> {
    this.askedFor.push(project);
    if (this.options.asksFail !== undefined) throw this.options.asksFail;
    return this.options.asks ?? [];
  }

  async linkedTasks(asks: readonly AskRef[]): Promise<ReadonlyMap<string, readonly TaskId[]> | undefined> {
    this.linked.push(asks);
    if (this.options.linksIncomplete === true) return undefined;
    return new Map(
      asks.flatMap(ask => {
        const carried = this.options.links?.[askKey(ask)];
        return carried === undefined ? [] : [[askKey(ask), carried] as const];
      }),
    );
  }
}

describe('what waits on the owner in one project: the tasks', () => {
  it('should count the tasks that wait in the to-test lanes, the lane set’s own and the Work lane Proving, and name the first lane that holds one', async () => {
    // Arrange: 2 tasks wait in To test and 1 in Proving
    const board = new FakeBoard({ laneSet: lanes(), waiting: { tested: 2, proving: 1 } });
    const subject = new ProjectNeedsReader(board);

    // Act
    const actual = await subject.read(PROJECT, false);

    // Assert: the to-test lanes alone are counted, in board order
    should(actual.tasks).eql({ count: 3, lane: 'tested' });
    should(board.counted).eql([{ project: PROJECT, lanes: ['tested', 'proving'] }]);
  });

  it('should read a to-test lane the counts do not name as holding no task', async () => {
    // Arrange: Proving alone holds waiting tasks
    const board = new FakeBoard({ laneSet: lanes(), waiting: { proving: 2 } });
    const subject = new ProjectNeedsReader(board);

    // Act
    const actual = await subject.read(PROJECT, false);

    // Assert: To test is not in the counts, and the first lane that holds one is Proving
    should(actual.tasks).eql({ count: 2, lane: 'proving' });
  });

  it('should name the one task that waits, when exactly one does', async () => {
    // Arrange
    const board = new FakeBoard({ laneSet: lanes(), waiting: { tested: 1 }, one: 'F7' });
    const subject = new ProjectNeedsReader(board);

    // Act
    const actual = await subject.read(PROJECT, false);

    // Assert: its id is looked for in the to-test lanes
    should(actual.tasks).eql({ count: 1, only: 'F7', lane: 'tested' });
    should(board.named).eql([{ project: PROJECT, lanes: ['tested', 'proving'] }]);
  });

  it.each([
    ['none', {}, { count: 0 }],
    ['two in one lane', { tested: 2 }, { count: 2, lane: 'tested' }],
    ['one in each lane', { tested: 1, proving: 1 }, { count: 2, lane: 'tested' }],
  ] as const)('should not look for the one task when %s wait', async (_, waiting, expected) => {
    // Arrange
    const board = new FakeBoard({ laneSet: lanes(), waiting, one: 'F7' });
    const subject = new ProjectNeedsReader(board);

    // Act
    const actual = await subject.read(PROJECT, false);

    // Assert: no task is named, and no lane either when none waits
    should(actual.tasks).eql(expected);
    should(board.named).eql([]);
  });

  it('should count what waits in Proving for a project that has no lane set of its own', async () => {
    // Arrange: the lane source has no set for this project
    const board = new FakeBoard({ waiting: { proving: 1 }, one: 'F9' });
    const subject = new ProjectNeedsReader(board);

    // Act
    const actual = await subject.read(PROJECT, false);

    // Assert: the Work lanes the board reads are its to-test lanes
    should(actual.tasks).eql({ count: 1, only: 'F9', lane: 'proving' });
    should(board.counted).eql([{ project: PROJECT, lanes: ['proving'] }]);
  });

  it('should answer for the project asked, reading each count there', async () => {
    // Arrange
    const board = new FakeBoard({ laneSet: lanes(OTHER_PROJECT), waiting: { tested: 2 } });
    const subject = new ProjectNeedsReader(board);

    // Act
    const actual = await subject.read(OTHER_PROJECT, true);

    // Assert: the whole answer, with no ask on the project's boards
    should(actual).eql({ projectId: OTHER_PROJECT, tasks: { count: 2, lane: 'tested' }, asks: { count: 0 } });
    should(board.counted).eql([{ project: OTHER_PROJECT, lanes: ['tested', 'proving'] }]);
    should(board.askedFor).eql([OTHER_PROJECT]);
  });

  it('should leave the asks out, and say so with null, when the caller may not read them', async () => {
    // Arrange: the project has an ask, and two tasks wait
    const board = new FakeBoard({ laneSet: lanes(), waiting: { tested: 2 }, asks: [raised('A1', 'lead')] });
    const subject = new ProjectNeedsReader(board);

    // Act
    const actual = await subject.read(PROJECT, false);

    // Assert: the tasks are still counted, and Asks is never opened: null is left out, not none
    should(actual).eql({ projectId: PROJECT, tasks: { count: 2, lane: 'tested' }, asks: null });
    should(board.askedFor).eql([]);
    should(board.linked).eql([]);
  });
});

describe('what waits on the owner in one project: the asks', () => {
  it('should count an ask no task carries, and name it when it is the only one', async () => {
    // Arrange: A1 raised by lead; the link names no task for it
    const board = new FakeBoard({ asks: [raised('A1', 'lead')] });
    const subject = new ProjectNeedsReader(board);

    // Act
    const actual = await subject.read(PROJECT, true);

    // Assert: the link is looked up by the ask, and there is nothing to match against the lanes
    should(actual.asks).eql({ count: 1, only: { ferret: 'lead', id: 'A1' } });
    should(board.linked).eql([[{ ferret: 'lead', id: 'A1' }]]);
    should(board.matched).eql([]);
  });

  it('should not count an ask a counted task stands for, and still count one whose task is elsewhere', async () => {
    // Arrange: F1 is the one task that waits, and carries A1 and A4; F2 (A2's) is still in Todo; A3 was raised by no ferret
    const board = new FakeBoard({
      laneSet: lanes(),
      waiting: { tested: 1 },
      one: 'F1',
      standing: ['F1'],
      asks: [raised('A1', 'lead'), raised('A2', 'helper'), unraised('A3', 'clerk'), raised('A4', 'clerk')],
      links: { 'lead/A1': ['F1'], 'helper/A2': ['F2'], 'clerk/A4': ['F1', 'F3'] },
    });
    const subject = new ProjectNeedsReader(board);

    // Act
    const actual = await subject.read(PROJECT, true);

    // Assert: A2 and A3 wait on the owner; A1 and A4 stand for F1. The linked tasks are matched once each.
    should(actual.tasks).eql({ count: 1, only: 'F1', lane: 'tested' });
    should(actual.asks).eql({ count: 2 });
    should(board.matched).eql([{ project: PROJECT, lanes: ['tested', 'proving'], ids: ['F1', 'F2', 'F3'] }]);
  });

  it('should count no ask when each stands for a counted task', async () => {
    // Arrange: A1 and A2 both stand for F1, the one task that waits
    const board = new FakeBoard({
      laneSet: lanes(),
      waiting: { tested: 1 },
      one: 'F1',
      standing: ['F1'],
      asks: [raised('A1', 'lead'), raised('A2', 'helper')],
      links: { 'lead/A1': ['F1'], 'helper/A2': ['F1'] },
    });
    const subject = new ProjectNeedsReader(board);

    // Act
    const actual = await subject.read(PROJECT, true);

    // Assert: the task they share is asked about once
    should(actual.asks).eql({ count: 0 });
    should(board.matched).eql([{ project: PROJECT, lanes: ['tested', 'proving'], ids: ['F1'] }]);
  });

  it('should let asks no task can carry stand alone, asking no link and no lane', async () => {
    // Arrange: two of the Warden's asks, raised by no ferret
    const board = new FakeBoard({ asks: [unraised('A3', 'clerk'), unraised('A5', 'helper')] });
    const subject = new ProjectNeedsReader(board);

    // Act
    const actual = await subject.read(PROJECT, true);

    // Assert
    should(actual.asks).eql({ count: 2 });
    should(board.linked).eql([]);
    should(board.matched).eql([]);
  });

  it('should name, as the one ask, the ferret a tap opens it on', async () => {
    // Arrange: A1 stands for the one waiting task; A3, the Warden's about clerk, is the only ask left
    const board = new FakeBoard({
      laneSet: lanes(),
      waiting: { tested: 1 },
      one: 'F1',
      standing: ['F1'],
      asks: [raised('A1', 'lead'), unraised('A3', 'clerk')],
      links: { 'lead/A1': ['F1'] },
    });
    const subject = new ProjectNeedsReader(board);

    // Act
    const actual = await subject.read(PROJECT, true);

    // Assert: clerk raised nothing; the ask is about clerk, and a tap opens it there
    should(actual.asks).eql({ count: 1, only: { ferret: 'clerk', id: 'A3' } });
  });
});

describe('a read that cannot be complete', () => {
  it('should carry its reason as the message, under its own name', () => {
    // Arrange
    const reason = "the owner's asks could not be read: Asks is down";

    // Act
    const failure = new ProjectNeedsIncomplete(reason);

    // Assert
    should(failure).be.instanceOf(Error);
    should(failure.name).equal('ProjectNeedsIncomplete');
    should(failure.message).equal(reason);
    should(failure.reason).equal(reason);
  });

  it('should fail, never giving a partial total, when the owner’s asks cannot be read: the reason says why', async () => {
    // Arrange: Asks throws, though the tasks were counted
    const board = new FakeBoard({
      laneSet: lanes(),
      waiting: { tested: 2 },
      asks: [raised('A1', 'lead')],
      asksFail: new Error('Asks is down'),
    });
    const subject = new ProjectNeedsReader(board);

    // Act
    let failure: unknown;
    await subject.read(PROJECT, true).catch((error: unknown) => (failure = error));

    // Assert: and no link is read, for there is nothing to link
    should(failure).be.instanceOf(ProjectNeedsIncomplete);
    should(failure).have.property('reason', "the owner's asks could not be read: Asks is down");
    should(board.linked).eql([]);
  });

  it('should say what Asks threw when it was not an error', async () => {
    // Arrange: Asks throws a plain string
    const board = new FakeBoard({ asksFail: 'Asks is down' });
    const subject = new ProjectNeedsReader(board);

    // Act
    let failure: unknown;
    await subject.read(PROJECT, true).catch((error: unknown) => (failure = error));

    // Assert
    should(failure).be.instanceOf(ProjectNeedsIncomplete);
    should(failure).have.property('reason', "the owner's asks could not be read: Asks is down");
  });

  it('should fail, never giving a partial total, when the link between the asks and their tasks was not read in full', async () => {
    // Arrange: A1 is linked to the one waiting task, but the link read is incomplete
    const board = new FakeBoard({
      laneSet: lanes(),
      waiting: { tested: 1 },
      one: 'F1',
      standing: ['F1'],
      asks: [raised('A1', 'lead')],
      links: { 'lead/A1': ['F1'] },
      linksIncomplete: true,
    });
    const subject = new ProjectNeedsReader(board);

    // Act
    let failure: unknown;
    await subject.read(PROJECT, true).catch((error: unknown) => (failure = error));

    // Assert: and no task is matched against the lanes on a half-read link
    should(failure).be.instanceOf(ProjectNeedsIncomplete);
    should(failure).have.property('reason', 'which tasks the asks belong to could not be read');
    should(board.linked).eql([[{ ferret: 'lead', id: 'A1' }]]);
    should(board.matched).eql([]);
  });
});
