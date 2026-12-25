import { expect, test } from 'bun:test';
import { DEFAULT_WARDEN_CONFIG } from '../../contract/wire.ts';
import { MACHINE_HELD } from '../../daemon/lib/fix-ladder.ts';
import { WardenStuckLadder, type StuckLadderPorts } from '../../daemon/lib/stuck-ladder.ts';
import { parseWardenRuntimeState, type WardenRuntimeState } from '../../daemon/lib/state.ts';

/**
 * The machine holds the ladder's interrupt, stop or restart (the gate says so): nothing is sent or stopped, no try is counted and
 * no delay is spent, the hold is said once (a journal line and one `held` act), not again within five minutes, and once more when
 * the five minutes are past. Made-up ferret and times.
 */
const NOW = Date.parse('2026-12-25T10:00:00Z');
const FIVE_MINUTES = 5 * 60_000;
const AT = (agoMs: number): string => new Date(NOW - agoMs).toISOString();

type Held = 'interrupt' | 'stop' | 'restart';

function world(held: Held) {
  const w = {
    now: NOW,
    keys: 0,
    stops: 0,
    starts: 0,
    journal: [] as { type: string; data: unknown }[],
    state: {} as WardenRuntimeState,
  };
  const ports = {
    stopBaseline: async () => ({ count: 0, last: 'null' }),
    monotonicMs: () => w.now,
    remedies: {
      interrupt: async () => {
        w.keys += 1;
        return { pressed: true };
      },
      nudgeReceipt: async () => ({ delivered: true }),
      stop: async () => {
        throw Error('bare stop');
      },
    },
    // The machine holds exactly the act under test; every other act of the ladder goes through.
    gate: async (_id: string, act: string) => (act === held ? MACHINE_HELD.overloaded : undefined),
    launch: async () => 'L1',
    present: async () => true,
    stop: async () => {
      w.stops += 1;
      return true;
    },
    startCheck: async () => undefined,
    stopped: async () => ({ state: 'live' }),
    start: async () => {
      w.starts += 1;
      return { kind: 'started' };
    },
    lead: async () => 'pending',
    journal: { record: (type: string, data: unknown) => void w.journal.push({ type, data }) },
    nowMs: () => w.now,
  } as unknown as StuckLadderPorts;
  // An interrupt is due on a silent ferret; a stop and a restart follow a pressed Escape that nobody answered.
  const pressed = (agoMs: number): WardenRuntimeState =>
    ({
      recoveryEpisodes: {
        s1: {
          at: AT(agoMs),
          episode: AT(agoMs),
          launch: 'L1',
          phase: 'pressed',
          pressedAt: AT(agoMs),
          messaged: 'delivered',
        },
      },
    }) as never;
  const start: WardenRuntimeState = held === 'interrupt' ? {} : pressed(held === 'stop' ? 15 * 60_000 : FIVE_MINUTES);
  w.state = parseWardenRuntimeState(JSON.parse(JSON.stringify(start)));
  const config = {
    ...DEFAULT_WARDEN_CONFIG,
    enabled: true,
    mayActAlone: {
      ...DEFAULT_WARDEN_CONFIG.mayActAlone,
      nudge: true,
      restart: held === 'restart',
      kill: held === 'stop',
    },
  };
  const events = [{ sessionId: 's1', kind: held === 'interrupt' ? 'interrupt' : 'unanswered', launch: 'L1' }] as never;
  // ONE ladder for the whole test, as the daemon has: what it said of a hold is remembered between looks.
  const ladder = new WardenStuckLadder(ports);
  const run = async () => {
    const pass = await ladder.run(events, config, w.state, async next => {
      w.state = next;
    });
    w.state = pass.state;
    return pass;
  };
  const saidHeld = () => w.journal.filter(line => line.type === 'fleet.warden_ladder_held');
  return { w, run, saidHeld };
}

test.each(['interrupt', 'stop', 'restart'] as const)(
  'a machine hold on the %s sends nothing, counts no try, is said once, not within five minutes, and once more after them',
  async held => {
    // Arrange
    const t = world(held);

    // Act: the first look the act is due, a minute later, then past the five minutes of the first say
    const first = await t.run();
    t.w.now += 60_000;
    const soon = await t.run();
    t.w.now += FIVE_MINUTES;
    const later = await t.run();

    // Assert: nothing was pressed, stopped or started, and no delay was spent on it
    expect({ keys: t.w.keys, stops: t.w.stops, starts: t.w.starts }).toEqual({ keys: 0, stops: 0, starts: 0 });
    expect(t.w.state.recoveryDelays?.s1).toBeUndefined();
    // said once at the first look (one held act, one journal line), nothing at the second, once more at the third
    const heldActs = (pass: { acts: readonly { action: string; outcome: string }[] }) =>
      pass.acts.filter(act => act.action === held && act.outcome === 'held').length;
    expect([heldActs(first), heldActs(soon), heldActs(later)]).toEqual([1, 0, 1]);
    expect(t.saidHeld()).toHaveLength(2);
    expect(t.saidHeld()[0]?.data).toMatchObject({ sessionId: 's1', action: held });
  },
);
