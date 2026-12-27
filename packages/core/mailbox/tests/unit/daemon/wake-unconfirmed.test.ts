import type { Instant } from '@ferretry/std';
import { describe, it } from 'bun:test';
import should from 'should';
import {
  foldQueue,
  type LedgerRecord,
  parseSessionId,
  type QueueEvent,
  type SessionQueueStore,
} from '../../../contract/index.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import { wakeDelivery } from '../../../daemon/lib/wake.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';

const ID = parseSessionId('session-1');
const KEY = 'over:session-1:1:2026-12-24T23:00:00.000Z';
const T0 = Date.UTC(2026, 11, 24, 23, 0, 0);

/**
 * `ferrets.wake` over the REAL send half (typeMessage, the senders, the unconfirmed answer and its repeat), an in-memory queue log
 * and an in-memory ledger that takes a row at accept (its attempt time is the accept's) and patches it at settle. The pane is
 * ready and the harness types the message and either proves it, or says it could not prove it landed (`stranded`: it sits in
 * the box). Nothing here stands in for the choice under test.
 */
function world(deliver: 'unconfirmed' | 'stranded') {
  const log: QueueEvent[] = [];
  const typed: string[] = [];
  const rows = new Map<string, LedgerRecord>();
  let seconds = 0;
  const clock = { now: () => new Date(T0 + seconds++ * 1_000).toISOString() as Instant };
  const store: SessionQueueStore = {
    messages: async () => foldQueue(log),
    append: async (_id, event) => void log.push(event),
  };
  const queue = new SessionQueueService({
    store,
    clock,
    serial: { run: async (_key: string, work: () => Promise<never>) => await work() } as never,
  });
  const summary = () => ({ id: ID, name: 'one', state: 'idle', mode: 'interactive', harness: 'claude-code' });
  const ferrets = {
    get: async () => summary(),
    list: async () => [summary()],
    resume: async () => ({ ok: false, error: { reason: 'relaunch refused' } }),
    harness: async () => ({
      observe: async () => ({
        ok: true,
        value: { alive: true, dead: false, promptReady: true, activeWork: false },
      }),
      deliver: async ({ text }: { text: string }) => {
        typed.push(text);
        return { ok: false, error: { unconfirmed: true, stranded: deliver === 'stranded' } };
      },
      queue: async () => ({ ok: true, value: undefined }),
    }),
  };
  const ledger = {
    list: async () => [...rows.values()],
    accept: async (_ferret: unknown, row: LedgerRecord) => {
      const have = rows.get(row.sendId);
      if (have !== undefined) return { created: false, record: have };
      const record = { ...row, attemptAt: clock.now() } as LedgerRecord;
      rows.set(row.sendId, record);
      return { created: true, record };
    },
    settle: async (_ferret: unknown, sendId: string, patch: Partial<LedgerRecord>) => {
      const next = { ...rows.get(sendId), ...patch } as LedgerRecord;
      rows.set(sendId, next);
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
  const wake = wakeDelivery(() => ({ send, queue: { list: async () => foldQueue(log) }, ledger }) as never);
  return { wake, typed, rows };
}

const answer = async (w: ReturnType<typeof world>) =>
  await w.wake.wake('session-1' as never, { key: KEY, text: 'Your turn is over.' });

/** The receipt without the words of `unproven`, which every answer to an unproved typing must carry (the first try's and a repeat's differ). */
const ask = async (w: ReturnType<typeof world>) => {
  const receipt = await answer(w);
  if (receipt.kind === 'refused') return receipt;
  const { unproven, ...rest } = receipt;
  if (w.rows.get(KEY)?.fate === 'delivered') should(unproven).equal(undefined);
  else should(unproven).be.a.String().and.not.be.empty();
  return rest;
};

describe('a wake that was typed and not proved yet is not a refusal', () => {
  it('should answer delivered, at the instant it was typed, and the same at a repeat of its key', async () => {
    const w = world('unconfirmed');
    const first = await ask(w);
    should(first.kind).equal('accepted');
    should((first as { state: string }).state).equal('delivered');
    const at = (first as { at?: string }).at;
    should(at).not.equal(undefined);
    should(w.rows.get(KEY)?.fate).equal('unaccounted');
    // The repeat of the key is answered "unconfirmed" again by the send half, never typed again, and says the same.
    const again = await ask(w);
    should(again).eql(first);
    should(w.typed).have.length(1);
  });

  it('should answer the same instant once the proof came later', async () => {
    const w = world('unconfirmed');
    const first = await ask(w);
    const row = w.rows.get(KEY) as LedgerRecord;
    // The tracker proves it from the transcript a minute later.
    w.rows.set(KEY, { ...row, fate: 'delivered', fateAt: new Date(T0 + 60_000).toISOString() } as LedgerRecord);
    const proved = await ask(w);
    should((proved as { state: string }).state).equal('delivered');
    should((proved as { at?: string }).at).equal((first as { at?: string }).at);
    should(w.typed).have.length(1);
  });

  it('should name the instant it was typed for a send the transcript could not prove, whatever its path', async () => {
    const w = world('unconfirmed');
    w.rows.set(KEY, {
      sendId: KEY,
      acceptedAt: new Date(T0).toISOString(),
      attemptAt: new Date(T0 + 4_000).toISOString(),
      acceptedTurn: 1,
      path: 'direct',
      fate: 'unaccounted',
      fateAt: new Date(T0 + 90_000).toISOString(),
      unaccountedReason: 'transcript_unreadable',
    } as unknown as LedgerRecord);
    // An unreadable transcript is no unproved typing for the send half: a repeat is answered as a kept send, without `unproven`.
    const receipt = await answer(w);
    should(receipt).eql({ kind: 'accepted', sendId: KEY, state: 'delivered', at: new Date(T0 + 4_000).toISOString() });
    should(w.typed).have.length(0);
  });

  it('should answer queued while it sits in the box, never delivered and never refused', async () => {
    const w = world('stranded');
    const first = await ask(w);
    should(first).eql({ kind: 'accepted', sendId: KEY, state: 'queued' });
    should(w.rows.get(KEY)?.typedNotSent).equal(true);
    should(await ask(w)).eql({ kind: 'accepted', sendId: KEY, state: 'queued' });
    should(w.typed).have.length(1);
  });
});
