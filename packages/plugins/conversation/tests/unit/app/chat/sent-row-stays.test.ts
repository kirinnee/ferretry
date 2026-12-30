import { describe, expect, test } from 'bun:test';
import { placeLedgerRows } from '../../../../app/chat/ledger-placement.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { hideWaiting, landedIdsShown, machineLandedIds, machineShownIds } from '../../../../app/chat/waiting-fold.ts';
import { MemoryOutboxBackend, type OutboxSender, SendOutbox } from '../../../../app/composer/send-outbox.ts';
import { joinOutbox, joinQueue } from '../../../../app/queue/send-queue.ts';

/**
 * THE REAL CONVERSATION PAGE PATH for a message this phone just sent: the outbox's rows, joined with the machine's,
 * placed among the transcript and then folded the way the page folds them. One row must stay on screen from the tap
 * until a visible replacement with the same id takes over.
 */
const T0 = Date.parse('2026-12-05T10:00:00.000Z');
const tick = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 0));

const heldMachine = () => {
  const requests: { answer: (r: unknown) => void; fail: (e: unknown) => void }[] = [];
  const sender: OutboxSender = {
    send: () =>
      new Promise((answer, fail) => {
        requests.push({ answer, fail });
      }),
    upload: async () => 'att',
  };
  return { requests, sender };
};

const outboxOf = (sender: OutboxSender | null, clock: { now: number }) =>
  new SendOutbox({
    backend: new MemoryOutboxBackend(),
    mintId: () => 'm1',
    resolve: async () => sender,
    now: () => clock.now,
    setTimer: () => 0,
    clearTimer: () => undefined,
  });

/** What the chat draws: the same three calls the page makes, in the same order. */
const drawn = (
  outbox: SendOutbox,
  machine: readonly LedgerSendRecord[],
  transcript: readonly TranscriptEntry[],
  nowMs: number,
): readonly TranscriptEntry[] =>
  hideWaiting(
    placeLedgerRows(
      transcript,
      joinOutbox(machine, outbox.shown(), machineShownIds(transcript, machine, nowMs)),
      nowMs,
    ),
  );

/** The ids the chat lets go of: what the page confirms to the outbox. */
const letGo = (
  outbox: SendOutbox,
  machine: readonly LedgerSendRecord[],
  transcript: readonly TranscriptEntry[],
  nowMs: number,
): readonly string[] => landedIdsShown(machineLandedIds(transcript, machine, nowMs), outbox.shown());

const own = (entries: readonly TranscriptEntry[]) =>
  entries.filter(entry => entry.id === 'send:m1' || entry.send?.sendId === 'm1');

const record = (extra: Partial<LedgerSendRecord>): LedgerSendRecord => ({
  sendId: 'm1',
  acceptedAt: new Date(T0).toISOString(),
  message: 'thank you',
  attachmentIds: [],
  fate: 'accepted',
  senderKind: 'human',
  ...extra,
});

