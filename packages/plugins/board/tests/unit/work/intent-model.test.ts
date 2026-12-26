/**
 * THE INVARIANT, PROVED BY A MODEL (E6h-v2): every dispatcher effect executes one durable per-task intent, and no ferret the scheduler launched
 * lives unless an intent or an assignee names it.
 *
 * The real planner, deadline sweep and reconciler run over the in-memory board store with fake Ferrets, Mailbox and taker that log every call
 * (`support/intent-world.ts`). Random ticks inject: a port that throws, a process that dies before or after any call (and a fresh planner built from
 * the store alone), a helper that finishes or crashes, a switch flip, a cap edit, Conversation off and on, a taker that is down, a start that is
 * refused, a folder that goes missing. After EVERY tick, and at quiescence, the invariant is checked:
 *
 *   a. every effect call (start, stop, resume, order, send, retry, tell) was preceded by a COMMITTED intent of the same key (no intent, no call);
 *   b. at quiescence every live `work:` ferret is named by an open intent or by a task's assignee (everything else was stopped);
 *   c. at quiescence the places held in each project and on the machine are within the cap in force, or within what they were when the quiet phase
 *      began (a cap lowered under a running ferret does not stop it; the quiet phase never grows a scope past its cap);
 *   d. with the switch off the log holds no start, send, retry, resume or order: the only call is the undo-stop of a launch nothing owns;
 *   e. each task holds at most one open intent, intent ids only grow, a closed intent is never reopened;
 *   f. no effect runs twice for one intent unless a fault made its first run's answer unknown (idempotent by key: one ferret per start key, one
 *      message per send key, one execution per order key);
 *   g. a ferret nobody launched is never stopped, switch on or off, EXCEPT as the holder of a failed task (a lead's own helper that holds an overdue
 *      task is stopped, as the spec says; a lead and a person's session never are) or as a unit carrier a hand-over was given up on (released);
 *   h. a failed make task's rounds are ordered stopped whatever holds the task and whatever intent it held when it failed;
 *   i. a start is never made while its project's, or the machine's, live slots already fill the cap in force (caps come from the config, unclamped,
 *      each project with its own entry or the default);
 *   j. at quiescence with the switch on nothing is left open: every intent moved to an outcome.
 *
 * The fakes are as unkind as the real ports: a stop takes effect LATER (Ferrets stops asynchronously), the taker stops the run it finds and never
 * reads the order key, every store read can fail or kill the process, and the world changes between two reads (a cap, the switch, a person taking a
 * task). Every seed has a MACHINE SHAPE: the first 120 seeds run the whole board on one cap each; the next 120 draw, from a generator of their own, which
 * groups of tasks exist, up to three projects, extra ready tasks in each, a project cap each (or the default) and the machine's cap. A mutation that breaks the code in one of the ways listed in the PR body fails one of these checks or a named test.
 */
import { describe, expect, test } from 'bun:test';
import type { Task } from '../../../contract/index.ts';
import { OTHER_PROJECT, PROJECT as PROJECT_ID } from '../../support/board.ts';
import { TOPIC } from '../../support/work.ts';
import {
  type Call,
  type FaultMode,
  type World,
  advance,
  buildWorld,
  child,
  named,
  projectCapOf,
  settleStops,
  slotsHeld,
  THIRD_PROJECT,
  top,
} from '../../support/intent-world.ts';

/** A small deterministic generator, so a failing seed can be replayed. */
const generator = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
};

/** Ferrets nobody launched: a person's own session, and a helper the lead started by itself. */
const HANDS = ['lead', 'human-1', 'round-1'] as const;
const LIVE = {
  lead: undefined,
  'human-1': undefined,
  'lead-helper': 'lead',
  'round-1': 'lead',
  'h-pre': 'lead',
  'h-run': 'lead',
} as const;
const PAST = '2026-12-20T09:00:00.000Z';

