/**
 * THE ONE INVARIANT of the clash queue (3487 fix round 5), as a property over the real service on real SQLite: after EVERY
 * write, every wait the merge gate holds is a stored row, shown in `blockedBy`, and `undepend` (the documented waiver) takes it
 * out; a wait that was waived or freed on purpose never comes back as what it was.
 *
 * Random (seeded) sequences of block / unblock of every kind, depend / undepend (an owner override included), claim, release,
 * link PR, DROP / REOPEN, REPARENT and a MOVE into and out of a closed lane (3487 round 6: the writes that move the claims
 * without making one) over four tasks:
 * F1 (lead), F2 (F1's helper: rides F1's PR), F3 and F4 (each its own PR). A failure prints the seed and every step.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { CardActionRequestSchema, type Task, type TaskId } from '../../../contract/index.ts';
import { BoardIndex, BoardService } from '../../../daemon/lib/board/index.ts';
import { planClashes } from '../../../daemon/lib/board/clash-queue.ts';
import { openWorking } from '../../../daemon/lib/board/working-index.ts';
import { KeyedSerial } from '../../../daemon/lib/lanes/index.ts';
import { boardTask, FakeLanes, lanes, MACHINE, PROJECT, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

const owner = { kind: 'owner' } as const;
const act = (request: object) => CardActionRequestSchema.parse(request);
const IDS = ['F1', 'F2', 'F3', 'F4'] as const;
const PRS: Readonly<Record<string, string>> = {
  F1: 'https://github.com/o/r/pull/41',
  F3: 'https://github.com/o/r/pull/42',
  F4: 'https://github.com/o/r/pull/43',
};
const PATHS = ['x.ts', 'dir/', 'dir/a.ts', 'y.ts'] as const;
const KINDS = ['build-after', 'release-after', 'decision', 'legal-review', 'spec-after', 'someone-else', 'my-own-kind'];
const SHIP_KINDS = new Set(['build-after', 'release-after', 'shipped', 'released']);
const SEEDS = 200;
const STEPS = 24;

/** A small seeded generator (mulberry32): the same seed, the same sequence. */
const generator = (seed: number) => {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  return { next, pick };
};

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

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
  await seed(boardTask({ id: 'F1' }));
  await seed(boardTask({ id: 'F2', parent: { id: 'F1' } }));
  await seed(boardTask({ id: 'F3' }));
  await seed(boardTask({ id: 'F4' }));
  return { rig, service };
};

type Step = { readonly request: Record<string, unknown>; readonly id: string };

/** What the sequence may do next, given what is stored (so most steps are meaningful, and a few are refused). */
const choose = (random: ReturnType<typeof generator>, stored: ReadonlyMap<string, Task>): Step => {
  const id = random.pick(IDS);
  const task = stored.get(id) as Task;
  const others = IDS.filter(other => other !== id);
  const on = { id: random.pick(others) };
  const rows = task.dependsOn;
  // Writes that change which claims are live or how the units rank, without a claim of their own (round 6).
  const moves = random.next();
  if (moves < 0.04) return { id, request: { action: 'drop', reason: 'not needed' } };
  if (moves < 0.08)
    return { id, request: { action: 'reopen', to: 'todo', reason: 'back', ask: { text: 'again', source: 'owner' } } };
  if (moves < 0.13)
    return { id, request: { action: 'reparent', parent: random.pick([null, ...others.map(ref => ({ id: ref }))]) } };
  if (moves < 0.17) return { id, request: { action: 'move', to: 'closed', reason: 'done' } };
  if (moves < 0.21) return { id, request: { action: 'move', to: 'todo', reason: 'more to do' } };
  if (moves < 0.25) {
    const until = random.pick([...KINDS, 'shipped', 'released']);
    return { id, request: { action: 'depend', task: on, until, override: { reason: 'owner says go' } } };
  }
  const roll = random.next();
  if (roll < 0.3) return { id, request: { action: 'file', path: random.pick(PATHS) } };
  if (roll < 0.36 && task.files.length > 0)
    return { id, request: { action: 'file', path: random.pick(task.files), release: true, reason: 'done' } };
  if (roll < 0.46 && PRS[id] !== undefined) return { id, request: { action: 'link', pr: PRS[id] } };
  if (roll < 0.58) {
    const kind = random.pick(KINDS);
    return { id, request: { action: 'block', reason: 'wait', kind, on } };
  }
  if (roll < 0.66) {
    return { id, request: { action: 'depend', task: on, until: random.pick(['shipped', 'released']) } };
  }
  if (roll < 0.84 && rows.length > 0) {
    const row = random.pick(rows);
    return { id, request: { action: 'unblock', kind: String(row.until), on: row.task, reason: 'go' } };
  }
  if (roll < 0.9) return { id, request: { action: 'unblock', kind: random.pick(KINDS), on } };
  if (rows.length > 0) return { id, request: { action: 'undepend', task: random.pick(rows).task, reason: 'go' } };
  return { id, request: { action: 'undepend', task: on, reason: 'go' } };
};

