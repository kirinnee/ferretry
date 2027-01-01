/**
 * The per-path probes of the E6h reviews (r1 and r2, GPT and Opus), each as a DIRECTED scenario of the intent reconciler on the fault-injection world
 * (`support/intent-world.ts`). The model test proves the invariant over random runs; these name the paths the reviewers found, one by one.
 */
import { describe, expect, test } from 'bun:test';
import type { Task } from '../../../contract/index.ts';
import { dispatchLine } from '../../../daemon/lib/work/reconciler.ts';
import { PROJECT } from '../../support/board.ts';
import { advance, buildWorld, child, named, top, topAtWork, type World } from '../../support/intent-world.ts';

const MINUTE = 60_000;
const OWNER_BLOCK = [
  { kind: 'owner-action', on: null, freedBy: 'approved', since: '2026-12-20T09:00:00.000Z', note: 'waiting' },
] as never;

/** A built step whose agent `h-pre` is alive and idle, and the next step of the same unit. */
const unit = (): Task[] => [
  top(),
  child('F4', { stage: 'built' }, { files: ['b.ts'], assignee: 'h-pre' }),
  child('F5', {}, { files: ['b.ts'] }),
];
const LIVE = { lead: undefined, 'h-pre': 'lead' } as const;
const ticks = async (world: World, count: number, minutes = 5): Promise<void> => {
  for (let each = 0; each < count; each += 1) {
    advance(world, minutes * MINUTE);
    if (world.dead) world.revive();
    await world.run();
  }
};
/** What the Mailbox's ledger says of one send, changed: the way a delivery or a failure arrives between two ticks. */
const ledgerOf = (
  world: World,
  key: string,
  change: Partial<NonNullable<ReturnType<World['ledger']['get']>>>,
): void => {
  const entry = world.ledger.get(key);
  if (entry === undefined) throw new Error(`the ledger holds no send ${key}`);
  world.ledger.set(key, { ...entry, ...change });
};
/** Kills the process once, right after the first call named `call` (its answer is lost). */
const crashOnceAfter = (world: World, call: string): void => {
  let done = false;
  world.knobs.fault = name => {
    if (name !== call || done) return 'none';
    done = true;
    return 'after';
  };
};
const intentOf = (world: World, id: string) => world.store.cards.get(id)?.work?.intent;
const callsOf = (world: World, op: string) => world.calls.filter(call => call.op === op);

describe('r1 GPT 1, r2 GPT 3: a hand-over is the Mailbox ledger’s, and a failed one is retried, not stranded', () => {
  test('a failed send is retried when the ledger’s backoff allows, then delivered and committed: the step is the agent’s', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    await world.run();
    // the helper was gone when the Mailbox tried: the ledger says failed
    const key = [...world.ledger.keys()][0] as string;
    expect(key).toBe('work-next:F5:1');
    ledgerOf(world, key, { fate: 'failed', retryAt: Date.parse(world.clock.now) + MINUTE });
    await ticks(world, 1, 2);
    expect(callsOf(world, 'retry')).toHaveLength(1);
    // the retry was accepted; the Mailbox delivers it
    ledgerOf(world, key, { fate: 'delivered', delivered: 1 });
    await ticks(world, 1);
    expect(world.store.cards.get('F5')?.assignee).toBe('h-pre');
    expect(intentOf(world, 'F5')?.outcome).toEqual({ kind: 'done' });
  });

  test('a hand-over the ledger says was DELIVERED is never undone when Conversation then goes off: the working helper is not stopped', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    await world.run();
    const key = [...world.ledger.keys()][0] as string;
    ledgerOf(world, key, { fate: 'delivered', delivered: 1 });
    await ticks(world, 1);
    expect(world.store.cards.get('F5')?.assignee).toBe('h-pre');
    world.knobs.conversation = false;
    await ticks(world, 6);
    expect(callsOf(world, 'stop')).toEqual([]);
    expect(world.live.has('h-pre')).toBe(true);
  });

  test('Conversation off while the hand-over is open WAITS: nothing is sent again, given up on, or stopped, however long it lasts', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    world.knobs.conversation = false;
    await ticks(world, 8, 20);
    expect(intentOf(world, 'F5')).toMatchObject({ kind: 'continue' });
    expect(intentOf(world, 'F5')?.outcome).toBeUndefined();
    expect(callsOf(world, 'stop')).toEqual([]);
    world.knobs.conversation = true;
    await ticks(world, 1);
    expect(callsOf(world, 'send')).toHaveLength(1);
  });
});

describe('r1 GPT 2, r2 GPT 4, r1 GPT 3: an effect never runs after the switch, the config or the task moved', () => {
  test('a switch that goes off DURING the ledger read sends and retries nothing afterwards', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    world.knobs.fault = name => {
      if (name === 'record') world.knobs.on = false;
      return 'none';
    };
    await world.run();
    expect(
      world.calls.filter(call => !call.on && ['send', 'retry', 'start', 'order', 'resume'].includes(call.op)),
    ).toEqual([]);
  });

  test('a switch that goes off before the SECOND taker stops the next order', async () => {
    const failing = child('F2', { kind: 'make', deadline: '2026-12-20T09:00:00.000Z' }, { files: ['z.ts'] });
    const world = buildWorld({ tasks: [top(), failing], live: LIVE, caps: { project: 4, machine: 8 } });
    world.knobs.fault = name => {
      if (name === 'order') world.knobs.on = false;
      return 'none';
    };
    await world.run();
    // the order the first taker answered was made while the switch was on; nothing is ordered once it is off, on this tick or the next
    const ordered = callsOf(world, 'order').length;
    expect(ordered).toBe(1);
    await ticks(world, 3);
    expect(callsOf(world, 'order')).toHaveLength(ordered);
  });

  test('a continuation whose task GAINS an open block is cancelled: nothing is sent, nothing assigned', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    world.knobs.fault = name => (name === 'send' ? 'throw' : 'none');
    await world.run();
    expect(intentOf(world, 'F5')).toMatchObject({ kind: 'continue' });
    const sends = callsOf(world, 'send').length;
    const row = world.store.cards.get('F5') as Task;
    world.store.cards.set('F5', { ...row, worldBlocks: OWNER_BLOCK } as never);
    world.knobs.fault = () => 'none';
    await ticks(world, 2);
    expect(intentOf(world, 'F5')?.outcome).toMatchObject({ kind: 'cancelled' });
    expect(callsOf(world, 'send')).toHaveLength(sends);
    expect(world.store.cards.get('F5')?.assignee).toBeNull();
  });

  test('both running caps set to zero after a continue intent was committed cancels it (the config digest moved)', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    world.knobs.fault = name => (name === 'send' ? 'throw' : 'none');
    await world.run();
    const sends = callsOf(world, 'send').length;
    world.knobs.fault = () => 'none';
    world.knobs.caps = { project: 0, machine: 0 };
    await ticks(world, 2);
    expect(intentOf(world, 'F5')?.outcome).toMatchObject({ kind: 'cancelled' });
    expect(callsOf(world, 'send')).toHaveLength(sends);
    expect(world.store.cards.get('F5')?.assignee).toBeNull();
  });
});

describe('r2 GPT 2, r2 Opus: a launch is committed, undone or stopped as an orphan: never a helper running without a task', () => {
  test('a task that is dropped between the launch and its commit has its launched helper UNDONE (stopped), and the intent is closed', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    world.knobs.fault = name => {
      if (name === 'start') {
        const row = world.store.cards.get('F2') as Task;
        world.store.cards.set('F2', { ...row, dropped: { reason: 'not needed', at: world.clock.now } } as never);
      }
      return 'none';
    };
    await world.run();
    await ticks(world, 1);
    expect(callsOf(world, 'stop').map(call => call.named)).toContain('undo');
    expect(world.live.has('h-1')).toBe(false);
    expect(world.store.cards.get('F2')?.assignee).toBeNull();
    expect(intentOf(world, 'F2')?.outcome).toMatchObject({ kind: 'cancelled' });
  });

  test('a launched helper whose task a PERSON gave to someone else is named by nothing and is stopped by the orphan sweep, with the switch off too', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined, 'human-1': undefined },
      caps: { project: 4, machine: 8 },
    });
    await world.run();
    expect(world.live.has('h-1')).toBe(true);
    const row = world.store.cards.get('F2') as Task;
    world.store.cards.set('F2', { ...row, assignee: 'human-1' });
    world.knobs.on = false;
    await ticks(world, 1);
    expect(callsOf(world, 'stop').map(call => [call.ferret, call.named])).toEqual([['h-1', 'orphan']]);
    expect(world.live.has('human-1')).toBe(true);
  });

  test('a ferret nobody launched (a person’s, a lead’s helper) is never stopped, switch on or off', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined, 'human-1': undefined, 'lead-helper': 'lead' },
      caps: { project: 4, machine: 8 },
    });
    await ticks(world, 2);
    world.knobs.on = false;
    await ticks(world, 2);
    expect(
      callsOf(world, 'stop').filter(call => ['human-1', 'lead-helper', 'lead'].includes(call.ferret ?? '')),
    ).toEqual([]);
  });
});