/** The board both kinds of test start from: ready steps in a unit, a built step whose agent is idle, a failing helper, a failing make, a crashed holder, a parent. */
const board = (): Task[] => [
  top(),
  child('F2', { priority: 'urgent' }, { files: ['a.ts'] }),
  child('F3', {}, { files: ['a.ts'] }),
  child('F4', { stage: 'built' }, { files: ['b.ts'], assignee: 'h-pre' }),
  child('F5', {}, { files: ['b.ts'] }),
  child('F6', { deadline: PAST }, { files: ['c.ts'], assignee: 'h-run' }),
  child('F7', { kind: 'make', deadline: PAST }, { files: ['d.ts'] }),
  child('F8', {}, { files: ['e.ts'], assignee: 'h-dead' }),
  child('F10', { kind: 'make' }, { files: [] }),
  child('F15', { kind: 'make' }, { files: [] }),
  { ...child('F11', { stage: 'spec' }, { files: [] }), parent: { id: 'F10' } as never },
  child('F12', {}, { files: ['f.ts'], assignee: 'human-1' }),
  // a failing make task its LEAD holds (its rounds are still owed a stop; the lead is told, never stopped), and a failing task a hand-started helper holds
  child('F13', { kind: 'make', deadline: PAST }, { files: ['g.ts'], assignee: 'lead' }),
  child('F14', { deadline: PAST }, { files: ['h.ts'], assignee: 'lead-helper' }),
  // a second project, with its own cap
  named('F20', { kind: 'make', stage: 'spec', topic: TOPIC }, { projectId: OTHER_PROJECT }),
  named('F21', {}, { projectId: OTHER_PROJECT, parent: { id: 'F20' } as never, files: ['o.ts'] }),
  named('F22', {}, { projectId: OTHER_PROJECT, parent: { id: 'F20' } as never, files: ['p.ts'] }),
];

/** One machine shape: what exists, the projects, the caps. */
interface Shape {
  readonly tasks: Task[];
  readonly caps: { project: number; machine: number; by?: Record<string, number> };
}

/**
 * A machine shape drawn from `draw` (a generator of its own, so the seed's main stream stays what it was): which groups of the board exist, up to three
 * projects, extra ready tasks in each (so a cap really binds), a cap for each project or the default, and a machine cap from one to eight.
 */
const shapeOf = (draw: () => number): Shape => {
  const drop = new Set<string>();
  for (const [chance, ids] of [
    [0.8, ['F4', 'F5']],
    [0.8, ['F6']],
    [0.8, ['F7']],
    [0.8, ['F8']],
    [0.8, ['F10', 'F11', 'F15']],
    [0.8, ['F12']],
    [0.8, ['F13', 'F14']],
    [0.75, ['F20', 'F21', 'F22']],
  ] as const)
    if (draw() > chance) for (const id of ids) drop.add(id);
  const tasks = board().filter(task => !drop.has(task.id));
  for (let index = 0, count = Math.floor(draw() * 4); index < count; index += 1)
    tasks.push(child(`F${String(100 + index)}`, {}, { files: [`x${String(index)}.ts`] }));
  const by: Record<string, number> = {};
  const projects: [string, string, readonly string[]][] = [
    [OTHER_PROJECT, 'F20', drop.has('F20') ? [] : ['O']],
    [THIRD_PROJECT, 'F30', draw() < 0.6 ? ['T'] : []],
  ];
  for (const [project, parent, present] of projects) {
    if (present.length === 0) continue;
    if (project === THIRD_PROJECT)
      tasks.push(named(parent, { kind: 'make', stage: 'spec', topic: TOPIC }, { projectId: THIRD_PROJECT }));
    for (let index = 0, count = 1 + Math.floor(draw() * 3); index < count; index += 1)
      tasks.push(
        named(
          `F${String((project === THIRD_PROJECT ? 300 : 200) + index)}`,
          {},
          {
            projectId: project as never,
            parent: { id: parent } as never,
            files: [`${project.slice(0, 2)}${String(index)}.ts`],
          },
        ),
      );
  }
  // A cap only matters where it binds, so each is drawn from what the shape already holds (the live ferrets that hold one of its tasks, and the live round
  // role): a project's cap is that many places and up to two more, the machine's is its whole holding and up to three more. A cap below the holding
  // lets no start through, a cap just above it lets some, and a mutant that ignores a cap starts more than the cap in force.
  const holders = (project: string | undefined): Set<string> =>
    new Set([
      ...tasks.flatMap(task =>
        task.assignee !== null && task.assignee in LIVE && (project === undefined || task.projectId === project)
          ? [task.assignee]
          : [],
      ),
      ...(project === undefined || project === PROJECT_ID ? ['round-1'] : []),
    ]);
  for (const project of [PROJECT_ID, OTHER_PROJECT, THIRD_PROJECT])
    if (draw() < 0.7) by[project] = holders(project).size + Math.floor(draw() * 3);
  return { tasks, caps: { project: 0, machine: holders(undefined).size + Math.floor(draw() * 4), by } };
};

