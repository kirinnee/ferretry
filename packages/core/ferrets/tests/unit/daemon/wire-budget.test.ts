import { describe, expect, test } from 'bun:test';
import type { SocketDownstream } from '@ferretry/kernel/contract';
import { ferretSummary } from '../../../contract/testing/index.ts';
import { ConditionalFleetList } from '../../../daemon/lib/fleet-list/conditional.ts';
import {
  CATCHUP_MAX_BYTES,
  CATCHUP_MAX_EVENTS,
  type EventStreamScheduler,
  type FleetEventBacklog,
  type FleetEventSource,
  type FleetEventStreamScope,
  FleetEventStreamService,
} from '../../../daemon/lib/session/events/service.ts';
import type { StoredSessionEvent } from '../../../daemon/lib/session/peers/reads.ts';

/**
 * THE WIRE-BUDGET COUNTER for what a ferret's event streams and the ferret list put on the wire (run by
 * `scripts/ci/counter-gates.sh`).
 *
 * A bound that nothing measures drifts: a later change can grow an answer past it and every ordinary test still
 * passes. So each budgeted answer is driven from a fixture far bigger than its budget through the real code, and the
 * test counts the BYTES that left the socket. It reads no clock: a byte count does not move with the runner's load.
 *
 * What a fixture cannot honestly bound is named in {@link KNOWN_UNBOUNDED}, with the size measured, so it stays visible
 * (and cannot quietly get worse) until a change bounds it and removes the entry.
 */

/** Bytes of `text` as they leave the socket. */
const bytesOf = (text: string): number => Buffer.byteLength(text);

/** An event of the kind a busy session writes: a few KiB of payload, sequence `n`, one second apart. */
const eventOf = (sessionId: string, sequence: number, blob = 2_048): StoredSessionEvent => ({
  sessionId,
  sequence,
  time: new Date(Date.UTC(2026, 7, 1) + sequence * 1_000).toISOString(),
  type: 'session.turn',
  data: { sequence, blob: 'x'.repeat(blob) },
});

/** A journal that honours the bounds it is asked for, as storage does: it never hands back more than `limit`. */
class Journal implements FleetEventSource {
  /** Every event the journal answered, so the test can tell how much work a bound saved. */
  served = 0;

  constructor(private readonly events: readonly StoredSessionEvent[]) {}

  async replay(sessionId: string, afterSequence: number, limit: number): Promise<readonly StoredSessionEvent[]> {
    const page = this.events
      .filter(event => event.sessionId === sessionId && event.sequence > afterSequence)
      .slice(0, limit);
    this.served += page.length;
    return page;
  }

  async fleetBacklog(limit: number): Promise<FleetEventBacklog> {
    const newest = limit === 0 ? [] : this.events.slice(-limit);
    this.served += newest.length;
    return { sessionIds: [...new Set(this.events.map(event => event.sessionId))], events: newest };
  }

  async lastSequence(sessionId: string): Promise<number> {
    return Math.max(0, ...this.events.filter(event => event.sessionId === sessionId).map(event => event.sequence));
  }

  subscribe(): () => void {
    return () => {};
  }
}

/** Every frame the socket was handed, as text, in order. */
class CountingSocket implements SocketDownstream {
  readonly sent: string[] = [];

  send(frame: string | Uint8Array): number {
    this.sent.push(typeof frame === 'string' ? frame : new TextDecoder().decode(frame));
    return 1;
  }

  close(): void {}

  bufferedBytes(): number {
    return 0;
  }

  /** The frames' kinds, in order. */
  kinds(): readonly string[] {
    return this.sent.map(text => (JSON.parse(text) as { kind: string }).kind);
  }

  /** Bytes sent before the opening idle frame: what a reader is handed to catch up. */
  bytesBeforeIdle(): number {
    const idle = this.kinds().indexOf('idle');
    expect(idle).toBeGreaterThanOrEqual(0);
    return this.sent.slice(0, idle).reduce((total, text) => total + bytesOf(text), 0);
  }
}

/** A scheduler nothing fires: the idle proof is armed and never runs, so the count is the opening only. */
const quiet: EventStreamScheduler = { after: () => ({ cancel: () => {} }) };

const open = async (scope: FleetEventStreamScope, journal: Journal): Promise<CountingSocket> => {
  const socket = new CountingSocket();
  await new FleetEventStreamService(journal, quiet).handler(scope, socket).open();
  return socket;
};

/** The fleet the list fixture holds: far more ferrets than a person runs, so the size measured is the list's own. */
const FLEET_OF = 10_000;

/**
 * Answers that have NO byte bound today, each measured on its fixture below. An entry stays only while its answer is
 * over {@link ANSWER_BUDGET_BYTES} on that fixture (a bound that lands makes the test ask for the entry to go), and
 * `ceiling` is the size measured when it was written: the answer may not grow past it unnoticed.
 */
const KNOWN_UNBOUNDED = [
  {
    answer: 'GET /v1/ferrets (the ferret list)',
    why: 'one row per live ferret with no page or cap: its size is the fleet, not a budget',
    fixture: `${String(FLEET_OF)} live ferrets`,
    ceiling: 2_238_891,
  },
] as const;

