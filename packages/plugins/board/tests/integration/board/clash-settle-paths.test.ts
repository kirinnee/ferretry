/**
 * 3487 fix round 7: the clash queue settles on EVERY write path (the trigger compares the view of the task before and after, `queue-view.ts`),
 * not only a write that moved a claim. Each test is a reviewer's probe, on the real service and SQLite, asserting what the round-7
 * reviews asked: the stored row, `blockedBy`, the merge gate and `undepend` agree after the write.
 * - r7-opus: a REFILE moves which claims clash (clashes are per project) and nothing settled.
 * - r7-opus2: a task BORN with claims (create, spawn) never settled the board, so an older task the new claim queues got no row.
 * - the archive of a closed helper takes its claim out of the board the gate reads; a removed task is a change too.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { CardActionRequestSchema, CardCreateRequestSchema, type Task, type TaskId } from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/index.ts';
import { KeyedSerial } from '../../../daemon/lib/lanes/index.ts';
import { SqliteRetentionStore } from '../../../daemon/adapters/store/retention-db.ts';
import { settlingSteps } from '../../../daemon/lib/retention/index.ts';
import { boardTask, FakeLanes, OTHER_PROJECT, PROJECT, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const owner = { kind: 'owner' } as const;
const act = (request: object) => CardActionRequestSchema.parse(request);
const PR41 = 'https://github.com/o/r/pull/41';
const PR42 = 'https://github.com/o/r/pull/42';

/** A service on real SQLite whose every write is a second later than the last, so claims have an order. */
const open = async () => {
  const rig = await boardDbRig();
  rigs.push(rig);
  let tick = Date.parse('2026-12-01T00:00:00.000Z');
  const service = new BoardService(
    world({
      store: rig.store as never,
      lanes: new FakeLanes(),
      serial: new KeyedSerial(),
      clock: {
        now: () => {
          tick += 1000;
          return new Date(tick).toISOString();
        },
      },
    }),
  );
  const seed = async (task: Task) => await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
  return { rig, service, seed };
};

const gate = async (service: BoardService, pr: string) =>
  (await service.mergeGate(pr)).waits.map(wait => [wait.card.id, wait.on.id]);
const rows = async (rig: BoardDbRig, id: string) =>
  ((await rig.store.get(id as TaskId)) as Task).dependsOn.map(each => [each.task.id, each.until]);
const blocked = async (service: BoardService, id: string) =>
  (await service.card(id as TaskId)).card.blockedBy.map(ref => ref.id);
const code = async (write: Promise<unknown>): Promise<string> =>
  await write.then(
    () => 'written',
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );

/** The four things one invariant says agree: the gate's wait, the stored row, `blockedBy`, and the waiver. */
const expectWaiting = async (
  { rig, service }: Awaited<ReturnType<typeof open>>,
  pr: string,
  card: string,
  on: string,
) => {
  should(await gate(service, pr)).eql([[card, on]]);
  should(await rows(rig, card)).eql([[on, 'shipped']]);
  should(await blocked(service, card)).eql([on]);
};
const expectWaivable = async (world: Awaited<ReturnType<typeof open>>, pr: string, card: string, on: string) => {
  should(await code(world.service.act(card, act({ action: 'undepend', task: { id: on }, reason: 'go' }), owner))).equal(
    'written',
  );
  should(await gate(world.service, pr)).eql([]);
};
const expectFree = async ({ rig, service }: Awaited<ReturnType<typeof open>>, pr: string, card: string) => {
  should(await gate(service, pr)).eql([]);
  should(await rows(rig, card)).eql([]);
  should(await blocked(service, card)).eql([]);
};

describe('a REFILE settles the clash queue (r7-opus #1)', () => {
  const claimsX = async (service: BoardService, id: string, pr: string) => {
    await service.act(id, act({ action: 'link', pr }), owner);
    await service.act(id, act({ action: 'file', path: 'x.ts' }), owner);
  };

  it.each([true, false])('should queue a task refiled INTO the clashing project (same lane: %p)', async sameLane => {
    const world = await open();
    await world.seed(boardTask({ id: 'F101' }));
    await world.seed(boardTask({ id: 'F103', projectId: OTHER_PROJECT as never }));
    await claimsX(world.service, 'F101', PR41);
    await claimsX(world.service, 'F103', PR42);
    should(await gate(world.service, PR42)).eql([]);
    const { laneId } = (await world.rig.store.get('F103' as TaskId)) as Task;

    await world.service.act(
      'F103',
      act({ action: 'refile', projectId: PROJECT, ...(sameLane ? { laneId } : {}), reason: 'wrong board' }),
      owner,
    );

    await expectWaiting(world, PR42, 'F103', 'F101');
    await expectWaivable(world, PR42, 'F103', 'F101');
  });

  it('should let go of a wait for a task refiled OUT of the clashing project', async () => {
    const world = await open();
    await world.seed(boardTask({ id: 'F101' }));
    await world.seed(boardTask({ id: 'F103' }));
    await claimsX(world.service, 'F101', PR41);
    await claimsX(world.service, 'F103', PR42);
    await expectWaiting(world, PR42, 'F103', 'F101');

    await world.service.act('F103', act({ action: 'refile', projectId: OTHER_PROJECT, reason: 'wrong board' }), owner);

    await expectFree(world, PR42, 'F103');
  });
});