/** The rounds a failing make task has running (a taker stops the run it finds). */
const ROUNDS = ['F7', 'F13'] as const;
const fresh = (options: Parameters<typeof buildWorld>[0]): World => {
  const world = buildWorld(options);
  for (const task of ROUNDS) world.rounds.add(task);
  world.roles.push({ task: 'F15', ferret: 'round-1', project: '11111111-1111-4111-8111-111111111111' });
  return world;
};

// ── the checks ────────────────────────────────────────────────────────────────────────────────────────────────────────
const EFFECTS = new Set(['start', 'stop', 'resume', 'order', 'send', 'retry', 'tell', 'focus']);
const OFF_OPS = new Set(['start', 'send', 'retry', 'resume', 'order']);

/** The invariants of everything that happened so far; `where` says which run, so a failure is replayable. */
const check = (world: World, where: string, checked: { calls: number }): void => {
  const fresh = world.calls.slice(checked.calls);
  checked.calls = world.calls.length;
  for (const call of fresh) {
    const at = `${where}: ${call.op} ${call.key ?? call.ferret ?? ''} (tick ${String(call.tick)}, call ${String(call.seq)})`;
    // (a) no intent, no call
    expect(call.named === 'none' ? `${at} was made with no committed intent` : '').toBe('');
    if (call.op !== 'tell' && call.op !== 'stop')
      expect(call.named === 'intent' ? '' : `${at} had no OPEN intent`).toBe('');
    // (d) the switch off: only the undo of a launch nothing owns
    if (!call.on) {
      expect(OFF_OPS.has(call.op) ? `${at} ran with the switch off` : '').toBe('');
      if (call.op === 'stop')
        expect(
          call.named === 'undo' || call.named === 'orphan' ? '' : `${at} was a ${call.named} stop with the switch off`,
        ).toBe('');
    }
    // (g) a lead, a person's session and a round ferret are never stopped; a lead's helper only as the holder of a failed task or a released carrier
    if (call.op === 'stop') {
      expect(
        (HANDS as readonly string[]).includes(call.ferret ?? '') ? `${at} stopped a ferret nobody may stop` : '',
      ).toBe('');
      if (call.ferret === 'lead-helper')
        expect(
          call.named === 'stop' || call.named === 'release' ? '' : `${at} stopped a hand-started helper for nothing`,
        ).toBe('');
    }
    // an effect is never made for a decision against a work config that has moved
    expect(call.moved ? `${at} was made against a work config that had moved` : '').toBe('');
    // (i) caps come from the config: a start never takes a slot the project does not have
    expect(call.over === '' ? '' : `${at} ${call.over}`).toBe('');
  }
  // a ferret is stopped at most twice in a tick, unless a fault hid the answer: a place that was freed makes the plan (and so the reconciler) run a second
  // time in the same tick, and a stop is asynchronous, so the second pass may ask again. Never more: an undo that closed before the ferret was gone would
  // loop up to its step limit inside ONE pass.
  const stops = new Map<string, string[]>();
  for (const call of world.calls) {
    if (call.op !== 'stop') continue;
    const id = `${String(call.tick)} ${call.ferret ?? ''}`;
    const why = [...(stops.get(id) ?? []), `${call.named}@${String(call.seq)}`];
    stops.set(id, why);
    expect(
      why.length > 2 && !call.afterFault
        ? `${where}: ${call.ferret ?? ''} was stopped three times in tick ${String(call.tick)} (${why.join(', ')})`
        : '',
    ).toBe('');
  }
  // (f) idempotent by key: a run is repeated only when a fault hid the answer of the one before. An ORDER is the one effect that is
  // repeated by design (a failed task's rounds are ordered stopped while its helper is still stopping, and again when it is gone): the taker is
  // idempotent by the intent's key, which is what the `executed` count below proves.
  const runs = new Map<string, Call>();
  for (const call of world.calls) {
    if (call.key === undefined || !['start', 'send'].includes(call.op)) continue;
    const id = `${call.op} ${call.key}`;
    const earlier = runs.get(id);
    if (earlier !== undefined)
      expect(
        call.afterFault
          ? ''
          : `${where}: ${id} ran twice with nothing to hide its first answer (calls ${String(earlier.seq)}, ${String(call.seq)})`,
      ).toBe('');
    runs.set(id, call);
  }
  expect(new Set(world.minted.values()).size).toBe(world.minted.size);
  for (const [key, entry] of world.ledger)
    expect(entry.delivered <= 1 ? '' : `${where}: ${key} was delivered ${String(entry.delivered)} times`).toBe('');
  for (const [key, runs] of world.executed)
    expect(runs <= 1 ? '' : `${where}: the order ${key} was executed ${String(runs)} times`).toBe('');
  // (e) at most one open intent per task, ids that only grow, a closed one never reopened
  for (const task of world.rows()) {
    const intent = task.work?.intent;
    if (intent === undefined) continue;
    const seen = world.seen.intents.get(intent.key);
    expect(seen?.id).toBe(intent.id);
    expect(intent.key.endsWith(`:${String(intent.id)}`)).toBe(true);
  }
  const latest = new Map<string, number>();
  for (const entry of world.seen.intents.values())
    latest.set(entry.task, Math.max(latest.get(entry.task) ?? 0, entry.id));
  for (const task of world.rows()) {
    const intent = task.work?.intent;
    if (intent !== undefined) expect(intent.id).toBe(latest.get(task.id) as number);
  }
};

