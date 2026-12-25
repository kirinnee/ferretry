import type { Instant } from '@ferretry/std';
import { describe, it } from 'bun:test';
import should from 'should';
import {
  foldQueue,
  parseSessionId,
  type LedgerRecord,
  type QueueEvent,
  type QueuedMessage,
  type SessionQueueStore,
} from '../../../contract/index.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';

/**
 * INTERRUPT & SEND through the REAL send half (the road the page uses: queue, deliverer, `typeOnPane`, the send-now stop, then the
 * queue's own look at the box), over a pane the test scripts: Claude is at work, the stop ends its turn, and what the box then
 * holds is the test's to say. A stop before Claude's first word rewinds the message it was answering into the box; the queue must
 * clear only what the daemon itself typed, letter for letter, and never press Enter on a message somebody just stopped.
 */
const ID = parseSessionId('target');
const T0 = Date.UTC(2026, 11, 25, 18, 0, 0);
/** The earlier message's user record id (a made-up record id, built from parts). */
const RECORD = ['0b9e4a1c', '7d3f', '4c1e', '9a52', '6f8d2b7e1c40'].join('-');
const EARLIER = 'please start on the invented report';

function world(options: {
  /** What the earlier message of ours is in the ledger. */
  earlier?: 'delivered' | 'accepted' | 'queued' | 'busyTyped';
  /** The stop key is refused (no pane to press it in). */
  stopRefuses?: boolean;
  /** The box before the stop (a person's words, or nothing). */
  before?: string;
  /** The box after the stop, when it is not what it was before. */
  after?: string;
}) {
  const log: QueueEvent[] = [];
  const records = new Map<string, LedgerRecord>();
  const typed: string[] = [];
  const calls: string[] = [];
  let busy = true;
  let box: string | undefined = options.before;
  let seconds = 0;
  const clock = { now: () => new Date(T0 + seconds++ * 1_000).toISOString() as Instant };
  const at = (offsetSeconds: number): Instant => new Date(T0 + offsetSeconds * 1_000).toISOString() as Instant;
  const store: SessionQueueStore = {
    messages: async () => foldQueue(log),
    append: async (_id, event) => void log.push(event),
  };
  const queue = new SessionQueueService({
    store,
    clock,
    serial: { run: async (_key: string, work: () => Promise<never>) => await work() } as never,
  });
  const frame = () => ({
    alive: true,
    dead: false,
    promptReady: !busy && box === undefined,
    activeWork: busy,
    ...(box === undefined ? {} : { draft: box }),
  });
  const summary = { id: ID, name: 'target', state: 'working', mode: 'auto', harness: 'claude-code' };
  const ferrets = {
    get: async () => summary,
    list: async () => [summary],
    // The transcript: the earlier message's user record is there and nothing answers it.
    reading: async () => ({ transcript: { read: async () => [{ id: RECORD, role: 'user' }] } }),
    harness: async () => ({
      observe: async () => ({ ok: true, value: frame() }),
      stopActive: async () => {
        calls.push('stop');
        if (options.stopRefuses === true) return { ok: false, error: { refused: 'no_pane' } };
        busy = false;
        if (options.after !== undefined) box = options.after;
        return { ok: true, value: frame() };
      },
      deliver: async ({ text }: { text: string }) => {
        if (box !== undefined) return { ok: false, error: { refused: 'composer_occupied', draft: box } };
        calls.push('deliver');
        typed.push(text);
        return { ok: true, value: { typed: true } };
      },
      queue: async () => ({ ok: true, value: 'held' }),
      clearComposer: async (text: string) => {
        calls.push('clearComposer');
        if (box === undefined) return { ok: true, value: 'absent' };
        if (box !== text) return { ok: true, value: 'foreign' };
        box = undefined;
        return { ok: true, value: 'cleared' };
      },
      submitComposer: async (text: string) => {
        calls.push('submitComposer');
        if (box !== text) return { ok: true, value: 'absent' };
        box = undefined;
        return { ok: true, value: 'submitted' };
      },
    }),
  };
  records.set('earlier', {
    sendId: 'earlier',
    acceptedAt: at(-60),
    acceptedTurn: 1,
    path: 'direct',
    message: EARLIER,
    matchText: EARLIER,
    fate: options.earlier === 'busyTyped' ? 'accepted' : (options.earlier ?? 'delivered'),
    ...(options.earlier === 'busyTyped' ? { busyTyped: true } : {}),
    ...(options.earlier === 'accepted' || options.earlier === 'queued' || options.earlier === 'busyTyped'
      ? {}
      : {
          fateAt: at(-55),
          evidence: {
            key: RECORD,
            harness: 'claude',
            kind: 'chat.user',
            proof: 'normal-user-record',
            observedAt: at(-56),
            shapeVersion: 1,
            matchedTurn: 1,
            tier: 'turn-instruction',
          },
        }),
    attempt: 1,
    attemptAt: at(-60),
  } as LedgerRecord);
  const ledger = {
    list: async () => [...records.values()],
    accept: async (_id: unknown, record: LedgerRecord) => (
      records.set(record.sendId, record), { record, created: true }
    ),
    settle: async (_id: unknown, sendId: string, patch: object) => {
      const current = records.get(sendId);
      if (current === undefined) return undefined;
      const next = { ...current, ...patch } as LedgerRecord;
      records.set(sendId, next);
      return next;
    },
    withdraw: async () => undefined,
    revise: async () => undefined,
  };
  const send = buildSendHalf({
    kernel: {
      clock: { now: clock.now, nowMs: () => T0 + seconds * 1_000, after: () => () => undefined },
      log: { info: () => undefined, warn: () => undefined, error: () => undefined },
      redaction: { read: (text: string) => text },
    },
    ferrets,
    gate: { send: true, interrupt: true },
    transformMessage: async ({ text }: { text: string }) => ({ ok: true, value: { text } }),
    boundaries: { markInterrupted: () => undefined },
    evidence: {} as never,
    keepFrame: async () => '/tmp/frame',
    stamp: async () => 'absent',
    clock,
    queue,
    queueStore: store as never,
    ledger,
    channel: {},
    askedQuestion: async () => undefined,
  } as unknown as SendHalfDeps);
  const queued = (): readonly QueuedMessage[] => foldQueue(log);
  /** The page's Interrupt & send: a message from the person that stops the turn first. */
  const interruptAndSend = async (message: string): Promise<void> => {
    const request: Parameters<typeof send.submit>[1] = {
      sendId: 'new',
      message,
      origin: { kind: 'person' },
      now: true,
    };
    await send.submit(ID, request);
    await send.deliverer.changed(ID);
    // The queue looks again within seconds: the box is read and, where it is ours, finished.
    await send.deliverer.changed(ID);
  };
  /** Claude ends its turn by itself. */
  const idle = (): void => {
    busy = false;
  };
  /** The queue looks once more. */
  const lookAgain = async (): Promise<void> => await send.deliverer.changed(ID);
  /** Words appear in the box (a rewind drawn late, an Enter that was swallowed). */
  const appear = (text: string): void => {
    box = text;
  };
  /** The Warden's one press for a send it found stuck. */
  const warden = async (): Promise<unknown> => await send.sendActs.resubmitStuck(ID, 'earlier');
  return { interruptAndSend, queued, typed, calls, box: () => box, idle, lookAgain, appear, warden };
}