describe('r1 GPT 5: a terminal reservation is not a launch: the replacement count is bounded by real launches', () => {
  test('a helper that dies the moment it starts is replaced at most 3 times, then the task goes to its lead', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    for (let tick = 0; tick < 14; tick += 1) {
      advance(world, 10 * MINUTE);
      await world.run();
      for (const ferret of [...world.live].filter(each => each.startsWith('h-'))) {
        world.live.delete(ferret);
        world.ends.set(ferret, 'stopped');
      }
    }
    // one launch each time the scheduler really launched; a stopped end is a CHOSEN end, so the first one goes straight back to the lead
    expect(callsOf(world, 'start').length).toBeLessThanOrEqual(4);
    expect(world.store.cards.get('F2')?.work?.stage).toBe('parked');
    expect(world.store.cards.get('F2')?.work?.launches ?? 0).toBeLessThanOrEqual(4);
  });
});

describe('r1 GPT 4, r2 GPT 5, r1 Opus 1: a refusal is written once and costs nothing after: no place, no ping-pong, no event per tick', () => {
  test('a task with no topic lead: the start is refused ONCE (a closed intent), and N more ticks write nothing to it', async () => {
    const world = buildWorld({
      tasks: [named('F2', {}, { files: ['a.ts'] })],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    await ticks(world, 2);
    expect(intentOf(world, 'F2')?.outcome).toMatchObject({ kind: 'refused', code: 'no-lead' });
    const written = world.store.writes.filter(task => task.id === 'F2').length;
    await ticks(world, 8);
    expect(world.store.writes.filter(task => task.id === 'F2').length).toBe(written);
    expect(callsOf(world, 'start')).toEqual([]);
  });

  test('a refused task takes no place: the startable task behind it gets the only one', async () => {
    const world = buildWorld({
      tasks: [top(), named('F2', { priority: 'urgent' }, { files: ['a.ts'] }), child('F3', {}, { files: ['b.ts'] })],
      live: { lead: undefined },
      caps: { project: 1, machine: 8 },
    });
    await ticks(world, 3);
    expect(callsOf(world, 'start').map(call => call.key)).toEqual(['work:F3:1']);
  });

  test('a runtime that refuses the start closes it as a refusal after the paced tries, and never starts a ferret', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    world.knobs.startRefuses = 'the runtime does not offer that model';
    await ticks(world, 8, 15);
    expect(intentOf(world, 'F2')?.outcome).toMatchObject({ kind: 'refused', code: 'start-refused' });
    expect(world.live.size).toBe(1);
    const written = world.store.writes.filter(task => task.id === 'F2').length;
    await ticks(world, 6, 15);
    expect(world.store.writes.filter(task => task.id === 'F2').length).toBe(written);
  });

  test('a computer that is full for twenty minutes uses up no try: it starts when there is room, and its lead hears both once', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    world.knobs.startRefuses = 'The machine is overloaded; try again in a few minutes.';
    await ticks(world, 40, 0.5);
    expect(callsOf(world, 'start').length).toBeGreaterThan(10);
    expect(callsOf(world, 'start').length).toBeLessThanOrEqual(21);
    expect(intentOf(world, 'F2')).toMatchObject({ kind: 'start', attempt: 0 });
    expect(intentOf(world, 'F2')?.outcome).toBeUndefined();
    const waits = 'this computer is too busy. It starts by itself, and you are told.';
    expect(world.heard).toEqual([`F2 waits: ${waits}`]);
    const notes = (world.store.cards.get('F2')?.history ?? []).flatMap(each =>
      each.type === 'note' ? [each.text] : [],
    );
    expect(notes).toEqual(['it waits: this computer is too busy']);
    expect(world.warnings).toEqual([]);
    world.knobs.startRefuses = undefined;
    await ticks(world, 4, 1);
    expect(world.store.cards.get('F2')?.assignee).toBe('h-1');
    expect(world.heard).toEqual([`F2 waits: ${waits}`, 'h-1 is on F2']);
  });

  test('a line for its lead that cannot be kept is a warning, and the task still starts when there is room', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    world.knobs.linesFail = true;
    world.knobs.startRefuses = 'The machine is overloaded; try again in a few minutes.';
    await ticks(world, 3, 1);
    expect(world.heard).toEqual([]);
    expect(world.warnings).toEqual(['could not keep a line about &F2 for its lead: the lines cannot be written']);
    expect(intentOf(world, 'F2')).toMatchObject({ kind: 'start', attempt: 0 });
    world.knobs.startRefuses = undefined;
    await ticks(world, 4, 1);
    expect(world.store.cards.get('F2')?.assignee).toBe('h-1');
  });

  test('a restart while it waits tells nobody twice, and any other refusal still ends after five tries', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    world.knobs.startRefuses = 'Memory is low; try again in a few minutes.';
    await ticks(world, 3, 1);
    world.revive();
    await ticks(world, 3, 1);
    expect(world.heard).toHaveLength(1);
    world.knobs.startRefuses = 'the runtime does not offer that model';
    const before = callsOf(world, 'start').length;
    await ticks(world, 8, 15);
    expect(callsOf(world, 'start').length - before).toBe(5);
    expect(intentOf(world, 'F2')?.outcome).toMatchObject({ kind: 'refused', code: 'start-refused' });
  });

  test('a person moving the task clears its refusal: the next tick plans it again', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    world.knobs.folder = false;
    await ticks(world, 2);
    expect(intentOf(world, 'F2')?.outcome).toMatchObject({ kind: 'refused', code: 'no-folder' });
    world.knobs.folder = true;
    await ticks(world, 2);
    // the folder fact changed: the refusal no longer stands
    expect(world.store.cards.get('F2')?.assignee).toBe('h-1');
  });
});

describe('r2 GPT 8: a failed task’s stop is retried until it ends, even with no live role to find it by', () => {
  test('a taker that is down is retried (paced) and the order is taken once it is up: one execution', async () => {
    const failing = child('F2', { kind: 'make', deadline: '2026-12-20T09:00:00.000Z' }, { files: ['z.ts'] });
    const world = buildWorld({ tasks: [top(), failing], live: { lead: undefined }, caps: { project: 4, machine: 8 } });
    world.knobs.takerFails = true;
    world.rounds.add('F2');
    await ticks(world, 3, 3);
    expect(intentOf(world, 'F2')).toMatchObject({ kind: 'stop' });
    expect(intentOf(world, 'F2')?.outcome).toBeUndefined();
    world.knobs.takerFails = false;
    await ticks(world, 4, 15);
    expect(intentOf(world, 'F2')?.outcome).toEqual({ kind: 'done' });
    expect([...world.executed.values()]).toEqual([1]);
  });

  test('a helper that holds a failed task is stopped (politely), and the stop intent closes when it is gone', async () => {
    const failing = child('F2', { deadline: '2026-12-20T09:00:00.000Z' }, { files: ['z.ts'], assignee: 'h-run' });
    const world = buildWorld({
      tasks: [top(), failing],
      live: { lead: undefined, 'h-run': 'lead' },
      caps: { project: 4, machine: 8 },
    });
    await ticks(world, 3, 3);
    expect(callsOf(world, 'stop').map(call => [call.ferret, call.named])).toEqual([['h-run', 'stop']]);
    expect(intentOf(world, 'F2')?.outcome).toEqual({ kind: 'done' });
  });

  test('a lead that holds a failed task is told once and never stopped', async () => {
    const failing = child('F2', { deadline: '2026-12-20T09:00:00.000Z' }, { files: ['z.ts'], assignee: 'lead' });
    const world = buildWorld({ tasks: [top(), failing], live: { lead: undefined }, caps: { project: 4, machine: 8 } });
    await ticks(world, 3, 3);
    expect(callsOf(world, 'stop')).toEqual([]);
    expect(callsOf(world, 'tell').length).toBeLessThanOrEqual(1);
    expect(world.live.has('lead')).toBe(true);
  });
});