/** The checks that hold once the world has been left alone: nothing is owed, nothing is orphaned. */
const quiescent = (world: World, where: string, finished: boolean, before?: ReturnType<typeof slotsHeld>): void => {
  // (c) the places held are within the cap in force, or within what the scope held when the quiet phase began: the quiet phase never grows a scope past it
  const held = slotsHeld(world, true);
  for (const [project, ferrets] of held.byProject) {
    const allowed = Math.max(projectCapOf(world.knobs.caps, project), before?.byProject.get(project)?.size ?? 0);
    expect(
      ferrets.size <= allowed
        ? ''
        : `${where}: ${String(ferrets.size)} slots held in project ${project} against a cap of ${String(allowed)}`,
    ).toBe('');
  }
  const machineAllowed = Math.max(world.knobs.caps.machine, before?.machine.size ?? 0);
  expect(
    held.machine.size <= machineAllowed
      ? ''
      : `${where}: ${String(held.machine.size)} slots held on the machine against a cap of ${String(machineAllowed)}`,
  ).toBe('');
  const open = world
    .rows()
    .flatMap(task =>
      task.work?.intent !== undefined && task.work.intent.outcome === undefined ? [task.work.intent] : [],
    );
  const named = new Set([...open.map(intent => intent.key), ...world.rows().flatMap(task => task.assignee ?? [])]);
  const keyOf = new Map([...world.minted].map(([key, ferret]) => [ferret, key]));
  // (b) every live launched ferret is named
  for (const ferret of world.live) {
    const key = keyOf.get(ferret);
    if (key === undefined) continue;
    expect(named.has(key) || named.has(ferret) ? '' : `${where}: ${ferret} (${key}) lives and nothing names it`).toBe(
      '',
    );
  }
  // (h) a task that failed owing a stop has had its rounds stopped
  for (const entry of world.seen.intents.values())
    if (
      finished &&
      entry.kind === 'stop' &&
      entry.outcome === 'done' &&
      (['F7', 'F13'] as string[]).includes(entry.task)
    )
      expect(
        world.rounds.has(entry.task) ? `${where}: ${entry.task} failed owing a stop and its rounds still run` : '',
      ).toBe('');
  // (j) nothing is left open: with the switch on and the world quiet, every intent moved to an outcome
  if (finished)
    expect(
      open.length === 0
        ? ''
        : `${where}: still open: ${open.map(intent => `${intent.kind} ${intent.key} attempt ${String(intent.attempt)}`).join(', ')}`,
    ).toBe('');
};

