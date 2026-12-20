/**
 * The per-path probes of the E6h reviews (r1 and r2, GPT and Opus), each as a DIRECTED scenario of the intent reconciler on the fault-injection world
 * (`support/intent-world.ts`). The model test proves the invariant over random runs; these name the paths the reviewers found, one by one.
 */
import { describe, expect, test } from 'bun:test';
import type { Task } from '../../../contract/index.ts';
import { dispatchLine } from '../../../daemon/lib/work/reconciler.ts';
import { advance, buildWorld, child, named, top, type World } from '../../support/intent-world.ts';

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
    const parent = { ...top(), work: { ...(top().work as object), stage: 'work' } } as Task;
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
    world.knobs.fault = name => (name === 'openIntents' ? 'throw' : 'none');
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
