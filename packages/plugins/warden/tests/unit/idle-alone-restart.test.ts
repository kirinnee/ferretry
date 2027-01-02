import { describe, expect, it } from 'bun:test';
import type { FerretSummary } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { wardenFleetSession } from '../../daemon/fleet.ts';
import {
  IDLE_ALONE_PER_HOUR,
  type ExchangeSend,
  type IdleAloneState,
  type WardenSessionView,
  runIdleAlone,
} from '../../daemon/lib/index.ts';

/**
 * MONEY (brent, 25 Dec 4:12 AM; yulianna's two MUSTs): after a computer restart idle-alone must not push the ferrets that rested
 * unreported before the Warden brought them back (the Warden's own revive memory says when), and in all it pushes at most
 * IDLE_ALONE_PER_HOUR an hour even when every push is answered with "done". The fleet is read through the REAL wardenFleetSession.
 */

const MINUTE = 60_000;
const T0 = Date.parse('2026-12-25T12:00:00.000Z');
const at = (ms: number) => instantFromEpochMs(ms);
const iso = (ms: number): string => new Date(ms).toISOString();

const summary = (id: string, over: Partial<FerretSummary> = {}): FerretSummary => ({
  id: ferretId(id),
  name: id,
  role: 'helper',
  harness: 'claude-code',
  runner: 'tmux',
  folder: '/w',
  state: 'idle',
  mode: 'auto',
  createdAt: at(T0 - 600 * MINUTE),
  stateAt: at(T0 + 2 * MINUTE),
  parent: ferretId('lead'),
  ...over,
});

const real = (ferret: FerretSummary): WardenSessionView => wardenFleetSession(ferret, 1, undefined, 'd');
const lead = real(summary('lead', { state: 'working', parent: undefined }));
const send = (from: string, atMs: number): ExchangeSend => ({ from, acceptedAt: iso(atMs), fate: 'delivered' });

interface World {
  /** The ferrets still there (one that answered "done" leaves). */
  fleet: WardenSessionView[];
  state: IdleAloneState;
  readonly pushes: Map<string, number>;
  readonly journal: string[];
  /** What the sweep keeps between looks of one daemon start: whether it came after a computer restart (decided at the first look). */
  latch: { decided: boolean; atMs?: number | undefined };
}

/** Look once a minute for `minutes` minutes, as the sweep does, carrying the state over. */
async function look(
  world: World,
  options: {
    from: number;
    minutes: number;
    orderAt: (id: string) => number | undefined;
    errored?: ReadonlySet<string>;
    answersDone?: boolean;
    heldForHour?: { value: boolean };
    /** What the daemon says of its boot and of the ferrets the core was handed; absent = the port has no such read. */
    restart?: () => Promise<{ bootId: string | undefined; broughtBack: ReadonlySet<string> }>;
  },
): Promise<void> {
  for (let minute = 0; minute < options.minutes; minute += 1) {
    const nowMs = options.from + minute * MINUTE;
    const done = await runIdleAlone({
      idleAlone: {
        queued: async () => 0,
        openItems: async () => 0,
        endedInError: async id => options.errored?.has(id) === true,
        // The real port always answers; the ordinary world is one whose boot id is the one the Warden saw last.
        restart: options.restart ?? (async () => ({ bootId: 'boot-now', broughtBack: new Set<string>() })),
      },
      restartLatch: world.latch,
      sends: async id => {
        const at = id === 'lead' ? undefined : options.orderAt(id);
        return at === undefined ? [] : [send('lead', at)];
      },
      nudge: async (id, message) => {
        if (id === 'lead') return;
        world.pushes.set(id, (world.pushes.get(id) ?? 0) + 1);
        if (options.answersDone === true && message.length > 0)
          world.fleet = world.fleet.filter(view => view.config.id !== id);
      },
      journal: type => world.journal.push(type),
      fleet: world.fleet,
      state: world.state,
      enabled: true,
      mayNudge: true,
      overdue: new Set(),
      watchSinceMs: T0,
      cli: 'fy',
      at: iso(nowMs),
      down: async () => false,
      stretch: 1,
      ...(options.heldForHour === undefined ? {} : { heldForHour: options.heldForHour.value }),
    });
    world.state = done.state;
    if (options.heldForHour !== undefined) options.heldForHour.value = done.heldForHour;
  }
}

