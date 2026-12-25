/**
 * THE ONE INVARIANT of the clash queue (3487 fix rounds 5-7), as a property over the real service on real SQLite: after EVERY
 * write, every wait the merge gate holds is a stored row, shown in `blockedBy`, and `undepend` (the documented waiver) takes it
 * out; a wait that was waived or freed on purpose never comes back as what it was.
 *
 * Random (seeded) sequences over four tasks in TWO projects (F1 lead, F2 its helper, F3 in the other project, F4), plus the
 * tasks the sequence makes. Every step is drawn from EVERY action the action schema accepts (`CardActionRequestSchema.options`,
 * enumerated, never a hand list: a new action is drawn at once, and the build fails until it has a step, `STEPS_OF`), plus
 * create and spawn (a task BORN, with claims, under a lead or not). A failure prints the seed and every step.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import {
  CardActionRequestSchema,
  CardCreateRequestSchema,
  type Task,
  type TaskActionRequest,
  type TaskId,
} from '../../../contract/index.ts';
import { BoardIndex, BoardService } from '../../../daemon/lib/board/index.ts';
import { planClashes } from '../../../daemon/lib/board/clash-queue.ts';
import { openWorking } from '../../../daemon/lib/board/working-index.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/index.ts';
import { boardTask, MACHINE, OTHER_PROJECT, PROJECT, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

const owner = { kind: 'owner' } as const;
const act = (request: object) => CardActionRequestSchema.parse(request);
const START = ['F1', 'F2', 'F3', 'F4'] as const;
/** The most tasks one sequence holds: the ones it starts with and the ones it makes. */
const MAX_TASKS = 8;
const PRS: Readonly<Record<string, string>> = {
  F1: 'https://github.com/o/r/pull/41',
  F3: 'https://github.com/o/r/pull/42',
  F4: 'https://github.com/o/r/pull/43',
};
const PATHS = ['x.ts', 'dir/', 'dir/a.ts', 'y.ts'] as const;
const KINDS = [
  'build-after',
  'release-after',
  'decision',
  'legal-review',
  'spec-after',
  'someone-else',
  'stack-after',
  'my-own-kind',
];
const SHIP_KINDS = new Set(['build-after', 'release-after', 'shipped', 'released']);
/** Blocking: 30 seeds (about a tenth of the work, every action still drawn, see the end of the file). `FY_TEST_FULL=1` (nightly): all 300. */
const SEEDS = process.env.FY_TEST_FULL === '1' ? 300 : 30;
const STEPS = 28;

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
  // F3 starts on the OTHER board: a refile into and out of the clashing project is a step like any other.
  await seed(boardTask({ id: 'F3', projectId: OTHER_PROJECT as never }));
  await seed(boardTask({ id: 'F4' }));
  // The counter starts at F1: move it past the four seeded tasks, so a task the sequence makes has a new id.
  for (const _ of START) await service.reserve('feature');
  return { rig, service };
};

/** One step: an action on a task, or a task made (`create`, or `spawn` the way a start makes a helper). */
type Step =
  | { readonly kind: 'act'; readonly id: string; readonly request: Record<string, unknown>; readonly ferret?: string }
  | { readonly kind: 'create' | 'spawn'; readonly request: Record<string, unknown> };

type Random = ReturnType<typeof generator>;
/** What a maker may draw from: the task acted on, the others, and what is stored. */
interface Draw {
  readonly random: Random;
  readonly id: string;
  readonly task: Task;
  readonly others: readonly string[];
  readonly on: { readonly id: string };
}
type ActionName = TaskActionRequest['action'];
type Maker = (draw: Draw) => Record<string, unknown>;
const ask = { text: 'again', source: 'owner' };

/**
 * A step for EVERY action the schema accepts, keyed by the action's own name: `Record<ActionName, ...>` makes the build fail
 * for an action added to the schema without one, and the draw below reads the names from the schema, so none is left out.
 */
const STEPS_OF: Record<ActionName, Maker> = {
  focus: () => ({}),
  block: ({ random, on }) => ({
    reason: 'wait',
    ...random.pick([{}, { kind: random.pick(KINDS) }, { kind: random.pick(KINDS), on }]),
  }),
  unblock: ({ random, task, on }) => {
    const row = task.dependsOn.length > 0 ? random.pick(task.dependsOn) : undefined;
    return random.next() < 0.7 && row !== undefined
      ? { kind: String(row.until), on: row.task, reason: 'go' }
      : { kind: random.pick(KINDS), on };
  },
  depend: ({ random, on }) => ({
    task: on,
    until: random.pick([...KINDS, 'shipped', 'released']),
    ...(random.next() < 0.3 ? { override: { reason: 'owner says go' } } : {}),
  }),
  undepend: ({ random, task, on }) => ({
    task: task.dependsOn.length > 0 ? random.pick(task.dependsOn).task : on,
    reason: 'go',
  }),
  snooze: ({ random, on }) => ({
    ends: [
      random.pick([{ kind: 'done', task: on.id }, { kind: 'release' }, { kind: 'merged', repo: 'o/r', number: 7 }]),
    ],
    why: 'not yet',
    asked: 'it can wait',
  }),
  wake: () => ({ reason: 'now' }),
  drop: () => ({ reason: 'not needed' }),
  clarify: () => ({ text: 'more words', source: 'owner' }),
  link: ({ random, id }) =>
    PRS[id] !== undefined && random.next() < 0.8 ? { pr: PRS[id] } : { branch: 'work/branch' },
  assign: ({ random }) => ({ assignee: random.pick(['lead', 'helper', null]) }),
  claim: () => ({}),
  adopt: () => ({ reason: 'the lead is gone' }),
  note: () => ({ text: 'a note' }),
  edit: ({ random }) => ({ title: `a title ${String(random.next())}` }),
  file: ({ random, task }) =>
    task.files.length > 0 && random.next() < 0.25
      ? { path: random.pick(task.files), release: true, reason: 'done' }
      : { path: random.pick(PATHS) },
  order: ({ random }) => ({ order: random.pick([null, 1, 2]) }),
  visibility: ({ random }) => ({ visibility: random.pick(['public', 'private']) }),
  reparent: ({ random, others }) => ({ parent: random.pick([null, ...others.map(ref => ({ id: ref }))]) }),
  refile: ({ random }) => ({ projectId: random.pick([PROJECT, OTHER_PROJECT]), reason: 'wrong board' }),
};