describe('Interrupt & send, through the real send half', () => {
  it('stops the turn first, and keeps a person’s own words that stand in the box after the stop: nothing cleared, pressed or typed', async () => {
    const w = world({ after: 'my own half-written note' });

    await w.interruptAndSend('stop, do the real one');

    should(w.calls).containEql('stop');
    should(w.box()).equal('my own half-written note');
    should(w.calls).not.containEql('clearComposer');
    should(w.calls).not.containEql('submitComposer');
    should(w.typed).be.empty();
    should(w.queued()[0]).containEql({ state: 'queued', waitReason: 'draft' });
  });

  it('presses no stop at all when the person’s words were already in the box before it (the queue waits at the draft first)', async () => {
    const w = world({ before: 'my own half-written note' });

    await w.interruptAndSend('stop, do the real one');

    should(w.calls).not.containEql('stop');
    should(w.box()).equal('my own half-written note');
    should(w.calls).not.containEql('clearComposer');
    should(w.calls).not.containEql('submitComposer');
    should(w.typed).be.empty();
    should(w.queued()[0]).containEql({ state: 'queued', waitReason: 'draft' });
  });

  it('stops the turn, then keeps our earlier words with a person’s added: nothing cleared, pressed or typed', async () => {
    const w = world({ after: `${EARLIER} and one more thing I added` });

    await w.interruptAndSend('stop, do the real one');

    should(w.calls).containEql('stop');
    should(w.box()).equal(`${EARLIER} and one more thing I added`);
    should(w.calls).not.containEql('clearComposer');
    should(w.calls).not.containEql('submitComposer');
    should(w.typed).be.empty();
    should(w.queued()[0]).containEql({ state: 'queued', waitReason: 'draft' });
  });

  it('presses no Enter on an earlier message the stop just left in the box, even when the proof of it is not in yet', async () => {
    const w = world({ earlier: 'accepted', after: EARLIER });

    await w.interruptAndSend('stop, do the real one');

    // Today the queue calls the stopped message ours and presses Enter on it: it goes first and the new one stops it again.
    should(w.calls).containEql('stop');
    should(w.calls).not.containEql('submitComposer');
    should(w.typed).not.containEql(EARLIER);
    should(w.queued()[0]?.state).equal('queued');
  });

  it('leaves a message that sat in Claude’s own queue alone: it was never started, so today’s Enter stays', async () => {
    for (const earlier of ['queued', 'busyTyped'] as const) {
      const w = world({ earlier, after: EARLIER });

      await w.interruptAndSend('stop, do the real one');

      should(w.calls).containEql('stop');
      should(w.calls).containEql('submitComposer');
    }
  });

  it('forgets a stop that was refused: an earlier message whose Enter was swallowed is still finished', async () => {
    const w = world({ earlier: 'accepted', stopRefuses: true });

    await w.interruptAndSend('stop, do the real one').catch(() => undefined);
    should(w.calls).containEql('stop');
    w.appear(EARLIER);
    w.idle();
    await w.warden();

    // The stop was refused, so it left no mark: the Warden finishes the message whose Enter was swallowed.
    should(w.calls).containEql('submitComposer');
  });

  it('keeps today’s Enter for an earlier message that already stood in the box before the stop, once Claude has ended its turn', async () => {
    const w = world({ earlier: 'accepted', before: EARLIER });

    await w.interruptAndSend('stop, do the real one');
    // The words were there first, so no stop was pressed and Claude is still at work: nothing is pressed yet.
    should(w.calls).not.containEql('stop');
    should(w.calls).not.containEql('submitComposer');
    w.idle();
    await w.lookAgain();

    // Its Enter was swallowed: finishing it is today's rule and stays. No stop was ever pressed.
    should(w.calls).not.containEql('stop');
    should(w.calls).containEql('submitComposer');
  });
});