/** Moves every pending hand-over on: delivered when its ferret is live, failed when it is not (the Mailbox's own work between ticks). */
const settle = (world: World, failRate: number, chance: () => number): void => {
  for (const [key, entry] of world.ledger) {
    if (entry.fate !== 'pending') continue;
    if (!world.live.has(entry.ferret) || chance() < failRate) world.ledger.set(key, { ...entry, fate: 'failed' });
    else world.ledger.set(key, { ...entry, fate: 'delivered', delivered: entry.delivered + 1 });
  }
};

const quietly = (world: World, ticks: number, chance: () => number): Promise<void> =>
  (async () => {
    world.knobs.fault = () => 'none';
    world.knobs.perturb = undefined;
    world.knobs.conversation = true;
    world.knobs.takerFails = false;
    world.knobs.startRefuses = undefined;
    world.knobs.folder = true;
    world.revive();
    for (let tick = 0; tick < ticks; tick += 1) {
      advance(world, 20 * 60_000);
      settleStops(world);
      settle(world, 0, chance);
      await world.run();
    }
  })();

/** What the model really did, by op and why it was justified: the proof that the checks above are not vacuous. */
const reached = new Map<string, number>();
const tally = (world: World): void => {
  for (const call of world.calls)
    reached.set(`${call.op}/${call.named}`, (reached.get(`${call.op}/${call.named}`) ?? 0) + 1);
};

// ── the model ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const SEEDS = 120;
/** The seeds that draw a machine shape of their own start here, so a seed's number says which kind it is. */
const SHAPED = 1000;