describe('a lead is resumed once and taken as the task’s holder; a launch that is already running is committed, not repeated', () => {
  test('a parent task whose lead is not running resumes it (paced) and tells it once', async () => {
    const parent = topAtWork();
    const world = buildWorld({
      tasks: [parent, child('F2')],
      live: { 'lead-x': undefined },
      caps: { project: 4, machine: 8 },
    });
    world.live.clear();
    world.ends.set('lead', 'stopped');
    await ticks(world, 3);
    expect(callsOf(world, 'resume').map(call => call.ferret)).toEqual(['lead']);
    expect(world.live.has('lead')).toBe(true);
  });

  test('a start key whose ferret is already running (the daemon died before the commit) is committed: one ferret, no second start', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    world.knobs.fault = (name, n) => (name === 'write' && n === 11 ? 'throw' : 'none');
    await world.run();
    await ticks(world, 2);
    expect(callsOf(world, 'start').length).toBeLessThanOrEqual(2);
    expect(world.minted.size).toBe(1);
    expect(world.store.cards.get('F2')?.assignee).toBe('h-1');
  });
});

describe('what the reconciler does when a port it reads fails, or answers less than it was asked', () => {
  test('open intents that cannot be read: nothing is driven and nothing is stopped; the next tick drives them', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    world.knobs.fault = name => (name === 'store.openIntents' ? 'throw' : 'none');
    await world.run();
    // the planner committed the intent (it does not read the intents), but nothing could act on it
    expect(callsOf(world, 'start')).toEqual([]);
    expect(callsOf(world, 'stop')).toEqual([]);
    world.knobs.fault = () => 'none';
    await ticks(world, 1);
    expect(world.store.cards.get('F2')?.assignee).toBe('h-1');
  });

  test('no Mailbox at all: a hand-over WAITS (unknown) and never assigns the step on a guess', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    world.knobs.noHandOver = true;
    world.revive();
    await ticks(world, 4);
    expect(intentOf(world, 'F5')).toMatchObject({ kind: 'continue' });
    expect(intentOf(world, 'F5')?.outcome).toBeUndefined();
    expect(world.store.cards.get('F5')?.assignee).toBeNull();
    expect(callsOf(world, 'send')).toEqual([]);
  });

  test('a send that left NO record is one paced attempt of the intent, and a later tick tries again', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    world.knobs.dropSends = true;
    await world.run();
    expect(intentOf(world, 'F5')?.attempt).toBe(1);
    expect(intentOf(world, 'F5')?.nextAt).toBeDefined();
    const sends = callsOf(world, 'send').length;
    await ticks(world, 1, 0);
    // still backing off: no second send inside the pause
    expect(callsOf(world, 'send')).toHaveLength(sends);
    await ticks(world, 1, 5);
    expect(callsOf(world, 'send').length).toBeGreaterThan(sends);
  });

  test('a focus that fails does not undo the commit: the task is the helper’s', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    world.knobs.fault = name => (name === 'focus' ? 'throw' : 'none');
    await world.run();
    expect(world.store.cards.get('F2')?.assignee).toBe('h-1');
    expect(intentOf(world, 'F2')?.outcome).toEqual({ kind: 'done' });
  });

  test('a start whose task a live ferret came to hold is no longer wanted: it is cancelled and launches nothing more', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined, 'human-1': undefined },
      caps: { project: 4, machine: 8 },
    });
    world.knobs.fault = name => (name === 'start' ? 'throw' : 'none');
    await world.run();
    expect(intentOf(world, 'F2')).toMatchObject({ kind: 'start' });
    world.knobs.fault = () => 'none';
    const row = world.store.cards.get('F2') as Task;
    world.store.cards.set('F2', { ...row, assignee: 'human-1' });
    await ticks(world, 2);
    expect(intentOf(world, 'F2')?.outcome).toMatchObject({ kind: 'cancelled' });
    expect(world.minted.size).toBe(0);
  });

  test('a failed make task that no taker takes (no active rounds) is closed: nothing was running to stop', async () => {
    const failing = child('F2', { kind: 'make', deadline: '2026-12-20T09:00:00.000Z' }, { files: ['z.ts'] });
    const world = buildWorld({ tasks: [top(), failing], live: LIVE, caps: { project: 4, machine: 8 } });
    world.knobs.takerDeclines = true;
    await ticks(world, 2, 3);
    expect(intentOf(world, 'F2')?.outcome).toEqual({ kind: 'done' });
    expect([...world.executed.values()]).toEqual([]);
  });
});

describe('the dispatch line the daemon logs', () => {
  test('is nothing for a pass that did nothing, and counts what a pass started, continued, resumed and stopped', () => {
    const none = { started: [], continued: [], resumed: [], ordered: [], stopped: [], closed: [], freed: false };
    expect(dispatchLine(undefined)).toBeUndefined();
    expect(dispatchLine(none)).toBeUndefined();
    expect(
      dispatchLine({
        ...none,
        started: [{ task: 'F1', ferret: 'h' }],
        stopped: [{ task: null, ferret: 'x', why: 'w' }],
      }),
    ).toBe('the work dispatch: started 1, continued 0, resumed 0, stopped 1');
  });
});

// ── 4005 r1: the failed task's stop is never lost; every effect re-checks what it stands on; ownership is durable ──────────────────────────────
const PAST = '2026-12-20T09:00:00.000Z';
const HELD_BY_LIMITED = [
  {
    seq: 1,
    at: '2026-10-30T10:00:00.000Z',
    laneId: 'new',
    type: 'created',
    actor: { kind: 'owner', via: 'limited-device' },
  },
] as never;

describe('r1 Opus 1: a failed make task’s round stop is never lost', () => {
  test('path A: a make task its LEAD holds has its rounds ordered stopped, the lead is told once and never stopped', async () => {
    const failing = child('F9', { kind: 'make', deadline: PAST }, { files: ['g.ts'], assignee: 'lead' });
    const world = buildWorld({ tasks: [top(), failing], live: { lead: undefined }, caps: { project: 4, machine: 8 } });
    world.rounds.add('F9');
    await ticks(world, 3, 3);
    expect(world.rounds.has('F9')).toBe(false);
    expect(callsOf(world, 'order').length).toBeGreaterThan(0);
    expect(callsOf(world, 'stop')).toEqual([]);
    expect(callsOf(world, 'tell')).toHaveLength(1);
    expect(intentOf(world, 'F9')).toMatchObject({ kind: 'stop', outcome: { kind: 'done' } });
  });

  test('path B: the task fails while it holds an OPEN start (launched, commit lost): the stop supersedes it, the rounds stop and the launch is undone', async () => {
    const make = child(
      'F7',
      { kind: 'make', deadline: '2026-12-20T10:03:00.000Z' },
      { files: ['d.ts'], assignee: 'h-dead' },
    );
    const world = buildWorld({ tasks: [top(), make], live: { lead: undefined }, caps: { project: 4, machine: 8 } });
    world.rounds.add('F7');
    crashOnceAfter(world, 'start');
    await world.run();
    expect(intentOf(world, 'F7')).toMatchObject({ kind: 'start', id: 1 });
    expect(world.rounds.has('F7')).toBe(true);
    world.knobs.fault = () => 'none';
    world.revive();
    await ticks(world, 4, 5);
    expect(world.rounds.has('F7')).toBe(false);
    expect(intentOf(world, 'F7')).toMatchObject({ kind: 'stop', id: 2, outcome: { kind: 'done' } });
    expect(world.live.has(world.minted.get('work:F7:1') as string)).toBe(false);
  });

  test('a ferret the lead started by hand that holds an overdue task is stopped as its holder (the spec); the lead and a person never are', async () => {
    const failing = child('F6', { deadline: PAST }, { files: ['c.ts'], assignee: 'lead-helper' });
    const person = child('F8', { deadline: PAST }, { files: ['c2.ts'], assignee: 'human-1' });
    const world = buildWorld({
      tasks: [top(), failing, person],
      live: { lead: undefined, 'lead-helper': 'lead', 'human-1': undefined },
      caps: { project: 4, machine: 8 },
    });
    await ticks(world, 3, 3);
    expect(callsOf(world, 'stop').map(call => [call.ferret, call.named])).toEqual([['lead-helper', 'stop']]);
  });
});