describe('a sent message stays on the conversation page until a visible row replaces it', () => {
  test('on the tap: Sending is drawn', () => {
    const clock = { now: T0 };
    const outbox = outboxOf(heldMachine().sender, clock);
    outbox.start({ daemonId: 'd', ferretId: 's', message: 'thank you' });
    const rows = own(drawn(outbox, [], [], T0));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.ledger?.outbox?.phase).toBe('sending');
  });

  test('a tap with no connection (blackout before the tap): Queued on this phone is drawn', async () => {
    const clock = { now: T0 };
    const outbox = outboxOf(null, clock);
    const started = outbox.start({ daemonId: 'd', ferretId: 's', message: 'thank you' });
    await started.result;
    const rows = own(drawn(outbox, [], [], T0));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.ledger?.outbox?.phase).toBe('waiting');
  });

  test('a delivered answer keeps the row far past the 30 s grace while the transcript is late', async () => {
    const clock = { now: T0 };
    const machine = heldMachine();
    const outbox = outboxOf(machine.sender, clock);
    const started = outbox.start({ daemonId: 'd', ferretId: 's', message: 'thank you' });
    await tick();
    await tick();
    machine.requests[0]?.answer({ disposition: 'delivered' });
    await started.result;
    for (const later of [1_000, 45_000, 5 * 60_000]) {
      const rows = own(drawn(outbox, [], [], T0 + later));
      expect(rows).toHaveLength(1);
      expect(rows[0]?.ledger?.outbox?.phase).toBe('sent');
    }
  });

  test('the transcript row arriving takes over: one row, never two', async () => {
    const clock = { now: T0 };
    const machine = heldMachine();
    const outbox = outboxOf(machine.sender, clock);
    const started = outbox.start({ daemonId: 'd', ferretId: 's', message: 'thank you' });
    await tick();
    await tick();
    machine.requests[0]?.answer({ disposition: 'delivered' });
    await started.result;
    const transcript: TranscriptEntry[] = [{ id: 'u1', kind: 'user', text: 'thank you', at: T0 + 2_000 }];
    const machineRow = record({ fate: 'delivered', fateAt: new Date(T0 + 3_000).toISOString() });
    const rows = drawn(outbox, [machineRow], transcript, T0 + 10_000);
    expect(rows.filter(row => row.text === 'thank you')).toHaveLength(1);
    expect(letGo(outbox, [machineRow], transcript, T0 + 10_000)).toEqual(['m1']);
  });

  test('held in the agent’s queue: still drawn, and not handed off while the machine’s row is itself hidden', async () => {
    const clock = { now: T0 };
    const machine = heldMachine();
    const outbox = outboxOf(machine.sender, clock);
    const started = outbox.start({ daemonId: 'd', ferretId: 's', message: 'thank you' });
    await tick();
    await tick();
    machine.requests[0]?.answer({ disposition: 'queued' });
    await started.result;
    const queued = record({
      fate: 'queued',
      queue: { state: 'queued', stateAt: new Date(T0).toISOString(), revision: 1 },
    });
    // The machine now has the row (its queue view) — a waiting row the page hides — so this device keeps it drawn.
    expect(own(drawn(outbox, [queued], [], T0 + 60_000))).toHaveLength(1);
    expect(letGo(outbox, [queued], [], T0 + 60_000)).toEqual([]);
    // Once the agent has typed it, the machine's row is visible and this device lets go.
    const typed = record({ fate: 'delivered', fateAt: new Date(T0 + 70_000).toISOString() });
    expect(
      letGo(outbox, [typed], [{ id: 'u1', kind: 'user', text: 'thank you', at: T0 + 65_000 }], T0 + 70_000),
    ).toEqual(['m1']);
  });

  test('typing refused by a ferret at work, twice: the row stays through every try, and is let go only in the transcript', async () => {
    const clock = { now: T0 };
    const machine = heldMachine();
    const outbox = outboxOf(machine.sender, clock);
    const started = outbox.start({ daemonId: 'd', ferretId: 's', message: 'thank you' });
    await tick();
    await tick();
    machine.requests[0]?.answer({ disposition: 'queued' });
    await started.result;
    const queue = (state: 'queued' | 'typing') =>
      [
        {
          id: 'm1',
          text: 'thank you',
          state,
          stateAt: new Date(T0).toISOString(),
          enqueuedAt: new Date(T0).toISOString(),
          revision: 1,
          sender: 'human',
          attachmentIds: [],
        },
      ] as never;
    // The machine makes its row at the try, takes it back when the screen refuses, and makes it anew a minute later.
    for (const [ledger, state] of [
      [record({}), 'typing'],
      [record({ withdrawn: true }), 'queued'],
      [record({ acceptedAt: new Date(T0 + 62_000).toISOString() }), 'typing'],
      [record({ acceptedAt: new Date(T0 + 62_000).toISOString(), withdrawn: true }), 'queued'],
    ] as const) {
      const rows = joinQueue([ledger], queue(state));
      expect(own(drawn(outbox, rows, [], T0 + 70_000))).toHaveLength(1);
      expect(letGo(outbox, rows, [], T0 + 70_000)).toEqual([]);
    }
  });

  test('the queue event beats the POST answer: the same row stays, before and after the answer', async () => {
    const clock = { now: T0 };
    const machine = heldMachine();
    const outbox = outboxOf(machine.sender, clock);
    const started = outbox.start({ daemonId: 'd', ferretId: 's', message: 'thank you' });
    await tick();
    await tick();
    // The daemon enqueued before it answered: its row (waiting in the agent's queue) is here, the POST has no answer yet.
    const queued = record({
      fate: 'queued',
      queue: { state: 'queued', stateAt: new Date(T0).toISOString(), revision: 1 },
    });
    expect(own(drawn(outbox, [queued], [], T0 + 1_000))).toHaveLength(1);
    expect(letGo(outbox, [queued], [], T0 + 1_000)).toEqual([]);
    machine.requests[0]?.answer({ disposition: 'queued' });
    await started.result;
    expect(own(drawn(outbox, [queued], [], T0 + 2_000))).toHaveLength(1);
    expect(letGo(outbox, [queued], [], T0 + 2_000)).toEqual([]);
  });

  test('a delivered machine record whose transcript is late: one row, long past the 30 s grace, nothing let go', async () => {
    const clock = { now: T0 };
    const machine = heldMachine();
    const outbox = outboxOf(machine.sender, clock);
    const started = outbox.start({ daemonId: 'd', ferretId: 's', message: 'thank you' });
    await tick();
    await tick();
    machine.requests[0]?.answer({ disposition: 'delivered' });
    await started.result;
    const delivered = record({ fate: 'delivered', fateAt: new Date(T0 + 2_000).toISOString() });
    for (const later of [5_000, 45_000, 5 * 60_000]) {
      expect(own(drawn(outbox, [delivered], [], T0 + later))).toHaveLength(1);
      expect(letGo(outbox, [delivered], [], T0 + later)).toEqual([]);
    }
    // The transcript arrives: its row wears the send, and only now does this device let go.
    const transcript: TranscriptEntry[] = [{ id: 'u1', kind: 'user', text: 'thank you', at: T0 + 3_000 }];
    expect(
      drawn(outbox, [delivered], transcript, T0 + 6 * 60_000).filter(row => row.text === 'thank you'),
    ).toHaveLength(1);
    expect(letGo(outbox, [delivered], transcript, T0 + 6 * 60_000)).toEqual(['m1']);
  });
});
