import { fixedClock } from '@ferretry/kernel/testing';
/**
 * An old send that was never proven must not make every LATER send to the same ferret read as "transcript unreadable".
 *
 * The evidence (`EntriesSendEvidence`) and the decision (`SendTracker`) are production code. The reader is a stand-in
 * that keeps the harness contract (`readCovering` over a window cut from the end), as in long-transcript-delivery.test.ts.
 * The receiver is busy and its harness HOLDS the message: its own queue record is in the window that was read.
 */
import { describe, expect, test } from 'bun:test';
import type { TranscriptEntry } from '@ferretry/core-ferrets/contract';
import { defaultSendTrackerSettings } from '@ferretry/core-mailbox/contract';
import type { Instant } from '@ferretry/std';
import { SendTracker } from '../../../../../core/mailbox/daemon/lib/delivery/tracker.ts';
import { EntriesSendEvidence } from '../../../daemon/delivery/adapters/entries-send-evidence.ts';

const MESSAGE = 'a made-up message to a receiver that is busy with a long turn';
const SENT = Date.parse('2026-11-11T12:00:00.000Z');
const HOUR = 60 * 60_000;
const iso = (ms: number): Instant => new Date(ms).toISOString() as Instant;

const held: TranscriptEntry = {
  id: 'hold',
  role: 'user',
  at: iso(SENT + 200),
  text: MESSAGE,
  data: { proof: 'queue-operation', operation: 'enqueue' },
};
const arrived: TranscriptEntry = { id: 'arrived', role: 'user', at: iso(SENT + 10 * 60_000), text: MESSAGE };

/** A message somebody cancelled 20 hours before: nothing ever proves it, and the tracker watches it for three days. */
const cancelledYesterday = {
  sendId: 'send-old',
  acceptedAt: iso(SENT - 20 * HOUR),
  attemptAt: iso(SENT - 20 * HOUR),
  acceptedTurn: 1,
  path: 'direct',
  message: 'another made-up message, cancelled the day before',
  fate: 'cancelled',
  fateAt: iso(SENT - 20 * HOUR + 60_000),
  attempt: 1,
  senderKind: 'human',
};

function busyReceiver(options: { readonly old: boolean; readonly windowStartsAt: number }) {
  const first: TranscriptEntry = { id: 'first', role: 'assistant', at: iso(options.windowStartsAt), text: 'work' };
  const window: TranscriptEntry[] = [first, held].toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const rows: Record<string, unknown>[] = [
    ...(options.old ? [cancelledYesterday] : []),
    {
      sendId: 'send-new',
      from: 'sender',
      acceptedAt: iso(SENT),
      attemptAt: iso(SENT),
      acceptedTurn: 4,
      path: 'native-inline',
      message: MESSAGE,
      matchText: MESSAGE,
      fate: 'accepted',
      attempt: 1,
      senderKind: 'agent',
    },
  ];
  let now = SENT;
  let screen: 'queue' | undefined = 'queue';
  const told: string[] = [];
  const retyped: string[] = [];
  const evidence = new EntriesSendEvidence(async () => ({
    harness: 'claude',
    reader: {
      read: async () => window,
      readCovering: async since => ({
        entries: window,
        covered: Date.parse((window[0] as TranscriptEntry).at) <= Date.parse(since),
      }),
    },
  }));
  const tracker = new SendTracker(
    {
      after: fixedClock().after,
      ledger: {
        list: async () => [...rows],
        settle: async (_id: unknown, sendId: string, patch: object) => {
          const at = rows.findIndex(row => row.sendId === sendId);
          rows[at] = { ...rows[at], ...patch };
          return rows[at];
        },
      },
      evidence,
      terminal: {
        observe: async () => ({
          alive: true,
          dead: false,
          promptReady: screen === undefined,
          activeWork: screen !== undefined,
        }),
        heldAt: async () => screen,
      },
      repository: {
        read: async () => ({
          id: 'f1',
          status: 'running',
          mode: 'auto',
          turn: 4,
          turnState: screen === undefined ? 'idle' : 'working',
        }),
        journal: async () => {},
      },
      attempts: {
        reattempt: async (_id: unknown, sendId: string) => {
          retyped.push(sendId);
          const at = rows.findIndex(row => row.sendId === sendId);
          rows[at] = { ...rows[at], fate: 'accepted', attempt: 2, attemptAt: iso(now) };
          return rows[at];
        },
        resubmit: async () => undefined,
      },
      notifier: {
        notify: async (_sender: string, _to: unknown, record: { fate: string; unaccountedReason?: string }) => {
          told.push(`${record.fate}: ${record.unaccountedReason ?? ''}`);
        },
        arrived: async () => {
          told.push('arrived');
        },
      },
      alarm: { stuck: async () => {} },
      scheduler: { schedule: () => {}, cancelAll: () => {} },
      roster: { sessions: () => [] },
      serial: { run: async (_id: unknown, work: () => Promise<unknown>) => await work() },
      clock: { now: () => iso(now) },
    } as never,
    defaultSendTrackerSettings,
  );
  return {
    window,
    told,
    retyped,
    newest: () => rows.at(-1) as Record<string, unknown>,
    /** The harness lets go of the message: neither its screen nor its transcript shows it held any more. */
    letGo: () => {
      screen = undefined;
      window.splice(window.indexOf(held), 1);
    },
    lookAt: async (afterMs: number) => {
      now = SENT + afterMs;
      await tracker.check('f1' as never);
    },
  };
}