describe('r1 GPT 1: an effect re-checks what it stands on, after the last await before it', () => {
  /** Runs `act` at the first store read after the read named `after`: between the facts of a step and its effect. */
  const during = (world: World, after: string, act: () => void, at = 'store.get'): void => {
    let seen = false;
    let done = false;
    world.knobs.perturb = name => {
      if (name === after) seen = true;
      else if (seen && !done && name === at) {
        done = true;
        act();
      }
    };
  };

  test('the switch going off, an owner block or a config edit landing at ANY of the reads before a start launches nothing under them', async () => {
    const edits: [string, (world: World) => void][] = [
      [
        'the switch',
        world => {
          world.knobs.on = false;
        },
      ],
      [
        'a cap',
        world => {
          world.knobs.caps = { project: 0, machine: 8 };
        },
      ],
      [
        'an owner block',
        world => {
          const row = world.store.cards.get('F2') as Task;
          world.store.cards.set('F2', { ...row, worldBlocks: OWNER_BLOCK } as never);
        },
      ],
    ];
    for (const [label, edit] of edits)
      for (let nth = 1; nth <= 10; nth += 1) {
        const world = buildWorld({
          tasks: [top(), child('F2')],
          live: { lead: undefined },
          caps: { project: 4, machine: 8 },
        });
        let reads = 0;
        let armed = false;
        let wrong = '';
        world.knobs.perturb = name => {
          if (name === 'reservationOf') armed = true;
          if (armed && name === 'store.get') reads += 1;
          if (armed && name === 'store.get' && reads === nth) edit(world);
          if (name === 'start') {
            const row = world.store.cards.get('F2') as Task;
            if (!world.knobs.on || world.knobs.caps.project === 0 || (row.worldBlocks?.length ?? 0) > 0)
              wrong = `${label} at read ${String(nth)}`;
          }
        };
        await world.run();
        expect(wrong).toBe('');
      }
  });

  test('a cap set to zero while the ledger was read sends nothing', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    await world.run();
    const key = [...world.ledger.keys()][0] as string;
    world.ledger.delete(key);
    during(world, 'record', () => {
      world.knobs.caps = { project: 0, machine: 8 };
    });
    await ticks(world, 1);
    expect(callsOf(world, 'send')).toHaveLength(1);
  });

  test('an owner block added during a DELIVERED ledger read assigns nobody', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    await world.run();
    const key = [...world.ledger.keys()][0] as string;
    ledgerOf(world, key, { fate: 'delivered', delivered: 1 });
    during(
      world,
      'record',
      () => {
        const row = world.store.cards.get('F5') as Task;
        world.store.cards.set('F5', { ...row, worldBlocks: OWNER_BLOCK } as never);
      },
      'write',
    );
    await ticks(world, 1);
    expect(world.store.cards.get('F5')?.assignee).toBeNull();
  });

  test('a carrier a Board write made busy while the hand-over was decided is sent nothing', async () => {
    const tasks = [...unit(), child('F8', {}, { files: ['z.ts'] })];
    const world = buildWorld({ tasks, live: LIVE, caps: { project: 4, machine: 8 } });
    // the carrier's own held-tasks read is the last thing the admission reads about the carrier (the task is read after it)
    world.knobs.pageReads = true;
    during(
      world,
      'record',
      () => {
        const row = world.store.cards.get('F8') as Task;
        world.store.cards.set('F8', { ...row, assignee: 'h-pre' });
      },
      'store.ferretPage',
    );
    await world.run();
    expect(callsOf(world, 'send')).toEqual([]);
  });

  test('a task a person took between the launch and the commit is not overwritten: the launch is undone', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined, 'human-1': undefined },
      caps: { project: 4, machine: 8 },
    });
    // the person takes it at the moment of the commit's own write
    world.knobs.perturb = name => {
      // the first write after the launch was recorded is the commit's own
      if (name !== 'write' || (world.store.cards.get('F2')?.work?.helpers?.length ?? 0) === 0) return;
      const row = world.store.cards.get('F2') as Task;
      if (row.assignee === null) world.store.cards.set('F2', { ...row, assignee: 'human-1' });
    };
    await ticks(world, 3);
    expect(world.store.cards.get('F2')?.assignee).toBe('human-1');
    expect(callsOf(world, 'stop').map(call => call.named)).toEqual(['undo']);
  });
});

describe('r1 Opus P2: the helper that took its own task before the commit landed is committed, never stopped', () => {
  test('a start whose commit was lost, then the helper claims the task: the intent closes done and nothing is stopped', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    crashOnceAfter(world, 'start');
    await world.run();
    const ferret = world.minted.get('work:F2:1') as string;
    const row = world.store.cards.get('F2') as Task;
    world.store.cards.set('F2', { ...row, assignee: ferret });
    world.knobs.fault = () => 'none';
    world.revive();
    await ticks(world, 3);
    expect(callsOf(world, 'stop')).toEqual([]);
    expect(world.store.cards.get('F2')?.assignee).toBe(ferret);
    expect(intentOf(world, 'F2')?.outcome).toEqual({ kind: 'done' });
  });
});

describe('r1 GPT 3: the orphan sweep protects a hand-over’s carrier and loses no older live launch', () => {
  test('a carrier the scheduler launched, named by a pending hand-over whose source assignment was cleared, is not stopped', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    world.minted.set('work:F4:1', 'h-pre');
    await world.run();
    expect(intentOf(world, 'F5')).toMatchObject({ kind: 'continue', ferret: 'h-pre' });
    const source = world.store.cards.get('F4') as Task;
    world.store.cards.set('F4', { ...source, assignee: null });
    await ticks(world, 2);
    expect(callsOf(world, 'stop')).toEqual([]);
  });

  test('a launch older than the reservations Ferrets keeps is still stopped once nothing names it, with the switch off', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    await world.run();
    const ferret = world.minted.get('work:F2:1') as string;
    expect(world.store.cards.get('F2')?.assignee).toBe(ferret);
    expect(world.store.cards.get('F2')?.work?.helpers).toEqual([{ key: 'work:F2:1', ferret }]);
    world.expired.add('work:F2:1');
    const row = world.store.cards.get('F2') as Task;
    world.store.cards.set('F2', { ...row, assignee: null, work: { ...row.work, stage: 'parked' } } as Task);
    world.knobs.on = false;
    await ticks(world, 3);
    expect(callsOf(world, 'stop').map(call => [call.ferret, call.named])).toEqual([[ferret, 'orphan']]);
    // the record of a helper that is gone is dropped
    await ticks(world, 1);
    expect(world.store.cards.get('F2')?.work?.helpers).toBeUndefined();
  });
});

describe('R9: an open start owns the ferret ITS key launched, and no other helper of the task', () => {
  test('the helper its own launch recorded is kept past an expired reservation; an older recorded helper nothing names is swept', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    // the process dies at the commit's write: the launch was recorded, nothing was assigned
    world.knobs.fault = name =>
      name === 'write' && (world.store.cards.get('F2')?.work?.helpers?.length ?? 0) > 0 ? 'before' : 'none';
    await world.run();
    const own = world.minted.get('work:F2:1') as string;
    expect(world.store.cards.get('F2')?.work?.helpers).toEqual([{ key: 'work:F2:1', ferret: own }]);
    // an older helper the board recorded under another key, still live, that a person unassigned
    world.live.add('old-h');
    world.minted.set('work:F2:0', 'old-h');
    const row = world.store.cards.get('F2') as Task;
    world.store.cards.set('F2', {
      ...row,
      work: { ...row.work, helpers: [{ key: 'work:F2:0', ferret: 'old-h' }, ...(row.work?.helpers ?? [])] },
    } as Task);
    // Ferrets forgot the reservation of the key, and the start can make no progress (its commit's write keeps failing): the intent stays open
    world.knobs.fault = name => (name === 'write' ? 'throw' : 'none');
    world.expired.add('work:F2:1');
    world.revive();
    await ticks(world, 3, 0.1);
    expect(intentOf(world, 'F2')).toMatchObject({ kind: 'start', key: 'work:F2:1' });
    expect(intentOf(world, 'F2')?.outcome).toBeUndefined();
    expect(callsOf(world, 'stop').map(call => [call.ferret, call.named])).toEqual([['old-h', 'orphan']]);
    expect(world.live.has(own)).toBe(true);
  });
});