/**
 * The MiB every wire budget of the daemon states (`CATCHUP_MAX_BYTES`, `LOG_PAGE_MAX_BYTES`), written out here on purpose:
 * a counter that compared an answer with the very constant a change had just raised would pass.
 */
const ANSWER_BUDGET_BYTES = 1_048_576;

describe('the per-session event stream, far behind', () => {
  test('the catch-up byte bound is still within the budget', () => {
    expect(CATCHUP_MAX_BYTES).toBeLessThanOrEqual(ANSWER_BUDGET_BYTES);
  });

  const session = Array.from({ length: 5_000 }, (_, index) => eventOf('s1', index + 1));

  test('a reader thousands of events behind is sent one reset and no replay, well under the byte budget', async () => {
    // Arrange — 5,000 events of ~2 KiB: about 10 MiB of journal the reader would otherwise be handed.
    const journal = new Journal(session);

    // Act
    const socket = await open({ kind: 'session', sessionId: 's1', after: 10 }, journal);

    // Assert
    expect(socket.kinds()).toEqual(['reset', 'idle']);
    expect(socket.bytesBeforeIdle()).toBeLessThanOrEqual(ANSWER_BUDGET_BYTES);
    // The bound also kept the work small: storage was asked for one event more than the bound, never the gap.
    expect(journal.served).toBeLessThanOrEqual(CATCHUP_MAX_EVENTS + 1);
  });

  test('a gap of few but huge events is one reset too: the byte bound holds where the count bound does not', async () => {
    // Arrange — 40 events (far under the count bound) of 100 KiB each: 4 MiB.
    const heavy = Array.from({ length: 40 }, (_, index) => eventOf('s1', index + 1, 100 * 1_024));

    // Act
    const socket = await open({ kind: 'session', sessionId: 's1', after: 0 }, new Journal(heavy));

    // Assert
    expect(socket.kinds()).toEqual(['reset', 'idle']);
    expect(socket.bytesBeforeIdle()).toBeLessThanOrEqual(ANSWER_BUDGET_BYTES);
  });

  test('a small gap is still replayed whole, inside the budget', async () => {
    // Arrange — the reader is 20 events behind the newest of 5,000.
    const journal = new Journal(session);

    // Act
    const socket = await open({ kind: 'session', sessionId: 's1', after: 4_980 }, journal);

    // Assert
    expect(socket.kinds()).toEqual([...Array.from({ length: 20 }, () => 'event'), 'idle']);
    expect(socket.bytesBeforeIdle()).toBeGreaterThan(20 * 2_048);
    expect(socket.bytesBeforeIdle()).toBeLessThanOrEqual(ANSWER_BUDGET_BYTES);
  });
});

describe('the fleet event stream backlog', () => {
  test('the newest tail that fits the budget is sent, however many events the default tail would hold', async () => {
    // Arrange — 5,000 events (the default tail) of ~2 KiB over 5 sessions: about 10 MiB.
    const fleet = Array.from({ length: 5_000 }, (_, index) => eventOf(`s${String(index % 5)}`, index + 1));
    // Sequences are per session, so renumber them as a journal would.
    const seen = new Map<string, number>();
    const events = fleet.map(event => {
      const next = (seen.get(event.sessionId) ?? 0) + 1;
      seen.set(event.sessionId, next);
      return { ...event, sequence: next };
    });

    // Act
    const socket = await open({ kind: 'fleet' }, new Journal(events));

    // Assert — some history was sent (the tail is useful), and none of it is over the budget.
    expect(socket.sent.length).toBeGreaterThan(100);
    expect(socket.bytesBeforeIdle()).toBeLessThanOrEqual(ANSWER_BUDGET_BYTES);
  });
});

describe('the ferret list', () => {
  const fleetOf = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      ferretSummary({ id: `ferret-${String(index).padStart(5, '0')}`, folder: `/home/work/project-${String(index)}` }),
    );

  test('is measured on a large fleet, and is on the unbounded list while it is over the budget', () => {
    // Arrange
    const entry = KNOWN_UNBOUNDED[0];

    // Act
    const answer = new ConditionalFleetList().answer(fleetOf(FLEET_OF), undefined);
    const measured = bytesOf(answer.body);

    // Assert — the entry is honest: the answer really is over the budget, and has not grown past what was recorded.
    expect(
      measured,
      `${entry.answer} is no longer over the ${String(ANSWER_BUDGET_BYTES)} byte budget on ${entry.fixture} (${String(measured)} bytes): if a byte bound landed, delete its KNOWN_UNBOUNDED entry in packages/core/ferrets/tests/unit/daemon/wire-budget.test.ts and assert the budget instead`,
    ).toBeGreaterThan(ANSWER_BUDGET_BYTES);
    expect(
      measured,
      `${entry.answer} grew to ${String(measured)} bytes (ceiling ${String(entry.ceiling)}): if intended, re-measure and update the ceiling in packages/core/ferrets/tests/unit/daemon/wire-budget.test.ts; better, bound the answer`,
    ).toBeLessThanOrEqual(entry.ceiling);
  });

  test('a fleet that fits the budget is answered within it', () => {
    // Arrange / Act
    const answer = new ConditionalFleetList().answer(fleetOf(500), undefined);

    // Assert
    expect(bytesOf(answer.body)).toBeLessThanOrEqual(ANSWER_BUDGET_BYTES);
  });
});