const worldOf = (ferrets: readonly FerretSummary[], revivedAtMs?: number): World => ({
  fleet: [lead, ...ferrets.map(real)],
  state:
    revivedAtMs === undefined
      ? { bootSeen: 'boot-now' }
      : {
          bootSeen: 'boot-now',
          revive: {
            sessions: Object.fromEntries(ferrets.map(f => [f.id, { revivedAt: iso(revivedAtMs) }])),
          },
        },
  pushes: new Map(),
  journal: [],
  latch: { decided: false },
});

describe('after a computer restart nothing that rested unreported before the revive is pushed', () => {
  // 40 old ferrets the Warden brought back at T0+1 minute; their "started again" turn ended at T0+2; their last order was 3 hours earlier.
  const forty = Array.from({ length: 40 }, (_, index) => summary(`b${String(index)}`));
  const old = () => T0 - 180 * MINUTE;

  it('40 ferrets brought back that rested unreported: 0 pushes in 60 minutes', async () => {
    const world = worldOf(forty, T0 + MINUTE);
    await look(world, { from: T0 + 3 * MINUTE, minutes: 60, orderAt: old });
    expect([...world.pushes]).toEqual([]);
  });

  it('one of them with a NEW order after the revive that went silent: pushed once', async () => {
    const world = worldOf(forty, T0 + MINUTE);
    await look(world, { from: T0 + 3 * MINUTE, minutes: 60, orderAt: id => (id === 'b9' ? T0 + 90_000 : old()) });
    expect([...world.pushes]).toEqual([['b9', 1]]);
  });

  it('one of them whose last turn ended in an error: pushed once', async () => {
    const world = worldOf(forty, T0 + MINUTE);
    await look(world, { from: T0 + 3 * MINUTE, minutes: 60, orderAt: old, errored: new Set(['b7']) });
    expect([...world.pushes]).toEqual([['b7', 1]]);
  });

  it('an update in place (nothing was revived) with a turn cut after it: pushed once, as today', async () => {
    const world = worldOf([summary('s1')]);
    await look(world, { from: T0 + 3 * MINUTE, minutes: 30, orderAt: old });
    expect([...world.pushes]).toEqual([['s1', 1]]);
  });
});

describe('at most twenty pushes an hour, in all, even when every push is answered "done"', () => {
  const forty = Array.from({ length: 40 }, (_, index) => summary(`m${String(index)}`));
  const order = () => T0 - 180 * MINUTE;

  it('40 ferrets that each answer "done": 20 pushes in the hour, the 21st waits and says so once', async () => {
    const world = worldOf(forty);
    const held = { value: false };
    await look(world, { from: T0 + 5 * MINUTE, minutes: 55, orderAt: order, answersDone: true, heldForHour: held });
    const total = [...world.pushes.values()].reduce((sum, count) => sum + count, 0);
    expect(total).toBe(IDLE_ALONE_PER_HOUR);
    expect(held.value).toBe(true);
    expect(world.journal.filter(type => type === 'fleet.warden_idle_alone_held')).toHaveLength(1);
    expect(world.state.idleAlonePushes).toHaveLength(IDLE_ALONE_PER_HOUR);
  });

  it('after the hour the ones that waited are pushed', async () => {
    const world = worldOf(forty);
    const held = { value: false };
    await look(world, { from: T0 + 5 * MINUTE, minutes: 55, orderAt: order, answersDone: true, heldForHour: held });
    await look(world, { from: T0 + 66 * MINUTE, minutes: 15, orderAt: order, answersDone: true, heldForHour: held });
    const total = [...world.pushes.values()].reduce((sum, count) => sum + count, 0);
    expect(total).toBe(2 * IDLE_ALONE_PER_HOUR);
    expect(world.journal).toContain('fleet.warden_idle_alone_resumed');
  });
});

