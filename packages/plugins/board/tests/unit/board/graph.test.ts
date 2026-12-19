import { describe, it } from 'bun:test';
import type { Task, PrLink, WorkBlock } from '../../../contract/index.ts';
import { workTask } from '../../support/work.ts';
import should from 'should';
import {
  type ActivityDeriver,
  type ActivityInputs,
  BoardIndex,
  blockedBy,
  taskCategory,
  type DerivationInputs,
  dependencyCycle,
  deriveView,
  gatherDerivation,
  rollupOf,
  shippedIn,
  storedCategory,
  suggestedLaneOf,
  UNOBSERVED,
} from '../../../daemon/lib/board/index.ts';
import { boardTask, lanes, MACHINE, NOW, OTHER_PROJECT, PROJECT } from './support.ts';

const laneSets = new Map([
  [PROJECT, lanes(PROJECT)],
  [OTHER_PROJECT, lanes(OTHER_PROJECT, 'pr')],
]);

const pr = (overrides: Partial<PrLink> = {}): PrLink => ({
  url: 'https://github.com/kirinnee/ferretry/pull/930',
  number: 930,
  repo: 'kirinnee/ferretry',
  state: 'merged',
  draft: false,
  checks: 'passing',
  mergedAt: NOW,
  mergeSha: 'a'.repeat(40),
  releasedIn: null,
  polledAt: NOW,
  ...overrides,
});

const inputs = (tasks: readonly Task[], overrides: Partial<DerivationInputs> = {}): DerivationInputs => ({
  index: new BoardIndex(tasks, MACHINE),
  laneSets,
  activity: new Map(),
  asks: new Map(),
  now: NOW,
  ...overrides,
});

describe('the board index', () => {
  it('should resolve local refs and refuse another machine', () => {
    // Arrange
    const index = new BoardIndex([boardTask({ id: 'F1' })], MACHINE);

    // Assert
    should(index.get({ id: 'F1' })?.id).equal('F1');
    should(index.get({ id: 'F1', machineId: MACHINE })?.id).equal('F1');
    should(index.get({ id: 'F1', machineId: 'mac' })).be.undefined();
    should(index.children('F9')).eql([]);
    should(index.dependents('F9')).eql([]);
  });

  it('should index children and dependents on this machine only', () => {
    // Arrange
    const parent = boardTask({ id: 'F1' });
    const child = boardTask({ id: 'F2', parent: { id: 'F1' }, dependsOn: [{ task: { id: 'F1' }, until: 'shipped' }] });
    const remote = boardTask({
      id: 'F3',
      parent: { id: 'F1', machineId: 'mac' },
      dependsOn: [{ task: { id: 'F1', machineId: 'mac' }, until: 'shipped' }],
    });
    const sibling = boardTask({ id: 'F4', parent: { id: 'F1' } });

    // Act
    const index = new BoardIndex([parent, child, remote, sibling], MACHINE);

    // Assert
    should(index.children('F1').map(entry => entry.id)).eql(['F2', 'F4']);
    should(index.dependents('F1').map(entry => entry.id)).eql(['F2']);
  });
});

describe('a card category', () => {
  it('should read the lane category, or nothing without known lanes', () => {
    // Assert
    should(taskCategory(boardTask({ laneId: 'review' }), laneSets)).equal('review');
    should(taskCategory(boardTask({ projectId: 'unfiled' }), laneSets)).be.undefined();
    should(taskCategory(boardTask({ laneId: 'gone' }), laneSets)).be.undefined();
  });
});

describe('the category a write stores', () => {
  const never = async (): Promise<never> => {
    throw new Error('the lane file of this project is damaged');
  };

  it('should come from the stage of a Work task and read NO lane set for it, even a damaged one', async () => {
    // Act
    const stalled = await storedCategory(workTask({ stage: 'stalled', resumeTo: 'work' }), never);
    const failed = await storedCategory(workTask({ stage: 'failed' }), never);

    // Assert
    should(stalled).equal(taskCategory(workTask({ stage: 'stalled', resumeTo: 'work' }), new Map()));
    should(failed).equal('closed');
  });

  it('should come from the lane of a task with no work block, looked up for that task only', async () => {
    // Act / Assert
    should(await storedCategory(boardTask({ laneId: 'review' }), async () => lanes(PROJECT))).equal('review');
    should(await storedCategory(boardTask({ laneId: 'review' }), async () => null)).be.undefined();
    await should(storedCategory(boardTask({ laneId: 'review' }), never)).be.rejectedWith(
      'the lane file of this project is damaged',
    );
  });
});