describe('the invariant under random ticks, faults and crashes (model test)', () => {
  const seeds = [
    ...Array.from({ length: SEEDS }, (_, index) => index + 1),
    ...Array.from({ length: SEEDS }, (_, index) => SHAPED + index + 1),
  ];
  test.each(seeds)('seed %d', async seed => {
    const chance = generator(seed);
    // a shaped seed draws its machine from a generator of its own: the main stream below is the same one a plain seed draws
    const shape = seed > SHAPED ? shapeOf(generator(seed * 7919 + 13)) : undefined;
    const projectCap = Math.floor(chance() * 5);
    const world = fresh({
      tasks: shape?.tasks ?? board(),
      live: LIVE,
      caps: { ...(shape?.caps ?? { machine: 8 }), project: projectCap },
      on: chance() < 0.85,
    });
    world.knobs.stopLag = chance() < 0.5 ? 0 : 1 + Math.floor(chance() * 2);
    const checked = { calls: 0 };
    // the world changes in the middle of a tick, between one read and the effect that stands on it
    world.knobs.perturb = name => {
      // at a READ, between it and the effect that stands on it: never inside an effect call itself (a switch that flips while the very call is
      // being made cannot be told from one that flipped just after it)
      if (EFFECTS.has(name) || chance() > 0.012) return;
      const roll = chance();
      if (roll < 0.35) world.knobs.on = !world.knobs.on;
      else if (roll < 0.7) world.knobs.caps = { ...world.knobs.caps, project: Math.floor(chance() * 5) };
      else {
        const held = world.rows().filter(task => task.assignee !== null && task.work !== undefined);
        const row = held[Math.floor(chance() * held.length)];
        if (row !== undefined) world.store.cards.set(row.id, { ...row, assignee: 'human-1' });
      }
    };
    const rate = 0.01 + chance() * 0.05;
    world.knobs.fault = (): FaultMode => {
      const roll = chance();
      return roll < rate ? 'throw' : roll < rate * 1.4 ? 'before' : roll < rate * 1.8 ? 'after' : 'none';
    };
    for (let tick = 0; tick < 14; tick += 1) {
      // what happens to the world between two ticks
      advance(world, Math.floor(1 + chance() * 9) * 60_000);
      for (const ferret of [...world.live]) {
        if (!ferret.startsWith('h-') || chance() > 0.12) continue;
        world.live.delete(ferret);
        if (chance() < 0.5) world.ends.set(ferret, 'completed');
      }
      // a person takes a scheduler-launched helper's task for themselves (the helper is then named by nothing); the lead's session ends
      if (chance() < 0.12) {
        const held = world
          .rows()
          .find(
            task => task.assignee !== null && world.minted.has(`work:${task.id}:${String(task.work?.intent?.id ?? 0)}`),
          );
        if (held !== undefined) world.store.cards.set(held.id, { ...held, assignee: 'human-1' });
      }
      if (chance() < 0.08 && world.live.delete('lead')) world.ends.set('lead', 'stopped');
      if (chance() < 0.12) world.knobs.on = !world.knobs.on;
      if (chance() < 0.1) world.knobs.caps = { ...world.knobs.caps, project: Math.floor(chance() * 4) };
      if (chance() < 0.15) world.knobs.conversation = !world.knobs.conversation;
      if (chance() < 0.15) world.knobs.takerFails = !world.knobs.takerFails;
      if (chance() < 0.08)
        world.knobs.startRefuses = world.knobs.startRefuses === undefined ? 'a runtime refused the start' : undefined;
      if (chance() < 0.08) world.knobs.folder = !world.knobs.folder;
      settleStops(world);
      settle(world, 0.2, chance);
      if (world.dead) world.revive();
      await world.run();
      check(world, `seed ${String(seed)} tick ${String(tick + 1)}`, checked);
    }
    // quiescence: the world is left alone, with the switch as it was left and as it is turned on
    world.knobs.on = chance() < 0.5;
    const beforeQuiet = slotsHeld(world, true);
    await quietly(world, 5, chance);
    check(world, `seed ${String(seed)} quiet`, checked);
    quiescent(world, `seed ${String(seed)} quiet (switch ${world.knobs.on ? 'on' : 'off'})`, false, beforeQuiet);
    world.knobs.on = true;
    const beforeOn = slotsHeld(world, true);
    await quietly(world, 6, chance);
    check(world, `seed ${String(seed)} on`, checked);
    quiescent(world, `seed ${String(seed)} on`, true, beforeOn);
    tally(world);
  });

  test('the seeds REACHED every kind of effect: a start, an undo, a stop of a failed task, a release, an order, a send, a retry, a resume and an orphan stop', () => {
    console.log(JSON.stringify([...reached]));
    for (const reachedBy of [
      'start/intent',
      'order/intent',
      'send/intent',
      'retry/intent',
      'resume/intent',
      'stop/stop',
      'stop/undo',
      'stop/orphan',
    ])
      expect(reached.get(reachedBy) ?? 0).toBeGreaterThan(0);
  });
});