/** One run of a seed: every assertion after every step, the whole log in the failure. */
const run = async (seed: number): Promise<void> => {
  const { rig, service } = await open();
  const random = generator(seed);
  const log: string[] = [];
  let dump = '';
  const fail = (why: string): never => {
    throw new Error(`seed ${String(seed)}: ${why}\n  steps:\n    ${log.join('\n    ')}\n  stored:\n    ${dump}`);
  };
  const snapshot = async (): Promise<Map<string, Task>> =>
    new Map(await Promise.all(IDS.map(async id => [id, (await rig.store.get(id as TaskId)) as Task] as const)));
  /** Pairs a person waived or freed on purpose (`task>target>kind`), until they write that wait again. */
  const waived = new Set<string>();
  const freed = new Set<string>();

  const check = async (): Promise<readonly [string, string][]> => {
    const stored = await snapshot();
    dump = [...stored.values()]
      .map(
        task =>
          `${task.id} files=${JSON.stringify(task.files)} rows=${JSON.stringify(task.dependsOn.map(each => [each.task.id, each.until]))} released=${JSON.stringify(task.facts?.released)} notes=${JSON.stringify(task.history.filter(event => event.type === 'note').map(event => (event as { text: string }).text))}`,
      )
      .join('\n    ');
    const gateWaits: [string, string][] = [];
    /** The gate's waits that are stored rows: what `undepend` can take out. */
    const rowed: [string, string][] = [];
    for (const pr of Object.values(PRS)) {
      for (const wait of (await service.mergeGate(pr)).waits) gateWaits.push([wait.card.id, wait.on.id]);
    }
    for (const [card, on] of gateWaits) {
      // (a) a stored row, and the board shows it
      const holder = stored.get(card) as Task;
      const row = holder.dependsOn.find(each => each.task.id === on);
      if (row === undefined) {
        // The one declared exception: a wait the queue REFUSES to store (it would close a loop, or pass the dependency cap) and
        // reports as unqueued. Asked of the queue itself, not of a note: the history window drops old notes.
        const board = new BoardIndex((await openWorking(rig.store)).cards, MACHINE);
        const plan = planClashes(holder, holder.files, board, new Map([[PROJECT, lanes(PROJECT)]]));
        if (plan.waits.some(each => each.card.id === on))
          fail(`the gate holds ${card} behind ${on}, the queue would store it, and it is not stored`);
        if (!plan.unqueued.some(each => each.card.id === on))
          fail(
            `the gate holds ${card} behind ${on} but ${card} has no stored row and the queue neither stores nor refuses it`,
          );
        continue;
      }
      rowed.push([card, on]);
      const blocked = (await service.card(card as TaskId)).card.blockedBy.map(ref => ref.id);
      if (!blocked.includes(on)) fail(`the gate holds ${card} behind ${on} but blockedBy is [${blocked.join(', ')}]`);
    }
    // (c) a wait freed or waived on purpose does not come back as what it was
    for (const key of freed) {
      const [card, on, kind] = key.split('>') as [string, string, string];
      const back = (stored.get(card) as Task).dependsOn.some(
        each => each.task.id === on && String(each.until) === kind && each.freedAt === undefined,
      );
      if (back) fail(`the freed ${kind} wait ${card} -> ${on} came back`);
    }
    for (const key of waived) {
      const [card, on] = key.split('>') as [string, string];
      if ((stored.get(card) as Task).dependsOn.some(each => each.task.id === on))
        fail(`the waived wait ${card} -> ${on} came back as a row`);
    }
    return rowed;
  };

  for (let index = 0; index < STEPS; index += 1) {
    const stored = await snapshot();
    // (b) now and then take a wait the gate holds out with undepend: it must be accepted, and the gate must let go of it
    const held = await check();
    if (held.length > 0 && random.next() < 0.2) {
      const [card, on] = random.pick(held);
      log.push(`undepend ${card} ${on}`);
      await service.act(card, act({ action: 'undepend', task: { id: on }, reason: 'go' }), owner).catch(error => {
        fail(`undepend ${card} ${on} was refused: ${String((error as Error).message)}`);
      });
      waived.add(`${card}>${on}`);
      const after = await check();
      if (after.some(([c, o]) => c === card && o === on))
        fail(`the gate still holds ${card} behind ${on} after undepend`);
      continue;
    }
    const step = choose(random, stored);
    log.push(`${step.id} ${JSON.stringify(step.request)}`);
    if (process.env.CLASH_TRACE !== undefined) console.log(seed, log.at(-1), JSON.stringify(held), dump);
    const written = await service.act(step.id, act(step.request), owner).then(
      () => true,
      (error: unknown) => {
        const code = (error as { code?: string }).code;
        if (code === undefined) fail(`an unexpected failure: ${String(error)}`);
        return false;
      },
    );
    if (written) {
      const request = step.request;
      const pair = (target: unknown) => `${step.id}>${String((target as { id: string }).id)}`;
      if (request.action === 'block' || request.action === 'depend') {
        const target = (request.on ?? request.task) as { id: string };
        waived.delete(pair(target));
        for (const key of [...freed]) if (key.startsWith(`${pair(target)}>`)) freed.delete(key);
      }
      if (request.action === 'undepend') waived.add(pair(request.task));
      if (request.action === 'unblock' && request.on !== undefined) {
        const kind = String(request.kind);
        const after = (await rig.store.get(step.id as TaskId)) as Task;
        if (
          SHIP_KINDS.has(kind) &&
          (after.facts?.released ?? []).some(ref => ref.id === (request.on as { id: string }).id)
        ) {
          waived.add(pair(request.on));
        } else if (!SHIP_KINDS.has(kind)) {
          freed.add(`${pair(request.on)}>${kind}`);
        }
      }
    }
    await check();
  }
};

describe('the clash queue invariant, over random sequences on real SQLite', () => {
  it(`should hold after every step of ${String(SEEDS)} seeded sequences`, async () => {
    // CLASH_SEED=<n> replays one failing seed.
    const only = Number(process.env.CLASH_SEED ?? 0);
    for (let seed = only > 0 ? only : 1; seed <= (only > 0 ? only : SEEDS); seed += 1) {
      await run(seed);
      await rigs.splice(0)[0]?.dispose();
    }
    should(true).be.true();
  }, 600_000);
});