describe('shipped in', () => {
  it('should be the earliest release over the merged PRs', () => {
    // Arrange
    const later = pr({
      url: 'https://github.com/kirinnee/ferretry/pull/931',
      number: 931,
      releasedIn: { version: '4.111.0', tag: 'v4.111.0', at: '2026-11-02T00:00:00.000Z' },
    });
    const earlier = pr({ releasedIn: { version: '4.110.0', tag: 'v4.110.0', at: '2026-11-01T00:00:00.000Z' } });
    const unreleased = pr({ url: 'https://github.com/kirinnee/ferretry/pull/932', number: 932 });

    // Act
    const found = shippedIn(
      boardTask({ links: { prs: [later, unreleased, earlier], branch: null, commits: [], docs: [] } }),
    );

    // Assert
    should(found?.version).equal('4.110.0');
    should(shippedIn(boardTask())).be.null();
  });
});

describe('blocked by', () => {
  const blocker = (overrides: Partial<Task>) => boardTask({ id: 'F2', ...overrides });
  const dependent = (until: 'shipped' | 'released' = 'shipped', extra: Partial<Task> = {}) =>
    boardTask({ id: 'F1', dependsOn: [{ task: { id: 'F2' }, until }], ...extra });

  it.each([
    {
      name: 'a blocker still in implement',
      blocker: blocker({ laneId: 'implement' }),
      until: 'shipped' as const,
      blocks: true,
    },
    { name: 'a merged blocker', blocker: blocker({ laneId: 'merged' }), until: 'shipped' as const, blocks: false },
    {
      name: 'a merged blocker awaited until released',
      blocker: blocker({ laneId: 'merged' }),
      until: 'released' as const,
      blocks: true,
    },
    {
      name: 'a blocker in the Released lane',
      blocker: blocker({ laneId: 'released' }),
      until: 'released' as const,
      blocks: false,
    },
    {
      name: 'a merged blocker with a released PR',
      blocker: blocker({
        laneId: 'merged',
        links: {
          prs: [pr({ releasedIn: { version: '4.110.0', tag: 'v4.110.0', at: NOW } })],
          branch: null,
          commits: [],
          docs: [],
        },
      }),
      until: 'released' as const,
      blocks: false,
    },
    { name: 'a closed blocker', blocker: blocker({ laneId: 'closed' }), until: 'released' as const, blocks: false },
    {
      name: 'a dropped blocker',
      blocker: blocker({ laneId: 'merged', dropped: { reason: 'superseded', at: NOW } }),
      until: 'shipped' as const,
      blocks: true,
    },
    {
      name: 'a blocker on a board without lanes',
      blocker: blocker({ projectId: 'unfiled', laneId: 'merged' }),
      until: 'shipped' as const,
      blocks: true,
    },
    {
      name: 'a blocker in a lane its board lost',
      blocker: blocker({ laneId: 'gone' }),
      until: 'released' as const,
      blocks: true,
    },
    {
      name: 'a blocker on a board with no lanes awaited until released',
      blocker: blocker({ projectId: 'unfiled', laneId: 'merged' }),
      until: 'released' as const,
      blocks: true,
    },
  ])('should decide $name', ({ blocker: found, until, blocks }) => {
    // Arrange
    const waiting = dependent(until);

    // Act
    const refs = blockedBy(waiting, new BoardIndex([waiting, found], MACHINE), laneSets);

    // Assert
    should(refs.length > 0).equal(blocks);
  });

  describe('a Work task is shipped and released by its Work facts, never by its display lane', () => {
    const BUILT = '2026-01-01T00:00:00Z';
    const RELEASE = { version: '1.2.3', tag: 'v1.2.3', at: BUILT } as const;
    const work = (block: Partial<WorkBlock>, extra: Partial<Task> = {}) => workTask(block, { id: 'F2', ...extra });
    const built = { milestones: { builtAt: BUILT } } as const;
    const released = { links: { prs: [pr({ releasedIn: RELEASE })], branch: null, commits: [], docs: [] } } as const;
    const live = { proof: { via: 'stage-run', since: BUILT } } as const;

    it.each([
      // make: shipped = a build recorded and not ended unbuilt; released = shipped and a release linked
      {
        name: 'a make task at built with a live proof and no release',
        block: { stage: 'built', ...built, ...live },
        shipped: true,
        released: false,
      },
      {
        name: 'a make task at built with a recorded build and a linked release',
        block: { stage: 'built', ...built },
        extra: released,
        shipped: true,
        released: true,
      },
      {
        name: 'a make task at built with no milestone (the stage says it was built)',
        block: { stage: 'built' },
        shipped: true,
        released: false,
      },
      {
        name: 'a make task done with a build and no release',
        block: { stage: 'done', ...built },
        shipped: true,
        released: false,
      },
      {
        name: 'a make task proven with a build and a release',
        block: { stage: 'proven', ...built },
        extra: released,
        shipped: true,
        released: true,
      },
      { name: 'a make task done with no milestone', block: { stage: 'done' }, shipped: true, released: false },
      { name: 'a make task still working', block: { stage: 'work' }, shipped: false, released: false },
      {
        name: 'a make task parked after it was built',
        block: { stage: 'parked', resumeTo: 'built', ...built },
        shipped: true,
        released: false,
      },
      {
        name: 'a make task parked before it was built',
        block: { stage: 'parked', resumeTo: 'work' },
        shipped: false,
        released: false,
      },
      {
        name: 'a make task failed after it was built',
        block: { stage: 'failed', ...built },
        extra: released,
        shipped: false,
        released: false,
      },
      {
        name: 'a make task dropped after it was built',
        block: { stage: 'dropped', ...built },
        extra: released,
        shipped: false,
        released: false,
      },
      {
        name: 'a make task superseded after it was built',
        block: { stage: 'superseded', ...built },
        extra: released,
        shipped: false,
        released: false,
      },
      { name: 'a make task still working', block: { stage: 'work' }, shipped: false, released: false },
      // find-out, act, watch: both satisfied exactly at done
      {
        name: 'a find-out done without any build',
        block: { kind: 'find-out', stage: 'done' },
        shipped: true,
        released: true,
      },
      { name: 'a find-out still working', block: { kind: 'find-out', stage: 'work' }, shipped: false, released: false },
      { name: 'a find-out failed', block: { kind: 'find-out', stage: 'failed' }, shipped: false, released: false },
      { name: 'an act done', block: { kind: 'act', stage: 'done' }, shipped: true, released: true },
      {
        name: 'an act parked',
        block: { kind: 'act', stage: 'parked', resumeTo: 'work' },
        shipped: false,
        released: false,
      },
      { name: 'a watch done', block: { kind: 'watch', stage: 'done' }, shipped: true, released: true },
      { name: 'a watch still running', block: { kind: 'watch', stage: 'work' }, shipped: false, released: false },
    ] as {
      readonly name: string;
      readonly block: Partial<WorkBlock>;
      readonly extra?: Partial<Task>;
      readonly shipped: boolean;
      readonly released: boolean;
    }[])(
      'should decide $name: shipped $shipped, released $released',
      ({ block, extra, shipped, released: isReleased }) => {
        // Arrange
        const found = work(block, extra);

        // Act
        const byShipped = blockedBy(
          dependent('shipped'),
          new BoardIndex([dependent('shipped'), found], MACHINE),
          laneSets,
        );
        const byReleased = blockedBy(
          dependent('released'),
          new BoardIndex([dependent('released'), found], MACHINE),
          laneSets,
        );

        // Assert
        should(byShipped.length === 0).equal(shipped);
        should(byReleased.length === 0).equal(isReleased);
      },
    );

    it('should release a Work task by a linked release only, never by a lane it shares an id with', () => {
      // Arrange: a project lane named "released" moves a legacy task in when a release publishes; the Work task only sits in a lane with that id
      const waiting = dependent('released');
      const sameLane = work({ stage: 'built', ...built }, { laneId: 'released' });
      const linked = work(
        { stage: 'built', ...built },
        { laneId: 'released', links: { prs: [pr({ releasedIn: RELEASE })], branch: null, commits: [], docs: [] } },
      );
      const legacy = blocker({ laneId: 'released' });
      const held = (found: Task) => blockedBy(waiting, new BoardIndex([waiting, found], MACHINE), laneSets).length > 0;

      // Act / Assert: the legacy task is released by its lane (as before); the Work task is not, until a release is linked
      should(held(legacy)).be.false();
      should(held(sameLane)).be.true();
      should(held(linked)).be.false();
    });

    it('should block even when the legacy dropped field is empty, and free a legacy task that ships', () => {
      // Arrange
      const waiting = dependent('shipped');
      const failed = work({ stage: 'failed', ...built }, { dropped: null });
      const merged = blocker({ laneId: 'merged' });

      // Act
      const byFailed = blockedBy(waiting, new BoardIndex([waiting, failed], MACHINE), laneSets);
      const byMerged = blockedBy(waiting, new BoardIndex([waiting, merged], MACHINE), laneSets);

      // Assert
      should(byFailed).eql([{ id: 'F2' }]);
      should(byMerged).eql([]);
    });
  });

  it('should still count a blocker this machine cannot read', () => {
    // Arrange
    const waiting = boardTask({
      id: 'F1',
      dependsOn: [
        { task: { id: 'F9' }, until: 'shipped' },
        { task: { id: 'F2', machineId: 'mac' }, until: 'shipped' },
      ],
    });

    // Act
    const refs = blockedBy(waiting, new BoardIndex([waiting], MACHINE), laneSets);

    // Assert
    should(refs).eql([{ id: 'F9' }, { id: 'F2', machineId: 'mac' }]);
  });

  it('should not count an overridden dependency', () => {
    // Arrange
    const waiting = boardTask({
      id: 'F1',
      dependsOn: [{ task: { id: 'F9' }, until: 'shipped', override: { by: 'owner', reason: 'ship it', at: NOW } }],
    });

    // Act
    const refs = blockedBy(waiting, new BoardIndex([waiting], MACHINE), laneSets);

    // Assert
    should(refs).eql([]);
  });
});