describe('r1 GPT 5: a reservation whose launch never ran spends no replacement', () => {
  test('the start is refused, nothing is assigned, and the replacement count does not move', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    world.minted.set('work:F2:1', 'h-9');
    world.failedKeys.add('work:F2:1');
    await ticks(world, 2);
    expect(callsOf(world, 'start')).toEqual([]);
    expect(world.store.cards.get('F2')?.assignee).toBeNull();
    expect(world.store.cards.get('F2')?.work?.launches).toBeUndefined();
    expect(intentOf(world, 'F2')?.outcome).toMatchObject({ kind: 'refused', code: 'start-refused' });
  });
});

describe('r1 GPT 6: the start authority guards a unit hand-over and a lead resume as it guards a start', () => {
  test('a step moved into work from a limited device is not handed to its unit’s agent', async () => {
    const tasks = unit().map(task => (task.id === 'F5' ? ({ ...task, history: HELD_BY_LIMITED } as Task) : task));
    const world = buildWorld({ tasks, live: LIVE, caps: { project: 4, machine: 8 } });
    await ticks(world, 2);
    expect(callsOf(world, 'send')).toEqual([]);
    expect(intentOf(world, 'F5')?.outcome).toMatchObject({ kind: 'refused', code: 'no-authority' });
  });

  test('a parent moved into work from a limited device does not resume its lead', async () => {
    const parent = {
      ...topAtWork(),
      history: HELD_BY_LIMITED,
    } as unknown as Task;
    const world = buildWorld({
      tasks: [parent, child('F2')],
      live: { 'lead-x': undefined },
      caps: { project: 4, machine: 8 },
    });
    world.live.clear();
    world.ends.set('lead', 'stopped');
    await ticks(world, 3);
    expect(callsOf(world, 'resume')).toEqual([]);
  });
});

describe('r1 GPT 7: a config change with a send already pending queues no second hand-over', () => {
  test('the pending message settles first; a delivered one is committed, whatever the caps did', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    await world.run();
    expect([...world.ledger.keys()]).toEqual(['work-next:F5:1']);
    world.knobs.caps = { project: 3, machine: 8 };
    await ticks(world, 2);
    expect([...world.ledger.keys()]).toEqual(['work-next:F5:1']);
    ledgerOf(world, 'work-next:F5:1', { fate: 'delivered', delivered: 1 });
    await ticks(world, 1);
    expect(world.store.cards.get('F5')?.assignee).toBe('h-pre');
    expect(callsOf(world, 'send')).toHaveLength(1);
  });
});

describe('r1 Opus notes: a resume is paced, so a lead that dies again is not resumed twice in a tick', () => {
  test('one resume a tick however often the lead dies', async () => {
    const parent = topAtWork();
    const world = buildWorld({
      tasks: [parent, child('F2')],
      live: { 'lead-x': undefined },
      caps: { project: 4, machine: 8 },
    });
    world.live.clear();
    world.ends.set('lead', 'stopped');
    world.knobs.perturb = name => {
      if (name === 'store.get') world.live.delete('lead');
    };
    await ticks(world, 1);
    expect(callsOf(world, 'resume')).toHaveLength(1);
  });
});

describe('r1 GPT 1: a failed task’s stop is not made once the switch went off at any read before it', () => {
  test('flipped at every read of a tick: no stop of a helper, no order, no tell is made with dispatch off', async () => {
    for (let nth = 1; nth <= 25; nth += 1) {
      const failing = child('F2', { kind: 'make', deadline: PAST }, { files: ['z.ts'], assignee: 'h-run' });
      const world = buildWorld({
        tasks: [top(), failing],
        live: { lead: undefined, 'h-run': 'lead' },
        caps: { project: 4, machine: 8 },
      });
      world.rounds.add('F2');
      let reads = 0;
      let wrong = '';
      world.knobs.perturb = name => {
        if (name === 'store.get') reads += 1;
        if (name === 'store.get' && reads === nth) world.knobs.on = false;
        if (
          ['stop', 'order', 'tell'].includes(name) &&
          !world.knobs.on &&
          world.calls.every(call => call.seq !== world.counter)
        )
          wrong = `${name} at read ${String(nth)}`;
      };
      await ticks(world, 1, 1);
      expect(wrong).toBe('');
    }
  });
});

describe('what the reconciler does at the edges of a lead and of a given-up hand-over', () => {
  test('a lead Ferrets refuses to resume is a paced attempt, never a take: the task is not assigned', async () => {
    const parent = topAtWork();
    const world = buildWorld({
      tasks: [parent, child('F2')],
      live: { 'lead-x': undefined },
      caps: { project: 4, machine: 8 },
    });
    world.live.clear();
    world.ends.set('lead', 'stopped');
    world.knobs.resumeRefuses = 'the runtime refused';
    await ticks(world, 2);
    expect(callsOf(world, 'resume').length).toBeGreaterThan(0);
    expect(world.store.cards.get('F1')?.assignee).toBeNull();
    expect(intentOf(world, 'F1')).toMatchObject({ kind: 'lead', attempt: expect.any(Number) });
  });

  test('a lead that has CRASHED past the replacement cap is not resumed again: the task goes back to it parked, with a note', async () => {
    const parent = {
      ...top(),
      assignee: 'lead',
      work: { ...(top().work as object), stage: 'work', launches: 4 },
    } as unknown as Task;
    const world = buildWorld({
      tasks: [parent, child('F2')],
      live: { 'lead-x': undefined },
      caps: { project: 4, machine: 8 },
    });
    world.live.clear();
    await ticks(world, 2);
    expect(callsOf(world, 'resume')).toEqual([]);
    expect(world.store.cards.get('F1')?.work?.stage).toBe('parked');
  });

  test('a hand-over the Mailbox gave up on releases its carrier when it holds nothing else: it is stopped (politely) and the intent closes', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    await world.run();
    ledgerOf(world, 'work-next:F5:1', { fate: 'failed', attempts: 4 });
    await ticks(world, 1);
    expect(callsOf(world, 'stop').map(call => [call.ferret, call.named])).toEqual([['h-pre', 'release']]);
    expect(world.seen.intents.get('work-next:F5:1')?.outcome).toBe('gave-up');
  });
});