describe('a crash at EVERY call of a tick, before it and after it, converges to the same board', () => {
  const run = async (crashAt: number | undefined, mode: FaultMode): Promise<{ world: World; calls: number }> => {
    const world = fresh({ tasks: board(), live: LIVE, caps: { project: 6, machine: 8 } });
    const checked = { calls: 0 };
    const initial = slotsHeld(world, true);
    if (crashAt !== undefined) world.knobs.fault = (_name, n) => (n === crashAt ? mode : 'none');
    await world.run();
    const calls = world.counter;
    check(world, `crash ${String(crashAt)} ${mode}`, checked);
    world.knobs.fault = () => 'none';
    world.revive();
    for (let tick = 0; tick < 6; tick += 1) {
      advance(world, 20 * 60_000);
      settle(world, 0, () => 1);
      await world.run();
    }
    check(world, `crash ${String(crashAt)} ${mode} then quiet`, checked);
    quiescent(world, `crash ${String(crashAt)} ${mode}`, true, initial);
    return { world, calls };
  };
  const shape = (world: World): string =>
    JSON.stringify(
      world
        .rows()
        .map(task => [
          task.id,
          task.work?.stage,
          task.assignee === null ? null : task.assignee.replace(/^h-\d+$/u, 'h'),
          task.work?.intent?.kind,
          task.work?.intent?.outcome?.kind,
        ]),
    );

  // Every point in both modes, dealt over 2 x SHARES tests: as one test the sweep passed the 5 s limit on a busy server, and at 8 tests one still did
  // (load about 90; each of the 8 took 0.5 s quiet). At 32 tests each holds every 16th point, a quarter of the work of one of the 8.
  // Share s takes the points s, s + SHARES, s + 2 x SHARES ... so the tests together hold EVERY point from 1 to the last call, in both modes.
  const SHARES = 16;
  // A limit of its own, because the default one measures the server here: at a load above 300 one share took 6,786 ms while its siblings took 0.1 to 2 s,
  // with no expectation failed. It is pure computing, so it cannot hang on anything outside; the slow-file gate (30 s a file) still counts its real time.
  const SHARE_LIMIT_MS = 60_000;
  for (const mode of ['before', 'after'] as const)
    for (let share = 1; share <= SHARES; share += 1)
      test(
        `every crash point leaves the invariant true and the same tasks held as the run that never crashed (${mode}, share ${String(share)} of ${String(SHARES)})`,
        async () => {
          const clean = await run(undefined, 'none');
          expect(clean.calls).toBeGreaterThan(20);
          for (let point = share; point <= clean.calls; point += SHARES) {
            const crashed = await run(point, mode);
            expect(shape(crashed.world)).toBe(shape(clean.world));
          }
        },
        SHARE_LIMIT_MS,
      );
});

describe('4059 r1 GPT 4: the quiescence cap oracle counts a start that holds its place by its key before any ferret exists', () => {
  const reservedWorld = (caps: { project: number; machine: number }): World =>
    buildWorld({
      tasks: [top(), child('F2', { intent: { id: 1, kind: 'start', key: 'work:F2:1', config: 'x', attempt: 0 } })],
      caps,
      on: false,
    });

  test('an open, unlaunched start holds one place in its project and on the machine', () => {
    const held = slotsHeld(reservedWorld({ project: 1, machine: 1 }), true);
    expect([held.byProject.get(PROJECT_ID)?.size ?? 0, held.machine.size]).toEqual([1, 1]);
  });

  test('the at-start check leaves reservations out: the start being made is itself one', () => {
    const held = slotsHeld(reservedWorld({ project: 1, machine: 1 }));
    expect([held.byProject.get(PROJECT_ID)?.size ?? 0, held.machine.size]).toEqual([0, 0]);
  });

  test('over a zero cap the oracle fails; within the cap, or within what the quiet phase began with, it holds', () => {
    const over = reservedWorld({ project: 0, machine: 0 });
    expect(() => quiescent(over, 'zero cap', false)).toThrow();
    expect(() => quiescent(reservedWorld({ project: 1, machine: 1 }), 'cap one', false)).not.toThrow();
    expect(() => quiescent(over, 'lowered under it', false, slotsHeld(over, true))).not.toThrow();
  });

  test('a start that launched is counted once, as its ferret, never as a ferret and a reservation', () => {
    const world = reservedWorld({ project: 1, machine: 1 });
    world.live.add('h-1');
    world.minted.set('work:F2:1', 'h-1');
    const held = slotsHeld(world, true);
    expect([...(held.byProject.get(PROJECT_ID) ?? [])]).toEqual(['h-1']);
    expect([...held.machine]).toEqual(['h-1']);
  });
});