describe('a message the busy receiver’s harness holds in its own queue', () => {
  test('control: with nothing old to watch it waits, and the sender is told nothing', async () => {
    const receiver = busyReceiver({ old: false, windowStartsAt: SENT - 2 * HOUR });
    await receiver.lookAt(2_000);
    await receiver.lookAt(16_000);
    expect(receiver.newest().fate).toBe('queued');
    expect(receiver.told).toEqual([]);
    expect(receiver.retyped).toEqual([]);
  });

  test('a message cancelled the day before changes nothing for it', async () => {
    const receiver = busyReceiver({ old: true, windowStartsAt: SENT - 2 * HOUR });
    await receiver.lookAt(2_000);
    await receiver.lookAt(16_000);
    expect(receiver.told).toEqual([]);
    expect(receiver.newest().fate).toBe('queued');
  });

  test('8 MiB written by the receiver since the message changes nothing for it', async () => {
    const receiver = busyReceiver({ old: false, windowStartsAt: SENT + 100 });
    await receiver.lookAt(2_000);
    await receiver.lookAt(16_000);
    expect(receiver.told).toEqual([]);
    expect(receiver.newest().fate).toBe('queued');
  });

  test('a sender who was told "could not confirm" hears it when the message did arrive', async () => {
    // Nothing holds it and the read starts after it was sent: a real "could not confirm".
    const receiver = busyReceiver({ old: false, windowStartsAt: SENT + 100 });
    receiver.letGo();
    await receiver.lookAt(16_000);
    expect(receiver.told).toEqual(['unaccounted: transcript_unreadable']);
    receiver.window.push(arrived);
    await receiver.lookAt(11 * 60_000);
    await receiver.lookAt(12 * 60_000);
    expect(receiver.newest().fate).toBe('delivered');
    expect(receiver.newest().noticesOwed).toBeUndefined();
    expect(receiver.told).toEqual(['unaccounted: transcript_unreadable', 'arrived']);
    expect(receiver.retyped).toEqual([]);
  });
});

describe('a message is never typed a second time because an old send no longer hides it', () => {
  /** Every look for ten minutes, as the tracker's own timer makes them. */
  const looks = async (receiver: ReturnType<typeof busyReceiver>, from: number, to: number) => {
    for (let at = from; at <= to; at += 5_000) await receiver.lookAt(at);
  };

  for (const [name, options] of [
    ['with an old send', { old: true, windowStartsAt: SENT - 2 * HOUR }],
    ['with 8 MiB written since', { old: false, windowStartsAt: SENT + 100 }],
    ['with both', { old: true, windowStartsAt: SENT + 100 }],
  ] as const)
    test(`held for ten minutes, then read: typed once, and the sender hears nothing (${name})`, async () => {
      const receiver = busyReceiver(options);
      await looks(receiver, 2_000, 10 * 60_000);
      receiver.letGo();
      receiver.window.push(arrived);
      await looks(receiver, 10 * 60_000 + 5_000, 12 * 60_000);
      expect(receiver.newest().fate).toBe('delivered');
      expect(receiver.retyped).toEqual([]);
      expect(receiver.told).toEqual([]);
    });

  test('a read that starts after the message was sent never proves it absent, held or not', async () => {
    for (const windowStartsAt of [SENT + 100, SENT, SENT - 59_000, SENT - 60_000]) {
      const receiver = busyReceiver({ old: true, windowStartsAt });
      receiver.letGo();
      await looks(receiver, 2_000, 10 * 60_000);
      expect(receiver.retyped).toEqual([]);
      expect(receiver.newest().fate).toBe('unaccounted');
    }
  });

  test('really absent beside an old send: the one resend of every lost message, never a third typing', async () => {
    for (const old of [true, false]) {
      const receiver = busyReceiver({ old, windowStartsAt: SENT - 2 * HOUR });
      receiver.letGo();
      await looks(receiver, 2_000, 10 * 60_000);
      expect(receiver.retyped).toEqual(['send-new']);
      expect(receiver.newest()).toMatchObject({ fate: 'timed_out', attempt: 2 });
    }
  });
});