describe('the dependency cycle check', () => {
  it('should name the cycle an edge two hops away would close', () => {
    // Arrange
    const tasks = [
      boardTask({ id: 'F1' }),
      boardTask({ id: 'F2', dependsOn: [{ task: { id: 'F3' }, until: 'shipped' }] }),
      boardTask({ id: 'F3', dependsOn: [{ task: { id: 'F1' }, until: 'shipped' }] }),
    ];

    // Act
    const cycle = dependencyCycle(new BoardIndex(tasks, MACHINE), 'F1', { id: 'F2' });

    // Assert
    should(cycle).equal('&F1 → &F2 → &F3 → &F1');
  });

  it('should pass an acyclic graph with shared ancestors and remote edges', () => {
    // Arrange
    const tasks = [
      boardTask({ id: 'F1' }),
      boardTask({
        id: 'F2',
        dependsOn: [
          { task: { id: 'F4' }, until: 'shipped' },
          { task: { id: 'F3' }, until: 'shipped' },
        ],
      }),
      boardTask({
        id: 'F3',
        dependsOn: [
          { task: { id: 'F4' }, until: 'shipped' },
          { task: { id: 'F1', machineId: 'mac' }, until: 'shipped' },
        ],
      }),
      boardTask({ id: 'F4' }),
    ];

    // Act
    const cycle = dependencyCycle(new BoardIndex(tasks, MACHINE), 'F1', { id: 'F2' });

    // Assert
    should(cycle).be.null();
    should(dependencyCycle(new BoardIndex(tasks, MACHINE), 'F1', { id: 'F2', machineId: 'mac' })).be.null();
  });
});

