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
}

/** Look once a minute for `minutes` minutes, as the sweep does, carrying the state over. */
async function look(
  world: World,
  options: {
    from: number;
    minutes: number;
    orderAt: (id: string) => number;
    errored?: ReadonlySet<string>;
    answersDone?: boolean;
    heldForHour?: { value: boolean };
  },
): Promise<void> {
  for (let minute = 0; minute < options.minutes; minute += 1) {
    const nowMs = options.from + minute * MINUTE;
    const done = await runIdleAlone({
      idleAlone: {
        queued: async () => 0,
        openItems: async () => 0,
        endedInError: async id => options.errored?.has(id) === true,
      },
      sends: async id => (id === 'lead' ? [] : [send('lead', options.orderAt(id))]),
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
      ? {}
      : {
          revive: {
            sessions: Object.fromEntries(ferrets.map(f => [f.id, { revivedAt: iso(revivedAtMs) }])),
          },
        },
  pushes: new Map(),
  journal: [],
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