// ── 4005 r2: the stop paths re-check, the round stop is independent, a resume is write-ahead, a launch is durable from the launch ─────────────────
describe('r2 Opus 1 / GPT 1, 2: the two stops that never launched anything re-check right before the effect', () => {
  /** Runs the scenario with `act` happening at the `nth` port call of a tick that is not an effect, for every nth, and returns what went wrong. */
  const everyRead = async (
    build: () => World,
    act: (world: World) => void,
    wrong: (world: World, effect: string) => string,
  ): Promise<string[]> => {
    const found: string[] = [];
    for (let nth = 1; nth <= 40; nth += 1) {
      const world = build();
      let seen = 0;
      world.knobs.perturb = name => {
        // an effect is judged at the moment it is made, from the world as it is THEN
        if (['start', 'stop', 'resume', 'order', 'send', 'retry', 'tell', 'focus'].includes(name)) {
          const problem = wrong(world, name);
          if (problem !== '') found.push(`at call ${String(nth)}: ${problem}`);
          return;
        }
        seen += 1;
        if (seen === nth) act(world);
      };
      await ticks(world, 1, 3);
    }
    return found;
  };

  test('Q1: a unit carrier the scheduler never launched is not released once the switch went off, at any read', async () => {
    const found = await everyRead(
      () => {
        const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
        world.ledger.set('work-next:F5:1', { ferret: 'h-pre', delivered: 0, fate: 'failed', attempts: 4 });
        return world;
      },
      world => {
        world.knobs.on = false;
      },
      (world, effect) => (effect === 'stop' && !world.knobs.on ? 'a carrier was stopped with dispatch off' : ''),
    );
    expect(found).toEqual([]);
  });

  test('a release that the switch held back leaves the intent open, and is made once dispatch is on again', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    world.ledger.set('work-next:F5:1', { ferret: 'h-pre', delivered: 0, fate: 'failed', attempts: 4 });
    // the switch goes off at the release's own read of what the carrier holds: after the execute gate, before the stop
    let flipped = false;
    world.knobs.pageReads = true;
    world.knobs.perturb = name => {
      if (name !== 'store.ferretPage' || flipped) return;
      flipped = true;
      world.knobs.on = false;
    };
    await ticks(world, 1);
    expect(callsOf(world, 'stop')).toEqual([]);
    expect(intentOf(world, 'F5')?.outcome).toBeUndefined();
    world.knobs.perturb = undefined;
    world.knobs.on = true;
    await ticks(world, 1);
    expect(callsOf(world, 'stop').map(call => [call.ferret, call.named])).toEqual([['h-pre', 'release']]);
  });

  test('N4: a carrier that holds another step is never released', async () => {
    const tasks = [...unit(), child('F8', { stage: 'work' }, { files: ['q.ts'], assignee: 'h-pre' })];
    const world = buildWorld({ tasks, live: LIVE, caps: { project: 4, machine: 8 } });
    world.ledger.set('work-next:F5:1', { ferret: 'h-pre', delivered: 0, fate: 'failed', attempts: 4 });
    world.store.cards.set('F5', {
      ...(world.store.cards.get('F5') as Task),
      work: {
        ...(world.store.cards.get('F5')?.work as object),
        intent: { id: 1, kind: 'continue', key: 'work-next:F5:1', ferret: 'h-pre', config: 'x', attempt: 0 },
      },
    } as Task);
    await ticks(world, 2);
    expect(callsOf(world, 'stop')).toEqual([]);
  });

  test('Q2: a hand-started helper a person took the failed task from is not stopped, at any read', async () => {
    const found = await everyRead(
      () =>
        buildWorld({
          tasks: [top(), child('F6', { deadline: PAST }, { files: ['c.ts'], assignee: 'lead-helper' })],
          live: { lead: undefined, 'lead-helper': 'lead', 'human-1': undefined },
          caps: { project: 4, machine: 8 },
        }),
      world => {
        const row = world.store.cards.get('F6') as Task;
        world.store.cards.set('F6', { ...row, assignee: 'human-1' });
      },
      (world, effect) =>
        effect === 'stop' && world.store.cards.get('F6')?.assignee !== 'lead-helper'
          ? 'the helper was stopped after it stopped holding the task'
          : '',
    );
    expect(found).toEqual([]);
  });

  test('T1: a person who takes the task at any read before a start gets no helper', async () => {
    const found = await everyRead(
      () =>
        buildWorld({
          tasks: [top(), child('F2')],
          live: { lead: undefined, 'human-1': undefined },
          caps: { project: 4, machine: 8 },
        }),
      world => {
        const row = world.store.cards.get('F2') as Task;
        world.store.cards.set('F2', { ...row, assignee: 'human-1' });
      },
      (world, effect) =>
        effect === 'start' && world.store.cards.get('F2')?.assignee !== null
          ? 'a helper was launched for a task a person had taken'
          : '',
    );
    expect(found).toEqual([]);
  });

  test('T2: an owner block added at any read before a hand-over is sent stops the send', async () => {
    const found = await everyRead(
      () => buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } }),
      world => {
        const row = world.store.cards.get('F5') as Task;
        world.store.cards.set('F5', { ...row, worldBlocks: OWNER_BLOCK } as never);
      },
      (world, effect) =>
        (effect === 'send' || effect === 'retry') && (world.store.cards.get('F5')?.worldBlocks?.length ?? 0) > 0
          ? 'a hand-over was sent to a blocked task'
          : '',
    );
    expect(found).toEqual([]);
  });

  test('S3: a person who gives the task to the carrier at any read of its release keeps the carrier: it is not stopped', async () => {
    const found = await everyRead(
      () => {
        const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
        world.ledger.set('work-next:F5:1', { ferret: 'h-pre', delivered: 0, fate: 'failed', attempts: 4 });
        return world;
      },
      world => {
        const row = world.store.cards.get('F5') as Task;
        world.store.cards.set('F5', { ...row, assignee: 'h-pre' });
      },
      (world, effect) =>
        effect === 'stop' && world.store.cards.get('F5')?.assignee === 'h-pre'
          ? 'the carrier was stopped after it was given the very task'
          : '',
    );
    expect(found).toEqual([]);
  });

  test('S3b: a task another person gives the carrier while its roles were read is seen: the carrier is not released', async () => {
    const build = (): World => {
      const world = buildWorld({
        tasks: [...unit(), child('F8', {}, { files: ['q.ts'] })],
        live: LIVE,
        caps: { project: 4, machine: 8 },
      });
      world.ledger.set('work-next:F5:1', { ferret: 'h-pre', delivered: 0, fate: 'failed', attempts: 4 });
      return world;
    };
    // a dry run counts the roles reads that come before the release's stop
    const dry = build();
    let reads = 0;
    let before = 0;
    dry.knobs.perturb = name => {
      if (name === 'roles') reads += 1;
      if (name === 'stop') before = reads;
    };
    await ticks(dry, 1);
    expect(callsOf(dry, 'stop').map(call => call.named)).toEqual(['release']);
    const world = build();
    let seen = 0;
    world.knobs.perturb = name => {
      if (name !== 'roles') return;
      seen += 1;
      if (seen !== before) return;
      const row = world.store.cards.get('F8') as Task;
      world.store.cards.set('F8', { ...row, assignee: 'h-pre', work: { ...row.work, stage: 'work' } } as Task);
    };
    await ticks(world, 1);
    expect(world.store.cards.get('F8')?.assignee).toBe('h-pre');
    expect(callsOf(world, 'stop')).toEqual([]);
  });

  test('the lead is not told of a failed make task while dispatch is off: the stop stays open', async () => {
    const failing = child('F9', { kind: 'make', deadline: PAST }, { files: ['g.ts'], assignee: 'lead' });
    const world = buildWorld({ tasks: [top(), failing], live: { lead: undefined }, caps: { project: 4, machine: 8 } });
    world.rounds.add('F9');
    world.knobs.perturb = name => {
      if (name === 'order') world.knobs.on = false;
    };
    await ticks(world, 2, 3);
    expect(callsOf(world, 'tell')).toEqual([]);
    expect(intentOf(world, 'F9')?.outcome).toBeUndefined();
  });
});

describe('r2 GPT 4: the round stop is independent of the helper stop', () => {
  test('a helper stop that throws every time never suppresses the order: the rounds stop, the stop is retried and finally given up', async () => {
    const failing = child('F2', { kind: 'make', deadline: PAST }, { files: ['z.ts'], assignee: 'h-run' });
    const world = buildWorld({
      tasks: [top(), failing],
      live: { lead: undefined, 'h-run': 'lead' },
      caps: { project: 4, machine: 8 },
    });
    world.rounds.add('F2');
    world.knobs.stopThrows = true;
    await ticks(world, 8, 15);
    expect(world.rounds.has('F2')).toBe(false);
    expect(callsOf(world, 'order').length).toBeGreaterThan(0);
    expect(world.live.has('h-run')).toBe(true);
    expect(world.seen.intents.get('work-stop:F2:1')?.outcome).toBe('gave-up');
  });

  test('a helper stop that fails is said out loud: the failure is a warning, never swallowed', async () => {
    const failing = child('F2', { kind: 'make', deadline: PAST }, { files: ['z.ts'], assignee: 'h-run' });
    const world = buildWorld({
      tasks: [top(), failing],
      live: { lead: undefined, 'h-run': 'lead' },
      caps: { project: 4, machine: 8 },
    });
    world.rounds.add('F2');
    world.knobs.stopThrows = true;
    await ticks(world, 1, 3);
    expect(world.warnings.some(line => line.includes('the dispatch step stopFerret of &F2 failed'))).toBe(true);
  });

  test('an order that throws never keeps the helper alive; the order is made on a later tick', async () => {
    const failing = child('F2', { kind: 'make', deadline: PAST }, { files: ['z.ts'], assignee: 'h-run' });
    const world = buildWorld({
      tasks: [top(), failing],
      live: { lead: undefined, 'h-run': 'lead' },
      caps: { project: 4, machine: 8 },
    });
    world.rounds.add('F2');
    world.knobs.takerFails = true;
    await ticks(world, 1, 3);
    expect(world.live.has('h-run')).toBe(false);
    world.knobs.takerFails = false;
    await ticks(world, 3, 15);
    expect(world.rounds.has('F2')).toBe(false);
    expect(intentOf(world, 'F2')?.outcome).toEqual({ kind: 'done' });
  });
});