/** Every action the action schema accepts, read from the schema itself. */
const ACTIONS: readonly ActionName[] = CardActionRequestSchema.options.map(option => option.shape.action.value);
/** The ways a task is born (a request, or a start). */
const BIRTHS = ['create', 'spawn'] as const;

/** Every kind of step the sequences have drawn: the smaller blocking sample must still draw them all. */
const drawn = new Set<string>();

/** What the sequence may do next, given what is stored (so most steps are meaningful, and a few are refused). */
const choose = (random: Random, stored: ReadonlyMap<string, Task>): Step => {
  const ids = [...stored.keys()];
  const kind = random.pick<ActionName | (typeof BIRTHS)[number]>([...ACTIONS, ...BIRTHS]);
  drawn.add(kind);
  if (kind === 'create' || kind === 'spawn') {
    if (stored.size >= MAX_TASKS) return choose(random, stored);
    const parent = random.pick([null, ...ids]);
    return {
      kind,
      request: {
        kind: 'feature',
        title: 'a made task',
        ask,
        assignee: 'lead',
        projectId: random.pick([PROJECT, OTHER_PROJECT]),
        parent: parent === null ? null : { id: parent },
        files: random.pick([
          [],
          [random.pick(PATHS)],
          [random.pick(PATHS), random.pick(PATHS)].filter((path, at, all) => all.indexOf(path) === at),
        ]),
      },
    };
  }
  const id = random.pick(ids);
  const others = ids.filter(other => other !== id);
  const maker = STEPS_OF[kind] as Maker | undefined;
  if (maker === undefined) throw new Error(`the action ${kind} has no step: add one to STEPS_OF`);
  const on = { id: random.pick(others) };
  return {
    kind: 'act',
    id,
    request: { action: kind, ...maker({ random, id, task: stored.get(id) as Task, others, on }) },
    ...(kind === 'focus' || kind === 'claim' || kind === 'adopt' ? { ferret: 'lead' } : {}),
  };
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
  /** Every task the sequence holds: the four it starts with, and each one it makes. */
  const known: string[] = [...START];
  const snapshot = async (): Promise<Map<string, Task>> =>
    new Map(await Promise.all(known.map(async id => [id, (await rig.store.get(id as TaskId)) as Task] as const)));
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
        const plan = planClashes(holder, holder.files, board);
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
    log.push(`${step.kind === 'act' ? step.id : step.kind} ${JSON.stringify(step.request)}`);
    if (process.env.CLASH_TRACE !== undefined) console.log(seed, log.at(-1), JSON.stringify(held), dump);
    const born = async (): Promise<void> => {
      const request = CardCreateRequestSchema.parse(step.request);
      if (step.kind === 'spawn') {
        const id = await service.reserve('feature');
        await service.spawn(id, request, {
          owner: 'lead',
          by: 'lead',
          focus: 'lead',
          projectId: request.projectId as never,
        });
        known.push(id);
      } else known.push((await service.create(request, owner)).card.id);
    };
    const written = await (step.kind === 'act'
      ? service.act(
          step.id,
          act(step.request),
          step.ferret === undefined ? owner : { kind: 'ferret', ferret: step.ferret },
        )
      : born()
    ).then(
      () => true,
      (error: unknown) => {
        const code = (error as { code?: string }).code;
        if (code === undefined) fail(`an unexpected failure: ${String(error)} ${(error as Error).stack ?? ''}`);
        return false;
      },
    );
    if (written && step.kind === 'act') {
      const request = step.request;
      const pair = (target: unknown) => `${step.id}>${String((target as { id: string }).id)}`;
      // A block that names no task (the old external wait, a block on the world) writes no wait on a task.
      if ((request.action === 'block' || request.action === 'depend') && (request.on ?? request.task) !== undefined) {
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

  it('draws every action the schema accepts, and both ways a task is born, in the sample it ran', () => {
    // After the run above (a replay of one seed draws fewer on purpose).
    if (Number(process.env.CLASH_SEED ?? 0) > 0) return;
    should([...ACTIONS, ...BIRTHS].filter(kind => !drawn.has(kind))).eql([]);
  });
});