describe('the derived view', () => {
  it('should sum the live children by category and count the active ones', () => {
    // Arrange
    const parent = boardTask({ id: 'F1', laneId: 'implement' });
    const tasks = [
      parent,
      boardTask({ id: 'F2', parent: { id: 'F1' }, laneId: 'review' }),
      boardTask({ id: 'F3', parent: { id: 'F1' }, laneId: 'merged' }),
      boardTask({ id: 'F4', parent: { id: 'F1' }, laneId: 'merged', dropped: { reason: 'no', at: NOW } }),
      boardTask({ id: 'F5', parent: { id: 'F1' }, projectId: 'unfiled' }),
      boardTask({ id: 'F6', parent: { id: 'F3' }, laneId: 'todo' }),
    ];
    const activity = new Map([
      ['F2', { lastTouchedAt: '2026-10-30T11:00:00.000Z', touchedBy: 'child', activity: 'active' as const }],
      ['F6', { lastTouchedAt: '2026-10-30T12:00:00.000Z', touchedBy: 'grandchild', activity: 'idle' as const }],
    ]);

    // Act
    const rollup = rollupOf(parent, inputs(tasks, { activity }));

    // Assert
    should(rollup).eql({
      children: 2,
      byCategory: { backlog: 0, active: 0, review: 1, shipped: 1, verify: 0, closed: 0 },
      active: 1,
      lastTouchedAt: '2026-10-30T12:00:00.000Z',
    });
  });

  it('should walk a parent loop once', () => {
    // Arrange
    const first = boardTask({ id: 'F1', parent: { id: 'F2' } });
    const second = boardTask({ id: 'F2', parent: { id: 'F1' } });

    // Act
    const rollup = rollupOf(first, inputs([first, second]));

    // Assert
    should(rollup.children).equal(1);
    should(rollup.lastTouchedAt).be.null();
  });

  it.each([
    { name: 'children all merged', children: ['merged', 'released'], parentLane: 'implement', expected: 'merged' },
    { name: 'children all closed', children: ['closed'], parentLane: 'implement', expected: 'tested' },
    { name: 'a child behind the parent', children: ['todo', 'merged'], parentLane: 'implement', expected: null },
    { name: 'children level with the parent', children: ['implement'], parentLane: 'plan', expected: null },
  ])('should suggest a lane for $name', ({ children, parentLane, expected }) => {
    // Arrange
    const parent = boardTask({ id: 'F1', laneId: parentLane });
    const tasks = [
      parent,
      ...children.map((laneId, index) => boardTask({ id: `F${index + 2}`, laneId, parent: { id: 'F1' } })),
    ];

    // Act
    const suggested = suggestedLaneOf(parent, inputs(tasks));

    // Assert
    should(suggested).equal(expected);
  });

  it('should skip a category the parent variant does not walk', () => {
    // Arrange: a pr board has no verify lane, and its last lane is closed.
    const parent = boardTask({ id: 'F1', projectId: OTHER_PROJECT, laneId: 'implement' });
    const child = boardTask({ id: 'F2', projectId: OTHER_PROJECT, laneId: 'merged', parent: { id: 'F1' } });

    // Act
    const suggested = suggestedLaneOf(parent, inputs([parent, child]));

    // Assert: shipped and verify are missing there, so the furthest it may suggest is review.
    should(suggested).equal('review');
  });

  it.each([
    { name: 'no children', cards: () => [boardTask({ id: 'F1', laneId: 'implement' })] },
    {
      name: 'a parent without lanes',
      cards: () => [
        boardTask({ id: 'F1', projectId: 'unfiled' }),
        boardTask({ id: 'F2', parent: { id: 'F1' }, laneId: 'merged' }),
      ],
    },
    {
      name: 'a parent in a lane its board lost',
      cards: () => [
        boardTask({ id: 'F1', laneId: 'gone' }),
        boardTask({ id: 'F2', parent: { id: 'F1' }, laneId: 'merged' }),
      ],
    },
    {
      name: 'a dropped parent',
      cards: () => [
        boardTask({ id: 'F1', dropped: { reason: 'no', at: NOW } }),
        boardTask({ id: 'F2', parent: { id: 'F1' }, laneId: 'merged' }),
      ],
    },
    {
      name: 'a child without lanes',
      cards: () => [boardTask({ id: 'F1' }), boardTask({ id: 'F2', parent: { id: 'F1' }, projectId: 'unfiled' })],
    },
  ])('should suggest nothing for $name', ({ cards: tasks }) => {
    // Arrange
    const all = tasks();

    // Act
    const suggested = suggestedLaneOf(all[0] as Task, inputs(all));

    // Assert
    should(suggested).be.null();
  });

  it('should put the derived fields beside the stored card', () => {
    // Arrange
    const blocker = boardTask({ id: 'F2', laneId: 'implement' });
    const waiting = boardTask({ id: 'F1', dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] });
    const droppedDependent = boardTask({
      id: 'F3',
      dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }],
      dropped: { reason: 'no', at: NOW },
    });
    const ask = { ferret: 'lead', id: 'A4' };
    const asks = new Map([['F1', { open: [ask], asking: [ask] }]]);
    const all = [waiting, blocker, droppedDependent];

    // Act
    const view = deriveView(waiting, inputs(all, { asks }));
    const blockerView = deriveView(blocker, inputs(all));

    // Assert
    should(view.blockedBy).eql([{ id: 'F2' }]);
    should(view.openAsks).eql([ask]);
    should(view.activity).equal(UNOBSERVED.activity);
    should(view.shippedIn).be.null();
    should(blockerView.blocks).eql([{ id: 'F1' }]);
    should(blockerView.openAsks).eql([]);
  });

  it('should ask both derivation ports once for the whole board, handing the agenda answer to activity', async () => {
    // Arrange
    const tasks = [boardTask({ id: 'F1' }), boardTask({ id: 'F2' })];
    const ask = { ferret: 'lead', id: 'A9' };
    const asks = new Map([['F1', { open: [ask], asking: [ask] }]]);
    const seen: ActivityInputs[] = [];
    const activity: ActivityDeriver = {
      derive: async received => {
        seen.push(received);
        return new Map([['F1', { lastTouchedAt: NOW, touchedBy: 'lead', activity: 'active' as const }]]);
      },
    };

    // Act
    const gathered = await gatherDerivation(tasks, new BoardIndex(tasks, MACHINE), laneSets, {
      activity,
      asks: { asksFor: async () => asks },
      clock: { now: () => NOW },
    });

    // Assert
    should(seen).have.length(1);
    should(seen[0]?.cards).equal(tasks);
    should(seen[0]?.laneSets).equal(laneSets);
    should(seen[0]?.asks).equal(asks);
    should(gathered.activity.get('F1')?.activity).equal('active');
    should(gathered.asks).equal(asks);
  });
});