describe('every road that starts a ferret again after a restart is read as brought back', () => {
  const ten = Array.from({ length: 10 }, (_, index) => summary(`r${String(index)}`));
  const old = () => T0 - 180 * MINUTE;
  const boot =
    (bootId: string | undefined, broughtBack: readonly string[] = []) =>
    async () => ({
      bootId,
      broughtBack: new Set(broughtBack),
    });
  const total = (world: World): number => [...world.pushes.values()].reduce((sum, count) => sum + count, 0);
  const afterRestart = (): World => {
    const world = worldOf(ten);
    world.state = { bootSeen: 'boot-before' };
    return world;
  };

  it('the core brings ten back after a computer restart (Warden "resume alone" off, no revive memory): 0 pushes in 60 minutes', async () => {
    const world = afterRestart();
    await look(world, { from: T0 + 3 * MINUTE, minutes: 60, orderAt: old, restart: boot('boot-now') });
    expect(total(world)).toBe(0);
    expect(world.state.bootSeen).toBe('boot-now');
  });

  it('the Warden revives ten (its memory): 0; five revived and five by the core: 0', async () => {
    const mixed = afterRestart();
    mixed.state = {
      bootSeen: 'boot-before',
      revive: { sessions: Object.fromEntries(ten.slice(0, 5).map(f => [f.id, { revivedAt: iso(T0 + MINUTE) }])) },
    };
    await look(mixed, { from: T0 + 3 * MINUTE, minutes: 60, orderAt: old, restart: boot('boot-now') });
    expect(total(mixed)).toBe(0);
  });

  it('one of them with a NEW order after the restart: pushed once; one whose turn ended in an error: pushed once', async () => {
    const world = afterRestart();
    await look(world, {
      from: T0 + 3 * MINUTE,
      minutes: 60,
      orderAt: id => (id === 'r3' ? T0 + 90_000 : old()),
      errored: new Set(['r5']),
      restart: boot('boot-now'),
    });
    expect([...world.pushes].sort()).toEqual([
      ['r3', 1],
      ['r5', 1],
    ]);
  });

  it('a boot id that cannot be told, or a read that throws, is read as a restart: 0', async () => {
    const unknown = worldOf(ten);
    await look(unknown, { from: T0 + 3 * MINUTE, minutes: 30, orderAt: old, restart: boot('unknown') });
    expect(total(unknown)).toBe(0);
    const failing = worldOf(ten);
    failing.state = { bootSeen: 'boot-now' };
    await look(failing, {
      from: T0 + 3 * MINUTE,
      minutes: 30,
      orderAt: old,
      restart: async () => {
        throw new Error('no boot');
      },
    });
    expect(total(failing)).toBe(0);
  });

  it('the core was handed the ferrets (take() missed its two seconds, same boot): 0; one with a new order: 1', async () => {
    const forty = Array.from({ length: 40 }, (_, index) => summary(`h${String(index)}`));
    const world = worldOf(forty);
    world.state = { bootSeen: 'boot-now' };
    const ids = forty.map(f => f.id as string);
    await look(world, {
      from: T0 + 3 * MINUTE,
      minutes: 60,
      orderAt: id => (id === 'h9' ? T0 + 90_000 : old()),
      restart: boot('boot-now', ids),
    });
    expect([...world.pushes]).toEqual([['h9', 1]]);
  });

  it('same boot, 40 handed to the core, each with a revive record from yesterday and an order from three hours ago: 0 (the later instant counts)', async () => {
    const forty = Array.from({ length: 40 }, (_, index) => summary(`y${String(index)}`));
    const world = worldOf(forty, T0 - 24 * 60 * MINUTE);
    await look(world, {
      from: T0 + 3 * MINUTE,
      minutes: 60,
      orderAt: old,
      restart: boot(
        'boot-now',
        forty.map(f => f.id as string),
      ),
    });
    expect(total(world)).toBe(0);
  });

  it('a revive record from AFTER this daemon start stays as it is (the later one)', async () => {
    const world = worldOf([summary('z1')], T0 + 30 * MINUTE);
    await look(world, {
      from: T0 + 40 * MINUTE,
      minutes: 5,
      orderAt: () => T0 + 10 * MINUTE,
      restart: boot('boot-now', ['z1']),
    });
    expect(total(world)).toBe(0);
  });

  it('the daemon alone restarted (same boot id) and nobody was handed over: a cut turn is pushed once, as today', async () => {
    const world = worldOf([summary('s1')]);
    world.state = { bootSeen: 'boot-now' };
    await look(world, { from: T0 + 3 * MINUTE, minutes: 30, orderAt: old, restart: boot('boot-now') });
    expect([...world.pushes]).toEqual([['s1', 1]]);
  });
});