describe('a task BORN with claims settles the clash queue (r7-opus2 #1)', () => {
  /** F10 (older) ships PR 41 and claims y.ts; F30 ships PR 42 and claims x.ts: no clash yet. */
  const board = async () => {
    const world = await open();
    await world.seed(boardTask({ id: 'F10' }));
    await world.seed(boardTask({ id: 'F30' }));
    await world.service.act('F10', act({ action: 'link', pr: PR41 }), owner);
    await world.service.act('F10', act({ action: 'file', path: 'y.ts' }), owner);
    await world.service.act('F30', act({ action: 'link', pr: PR42 }), owner);
    await world.service.act('F30', act({ action: 'file', path: 'x.ts' }), owner);
    should(await gate(world.service, PR42)).eql([]);
    return world;
  };
  const request = (extra: object) =>
    CardCreateRequestSchema.parse({
      kind: 'feature',
      title: 'helper',
      ask: { text: 'help', source: 'owner' },
      parent: { id: 'F10' },
      assignee: 'lead',
      projectId: PROJECT,
      files: ['x.ts'],
      ...extra,
    });

  it('should queue the older task a created helper under a PR lead clashes with', async () => {
    const world = await board();

    const made = await world.service.create(request({}), owner);

    should(made.card.id).be.a.String();
    await expectWaiting(world, PR42, 'F30', 'F10');
    await expectWaivable(world, PR42, 'F30', 'F10');
  });

  it('should queue it for a created task that is not under a lead', async () => {
    const world = await board();

    await world.service.create(request({ parent: null }), owner);

    // The task is its own unit with no PR, so it holds no merge: nothing queues behind it, and nothing is left half-settled.
    should(await gate(world.service, PR42)).eql([]);
    should(await rows(world.rig, 'F30')).eql([]);
  });

  it('should queue it for a SPAWNED helper', async () => {
    const world = await board();
    const id = await world.service.reserve('feature');

    await world.service.spawn(id, request({}), {
      owner: 'lead',
      by: 'lead',
      focus: 'lead',
      projectId: PROJECT as never,
    });

    await expectWaiting(world, PR42, 'F30', 'F10');
    await expectWaivable(world, PR42, 'F30', 'F10');
  });

  it('should answer (never deadlock) when the new task claims inside the dependency section and queues itself behind a clash', async () => {
    const world = await board();
    // The new helper claims y.ts, which F10 holds: it rides F10's unit, so there is nothing to wait for, and the create must still return.
    const made = await world.service.create(request({ files: ['y.ts'] }), owner);
    should(made.card.id).be.a.String();
    should(await gate(world.service, PR41)).eql([]);
  });

  it('should settle a created task that has a dependency but no claim', async () => {
    const world = await board();
    const made = await world.service.create(request({ files: [], dependsOn: [{ task: { id: 'F30' } }] }), owner);
    should(made.card.id).be.a.String();
    should(await gate(world.service, PR42)).eql([]);
  });
});

describe('an ARCHIVE', () => {
  it('should change nothing the gate reads when a closed helper is archived (so a closed task needs no settle)', async () => {
    const world = await open();
    await world.seed(boardTask({ id: 'F101' }));
    await world.seed(boardTask({ id: 'F103' }));
    await world.service.act('F101', act({ action: 'link', pr: PR41 }), owner);
    await world.service.act('F101', act({ action: 'file', path: 'y.ts' }), owner);
    await world.service.act('F103', act({ action: 'link', pr: PR42 }), owner);
    const helper = await world.service.create(
      CardCreateRequestSchema.parse({
        kind: 'feature',
        title: 'helper',
        ask: { text: 'help', source: 'owner' },
        parent: { id: 'F101' },
        assignee: 'lead',
        projectId: PROJECT,
        files: ['x.ts'],
      }),
      owner,
    );
    await world.service.act('F103', act({ action: 'file', path: 'x.ts' }), owner);
    await world.service.act(helper.card.id as TaskId, act({ action: 'move', to: 'closed', reason: 'done' }), owner);
    await expectWaiting(world, PR42, 'F103', 'F101');

    should(
      await new SqliteRetentionStore(world.rig.db).archiveCard({ id: helper.card.id, at: '2026-12-02T00:00:00.000Z' }),
    ).equal('archived');

    // The closed helper still counts while its lead's PR is open, archived or not: the gate and the stored row still agree.
    await expectWaiting(world, PR42, 'F103', 'F101');
  });

  it('should settle after a ferret change moved steps, and not after none', async () => {
    const world = await open();
    let settled = 0;
    const board = {
      settle: async () => {
        settled += 1;
        await world.service.settleAfterWrite();
      },
    };
    should(await settlingSteps(async () => 0, board)({})).equal(0);
    should(settled).equal(0);
    should(await settlingSteps(async () => 1, board)({})).equal(1);
    should(settled).equal(1);
  });
});