describe('who a card is for, in its view', () => {
  const NO_ACTIVITY: ActivityDeriver = { derive: async () => new Map() };
  const NO_AGENDA = { asksFor: async () => new Map() };
  const owners = boardTask({ id: 'F1', createdBy: { kind: 'owner' } });
  const spawned = boardTask({
    id: 'F2',
    parent: { id: 'F1' },
    createdBy: { kind: 'daemon' },
    ask: { text: 'a brief', source: 'session:lead' },
  });
  const childOwn = boardTask({
    id: 'F3',
    parent: { id: 'F2' },
    createdBy: { kind: 'ferret', name: 'child', ferret: 'child' },
    ask: { text: 'a follow-up', source: 'session:child' },
  });
  const tasks = [owners, spawned, childOwn];

  it('should derive the origin and the nearest human ancestor, asking each session’s lineage once', async () => {
    // Arrange
    const asked: string[] = [];
    const parents = {
      parentOf: async (session: string) => {
        asked.push(session);
        return session === 'child' ? 'lead' : undefined;
      },
    };
    const index = new BoardIndex(tasks, MACHINE);

    // Act
    const gathered = await gatherDerivation(tasks, index, laneSets, {
      activity: NO_ACTIVITY,
      asks: NO_AGENDA,
      parents,
      clock: { now: () => NOW },
    });
    const views = tasks.map(subject => deriveView(subject, gathered));

    // Assert
    should(asked).deepEqual(['child']);
    should(views.map(view => [view.id, view.origin, view.humanParent])).deepEqual([
      ['F1', 'human', null],
      ['F2', 'agent', { id: 'F1' }],
      ['F3', 'agent', { id: 'F1' }],
    ]);
  });

  it('should read every session as the owner’s with no lineage port, or when a lineage read fails', async () => {
    // Arrange
    const index = new BoardIndex(tasks, MACHINE);
    const failing = { parentOf: async () => Promise.reject(new Error('config unreadable')) };

    // Act
    const without = await gatherDerivation(tasks, index, laneSets, {
      activity: NO_ACTIVITY,
      asks: NO_AGENDA,
      clock: { now: () => NOW },
    });
    const broken = await gatherDerivation(tasks, index, laneSets, {
      activity: NO_ACTIVITY,
      asks: NO_AGENDA,
      parents: failing,
      clock: { now: () => NOW },
    });

    // Assert
    should(without.origins).be.undefined();
    should(deriveView(childOwn, without).origin).equal('human');
    should(deriveView(childOwn, broken).origin).equal('human');
    should(deriveView(spawned, inputs(tasks)).origin).equal('agent');
  });
});