describe('r2 GPT 5: a lead resume is write-ahead, so a crash after it and a lead that ends again is one resume', () => {
  test('the replay of the tick inside the backoff resumes nothing', async () => {
    const parent = topAtWork();
    const world = buildWorld({
      tasks: [parent, child('F2')],
      live: { 'lead-x': undefined },
      caps: { project: 4, machine: 8 },
    });
    world.live.clear();
    world.ends.set('lead', 'stopped');
    crashOnceAfter(world, 'resume');
    await world.run();
    expect(callsOf(world, 'resume')).toHaveLength(1);
    // the lead ends again, the daemon comes back at once
    world.live.delete('lead');
    world.ends.set('lead', 'stopped');
    world.knobs.fault = () => 'none';
    world.revive();
    advance(world, 10_000);
    await world.run();
    expect(callsOf(world, 'resume')).toHaveLength(1);
    advance(world, 5 * MINUTE);
    await world.run();
    expect(callsOf(world, 'resume')).toHaveLength(2);
  });
});

describe('r2 GPT 3: a launch is durable from the launch, and a helper that claimed its own task is never undone', () => {
  test('a crash between the launch and the commit, a swept reservation and a task that no longer wants it: the helper is still found and stopped', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    world.knobs.fault = name =>
      name === 'write' && (world.store.cards.get('F2')?.work?.helpers?.length ?? 0) > 0 ? 'before' : 'none';
    await world.run();
    const ferret = world.minted.get('work:F2:1') as string;
    expect(world.store.cards.get('F2')?.work?.helpers).toEqual([{ key: 'work:F2:1', ferret }]);
    expect(world.store.cards.get('F2')?.assignee).toBeNull();
    world.knobs.fault = () => 'none';
    world.expired.add('work:F2:1');
    const row = world.store.cards.get('F2') as Task;
    world.store.cards.set('F2', { ...row, work: { ...row.work, stage: 'parked' } } as Task);
    world.revive();
    await ticks(world, 3);
    expect(world.live.has(ferret)).toBe(false);
    expect(callsOf(world, 'stop').map(call => call.ferret)).toEqual([ferret]);
  });

  test('N5: the record of a LIVE helper survives every later sweep', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    await ticks(world, 4);
    const ferret = world.store.cards.get('F2')?.assignee as string;
    expect(world.store.cards.get('F2')?.work?.helpers).toEqual([{ key: 'work:F2:1', ferret }]);
    expect(callsOf(world, 'stop')).toEqual([]);
  });

  test('Q3: a helper that claimed the task before the commit landed is committed even when the config moved', async () => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    crashOnceAfter(world, 'start');
    await world.run();
    const ferret = world.minted.get('work:F2:1') as string;
    const row = world.store.cards.get('F2') as Task;
    world.store.cards.set('F2', { ...row, assignee: ferret });
    world.knobs.fault = () => 'none';
    world.knobs.caps = { project: 3, machine: 8 };
    world.revive();
    await ticks(world, 3);
    expect(callsOf(world, 'stop')).toEqual([]);
    expect(world.store.cards.get('F2')?.assignee).toBe(ferret);
    expect(intentOf(world, 'F2')?.outcome).toEqual({ kind: 'done' });
  });
});

// ── 4059 r1 (GPT): one idle check for a hand-over and a release, a recovered launch, an undo that re-checks, a cap that counts reservations ──────────
describe('4059 r1 GPT 1: a release and a hand-over share ONE observation of the carrier and the task', () => {
  const FAILED = { ferret: 'h-pre', delivered: 0, fate: 'failed', attempts: 4 } as const;
  const released = (): World => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    world.ledger.set('work-next:F5:1', FAILED);
    return world;
  };
  const stopsOf = (world: World) => callsOf(world, 'stop').filter(call => call.ferret === 'h-pre');
  const roleOf = (world: World): void => {
    if (world.roles.length === 0) world.roles.push({ task: 'F1', ferret: 'h-pre', project: PROJECT });
  };
  const atPages = (world: World, act: () => void): void => {
    world.knobs.pageReads = true;
    let done = false;
    world.knobs.perturb = name => {
      if (name !== 'store.ferretPage' || done) return;
      done = true;
      act();
    };
  };

  test('P1: a round role published while the held tasks were read keeps the carrier: a release stops nothing', async () => {
    const world = released();
    atPages(world, () => roleOf(world));
    await world.run();
    expect(world.roles).toHaveLength(1);
    expect(stopsOf(world)).toEqual([]);
  });

  test('P1b: the same role keeps the carrier from a new hand-over', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    atPages(world, () => roleOf(world));
    await world.run();
    expect(world.roles).toHaveLength(1);
    expect(callsOf(world, 'send')).toEqual([]);
  });

  test('P2: a different task assigned to the carrier at ANY read of the observation keeps it, for a release and for a send', async () => {
    const found: string[] = [];
    for (const [what, build, effect] of [
      ['release', released, 'stop'],
      ['send', () => buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } }), 'send'],
    ] as const) {
      for (let nth = 1; nth <= 40; nth += 1) {
        const world = build();
        let seen = 0;
        let judged = false;
        world.knobs.perturb = name => {
          if (['start', 'stop', 'resume', 'order', 'send', 'retry', 'tell', 'focus'].includes(name)) {
            // the first effect of the kind is the one under test
            if (name === effect && !judged && world.store.cards.get('F8')?.assignee === 'h-pre')
              found.push(`${what} at call ${String(nth)}: made for a carrier that holds another step`);
            if (name === effect) judged = true;
            return;
          }
          seen += 1;
          if (seen !== nth) return;
          const row = world.store.cards.get('F8') as Task;
          world.store.cards.set('F8', { ...row, assignee: 'h-pre', work: { ...row.work, stage: 'work' } } as Task);
        };
        world.store.cards.set('F8', child('F8', {}, { files: ['q.ts'] }));
        await ticks(world, 1, 3);
      }
    }
    expect(found).toEqual([]);
  });

  test('N3: an intent that closed at any read of its release has nothing left to release: the carrier is not stopped', async () => {
    const found: string[] = [];
    for (let nth = 1; nth <= 40; nth += 1) {
      const world = released();
      let seen = 0;
      let judged = false;
      world.knobs.perturb = name => {
        if (name === 'stop') {
          if (!judged && intentOf(world, 'F5')?.outcome !== undefined)
            found.push(`at call ${String(nth)}: the carrier was stopped for an intent that had closed`);
          judged = true;
          return;
        }
        if (['start', 'resume', 'order', 'send', 'retry', 'tell', 'focus'].includes(name)) return;
        seen += 1;
        if (seen !== nth) return;
        const row = world.store.cards.get('F5') as Task;
        const held = row.work?.intent;
        if (held !== undefined && held.outcome === undefined)
          world.store.cards.set('F5', {
            ...row,
            work: { ...row.work, intent: { ...held, outcome: { kind: 'cancelled', why: 'a person' } } },
          } as Task);
      };
      await ticks(world, 1, 3);
    }
    expect(found).toEqual([]);
  });

  test('P3: 101 owner-only cards before an assigned F999 hide nothing: the carrier is not released', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    await world.run();
    world.ledger.set('work-next:F5:1', FAILED);
    for (let id = 100; id < 201; id += 1)
      world.store.cards.set(`F${String(id)}`, child(`F${String(id)}`, { stage: 'built' }, { owner: 'h-pre' }));
    world.store.cards.set('F999', child('F999', {}, { files: ['other.ts'], assignee: 'h-pre' }));
    await ticks(world, 1);
    expect(stopsOf(world)).toEqual([]);
  });

  test('P3b: 101 owner-only cards before an assigned F999 hide nothing from a hand-over either', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    for (let id = 100; id < 201; id += 1)
      world.store.cards.set(`F${String(id)}`, child(`F${String(id)}`, { stage: 'built' }, { owner: 'h-pre' }));
    world.store.cards.set('F999', child('F999', {}, { files: ['other.ts'], assignee: 'h-pre' }));
    await ticks(world, 1);
    expect(callsOf(world, 'send')).toEqual([]);
  });

  test('a carrier that holds only finished steps across many pages IS released', async () => {
    const world = released();
    for (let id = 100; id < 201; id += 1)
      world.store.cards.set(`F${String(id)}`, child(`F${String(id)}`, { stage: 'built' }, { assignee: 'h-pre' }));
    await ticks(world, 1);
    expect(stopsOf(world).map(call => call.named)).toEqual(['release']);
  });

  test('a carrier that holds more than the pages the check reads cannot be shown idle: it is not released', async () => {
    const world = released();
    for (let id = 100; id < 1200; id += 1)
      world.store.cards.set(`F${String(id)}`, child(`F${String(id)}`, { stage: 'built' }, { assignee: 'h-pre' }));
    await ticks(world, 1);
    expect(stopsOf(world)).toEqual([]);
  });

  test('a board that keeps changing while the carrier is read is no answer: nothing is stopped, the intent stays open, and the release is made once it settles', async () => {
    const world = released();
    world.knobs.pageReads = true;
    let churn = true;
    world.knobs.perturb = name => {
      if (name === 'store.ferretPage' && churn) world.store.feed.push({ id: 'F1', tombstone: false });
    };
    await ticks(world, 1);
    expect(stopsOf(world)).toEqual([]);
    expect(intentOf(world, 'F5')?.outcome).toBeUndefined();
    churn = false;
    await ticks(world, 1);
    expect(stopsOf(world).map(call => call.named)).toEqual(['release']);
    expect(world.seen.intents.get('work-next:F5:1')?.outcome).toBe('gave-up');
  });

  test('a board that keeps changing sends nothing; one change then quiet still sends', async () => {
    const world = buildWorld({ tasks: unit(), live: LIVE, caps: { project: 4, machine: 8 } });
    world.knobs.pageReads = true;
    let churn = 3;
    world.knobs.perturb = name => {
      if (name === 'store.ferretPage' && churn > 0) {
        churn -= 1;
        world.store.feed.push({ id: 'F1', tombstone: false });
      }
    };
    await ticks(world, 1);
    expect(callsOf(world, 'send')).toEqual([]);
    churn = 1;
    await ticks(world, 1);
    expect(callsOf(world, 'send')).toHaveLength(1);
  });
});