describe('the rows kept while held back name only ferrets that still live', () => {
  it('held for load: the row of a ferret that stands there stays, the row of one that is gone does not', async () => {
    const live = real(summary('alive'));
    const rows = [
      { key: 'idle:alive', title: 'a', name: 'a', line: 'a', since: iso(T0), ferret: 'alive' },
      { key: 'idle:gone', title: 'b', name: 'b', line: 'b', since: iso(T0), ferret: 'gone' },
    ];
    const done = await runIdleAlone({
      idleAlone: { queued: async () => 0, openItems: async () => 0, endedInError: async () => false },
      sends: async () => [],
      nudge: async () => undefined,
      journal: () => undefined,
      fleet: [lead, live],
      state: {},
      enabled: true,
      mayNudge: true,
      overdue: new Set(),
      watchSinceMs: T0,
      cli: 'fy',
      at: iso(T0 + 20 * MINUTE),
      down: async () => false,
      stretch: 3,
      lastRows: rows,
    });
    expect(done.rows.map(row => row.key)).toEqual(['idle:alive']);
  });
});

describe('a ferret started AFTER the restart, and the five minutes after the last order', () => {
  const afterRestart = (): {
    world: World;
    restart: () => Promise<{ bootId: string; broughtBack: ReadonlySet<string> }>;
  } => {
    const world = worldOf([]);
    world.state = { bootSeen: 'boot-before' };
    return { world, restart: async () => ({ bootId: 'boot-now', broughtBack: new Set<string>() }) };
  };
  const total = (world: World): number => [...world.pushes.values()].reduce((sum, count) => sum + count, 0);

  it('started 11 minutes after the daemon, a brief only (no send), rests unreported: pushed once, after five minutes', async () => {
    const { world, restart } = afterRestart();
    world.fleet = [lead, real(summary('fresh', { createdAt: at(T0 + 11 * MINUTE), stateAt: at(T0 + 12 * MINUTE) }))];
    await look(world, { from: T0 + 13 * MINUTE, minutes: 3, orderAt: () => undefined, restart });
    expect(total(world)).toBe(0);
    await look(world, { from: T0 + 16 * MINUTE, minutes: 30, orderAt: () => undefined, restart });
    expect([...world.pushes]).toEqual([['fresh', 1]]);
  });

  it('ten created before the restart, brought back, no order at all: 0 in 60 minutes', async () => {
    const world = worldOf(Array.from({ length: 10 }, (_, index) => summary(`c${String(index)}`)));
    world.state = { bootSeen: 'boot-before' };
    await look(world, {
      from: T0 + 3 * MINUTE,
      minutes: 60,
      orderAt: () => undefined,
      restart: async () => ({ bootId: 'boot-now', broughtBack: new Set<string>() }),
    });
    expect(total(world)).toBe(0);
  });

  it('an order at minute 30 with the turn time still old: no push before minute 35, then one', async () => {
    const world = worldOf([summary('late')]);
    const order = () => T0 + 30 * MINUTE;
    await look(world, { from: T0 + 31 * MINUTE, minutes: 4, orderAt: order });
    expect(total(world)).toBe(0);
    await look(world, { from: T0 + 35 * MINUTE, minutes: 3, orderAt: order });
    expect([...world.pushes]).toEqual([['late', 1]]);
  });

  it('no creation time at all (after the restart): silent, as before', async () => {
    const { world, restart } = afterRestart();
    const bare = real(summary('bare', { stateAt: at(T0 + 12 * MINUTE) }));
    world.fleet = [lead, { ...bare, config: { ...bare.config, createdAt: undefined } } as WardenSessionView];
    await look(world, { from: T0 + 13 * MINUTE, minutes: 30, orderAt: () => undefined, restart });
    expect(total(world)).toBe(0);
  });
});