describe('4059 r1 GPT 2: a replayed start whose reservation Ferrets swept recovers the launch it recorded', () => {
  const crashedAfterRecord = async (): Promise<{ world: World; original: string }> => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    world.knobs.fault = name =>
      name === 'write' && (world.store.cards.get('F2')?.work?.helpers?.length ?? 0) > 0 ? 'before' : 'none';
    await world.run();
    const original = world.minted.get('work:F2:1') as string;
    expect(world.store.cards.get('F2')?.work?.helpers).toEqual([{ key: 'work:F2:1', ferret: original }]);
    expect(world.live.has(original)).toBe(true);
    world.knobs.fault = () => 'none';
    // Ferrets' sweep removed the reservation by age, and a start under the key would reserve a NEW id and launch a NEW ferret
    world.expired.add('work:F2:1');
    world.revive();
    return { world, original };
  };

  test('TTL: the replay assigns the FIRST launch, starts nothing, and the helper is never orphaned', async () => {
    const { world, original } = await crashedAfterRecord();
    await ticks(world, 3);
    expect(callsOf(world, 'start')).toHaveLength(1);
    expect(world.store.cards.get('F2')?.assignee).toBe(original);
    expect(world.live.has(original)).toBe(true);
    expect(callsOf(world, 'stop')).toEqual([]);
    expect(world.store.cards.get('F2')?.work?.helpers).toEqual([{ key: 'work:F2:1', ferret: original }]);
  });

  test('a recorded launch that has ended is replaced by a new one, and the ended one is forgotten', async () => {
    const { world, original } = await crashedAfterRecord();
    world.live.delete(original);
    world.ends.set(original, 'stopped');
    await ticks(world, 3);
    const replacement = world.store.cards.get('F2')?.assignee as string;
    expect(replacement).not.toBe(original);
    expect(world.live.has(replacement)).toBe(true);
    expect(world.store.cards.get('F2')?.work?.helpers).toEqual([{ key: 'work:F2:1', ferret: replacement }]);
  });

  test('a launch replayed under a swept key never drops the record of a first launch that still lives', async () => {
    const { world, original } = await crashedAfterRecord();
    // the recovery does not see it (the roster read said it was not live), so the replay launches a second ferret; the first is still running
    world.live.delete(original);
    world.knobs.perturb = name => {
      if (name === 'start') world.live.add(original);
    };
    await ticks(world, 3);
    const replacement = world.store.cards.get('F2')?.assignee as string;
    expect(replacement).not.toBe(original);
    // the first launch is still tracked, so it is found as an orphan and stopped: it is never left running with nothing that names it
    expect(callsOf(world, 'stop').map(call => call.ferret)).toEqual([original]);
    expect(world.live.has(original)).toBe(false);
    expect(world.live.has(replacement)).toBe(true);
  });
});

describe('4059 r1 GPT 3: an undo that was due is vetoed by a claim that is current when it is made', () => {
  const undoable = async (): Promise<{ world: World; ferret: string }> => {
    const world = buildWorld({
      tasks: [top(), child('F2')],
      live: { lead: undefined },
      caps: { project: 4, machine: 8 },
    });
    world.knobs.fault = name =>
      name === 'write' && (world.store.cards.get('F2')?.work?.helpers?.length ?? 0) > 0 ? 'before' : 'none';
    await world.run();
    const ferret = world.minted.get('work:F2:1') as string;
    world.knobs.fault = () => 'none';
    world.knobs.caps = { project: 5, machine: 8 };
    world.revive();
    return { world, ferret };
  };

  test('the helper takes its own task at the undo’s reservation read: it is not stopped, and the claim is committed', async () => {
    const { world, ferret } = await undoable();
    let reads = 0;
    world.knobs.perturb = name => {
      if (name !== 'reservationOf' || ++reads !== 2) return;
      const row = world.store.cards.get('F2') as Task;
      world.store.cards.set('F2', { ...row, assignee: ferret });
    };
    await ticks(world, 2);
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(callsOf(world, 'stop')).toEqual([]);
    expect(world.live.has(ferret)).toBe(true);
    expect(world.store.cards.get('F2')?.assignee).toBe(ferret);
  });

  test('a claim by the helper of a task that no longer wants it closes the intent without stopping anything', async () => {
    const { world, ferret } = await undoable();
    let reads = 0;
    world.knobs.perturb = name => {
      if (name !== 'reservationOf' || ++reads !== 2) return;
      const row = world.store.cards.get('F2') as Task;
      world.store.cards.set('F2', { ...row, assignee: ferret, work: { ...row.work, stage: 'parked' } } as Task);
    };
    await ticks(world, 2);
    expect(callsOf(world, 'stop')).toEqual([]);
    expect(intentOf(world, 'F2')?.outcome).toMatchObject({ kind: 'cancelled' });
  });

  test('an intent closed meanwhile owes no undo', async () => {
    const { world } = await undoable();
    let reads = 0;
    world.knobs.perturb = name => {
      if (name !== 'reservationOf' || ++reads !== 2) return;
      const row = world.store.cards.get('F2') as Task;
      const held = row.work?.intent;
      if (held === undefined) throw new Error('expected an intent');
      world.store.cards.set('F2', {
        ...row,
        work: { ...row.work, intent: { ...held, outcome: { kind: 'cancelled', why: 'a person' } } },
      } as Task);
    };
    await ticks(world, 1);
    expect(callsOf(world, 'stop')).toEqual([]);
  });

  test('without a claim the undo is still made', async () => {
    const { world, ferret } = await undoable();
    await ticks(world, 2);
    expect(callsOf(world, 'stop').map(call => [call.ferret, call.named])).toEqual([[ferret, 'undo']]);
  });
});
