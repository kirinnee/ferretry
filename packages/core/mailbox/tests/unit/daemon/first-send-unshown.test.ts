import type { Instant } from '@ferretry/std';
import { describe, it } from 'bun:test';
import should from 'should';
import { PERSON_ORIGIN } from '@ferretry/core-ferrets/contract';
import {
  foldQueue,
  type LedgerRecord,
  parseSessionId,
  type QueueEvent,
  type SendPaneObservation,
  type SessionQueueStore,
} from '../../../contract/index.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import { wakeDelivery } from '../../../daemon/lib/wake.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';

const ID = parseSessionId('session-1');
const T0 = Date.UTC(2026, 11, 24, 23, 0, 0);
const EMPTY: SendPaneObservation = { alive: true, dead: false, promptReady: true, activeWork: false };

/**
 * The REAL send half over an in-memory queue log and ledger: a message is typed by the road a first send takes, which settles its own
 * row. Only the pane is made up. The first message typed is answered "typed, and nothing shows it" (`stranded`: it stands in the box
 * unsent), every later one is proved.
 */
function world(stranded = false, before?: { log: QueueEvent[]; typed: string[]; rows: Map<string, LedgerRecord>; now: { ms: number } }) {
  const log: QueueEvent[] = before?.log ?? [];
  const typed: string[] = before?.typed ?? [];
  const rows = before?.rows ?? new Map<string, LedgerRecord>();
  const now = before?.now ?? { ms: T0 };
  const screen = { pane: EMPTY, after: EMPTY };
  const clock = {
    now: () => {
      now.ms += 10;
      return new Date(now.ms).toISOString() as Instant;
    },
  };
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
      observe: async () => ({ ok: true, value: screen.pane }),
      deliver: async ({ text }: { text: string }) => {
        typed.push(text);
        screen.pane = screen.after;
        return typed.length === 1
          ? { ok: false, error: { unconfirmed: true, stranded } }
          : { ok: true, value: 'turn-started' };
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
      clock: { now: clock.now, nowMs: () => now.ms, after: () => () => undefined },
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
  /** One message of a person, by the road the app's send takes. */
  const say = async (sendId: string, message: string): Promise<void> => {
    await send.submit(ID, { sendId, message, origin: PERSON_ORIGIN } as never).catch(() => undefined);
  };
  const waits = (sendId: string) => {
    const message = foldQueue(log).find(each => each.id === sendId);
    return [message?.state, message?.waitReason, message?.waitBehind];
  };
  /** The same queue and rows, read by a Ferretry that was started again. */
  const restarted = () => world(stranded, { log, typed, rows, now });
  return { say, typed, rows, waits, wake, screen, now, restarted };
}
const YARD = 'And the yard, please.';
const SHED = 'And the shed, please.';

describe('a first message that was typed and not shown, over the real send half', () => {
  it('should have nothing typed behind it while the box looks empty, and be named as what the next waits for', async () => {
    const w = world();

    await w.say('a', YARD);
    await w.say('b', SHED);

    should(w.typed).deepEqual([YARD]);
    should(w.rows.get('a')).containEql({ fate: 'unaccounted', unaccountedReason: 'landing_unconfirmed' });
    should(w.waits('b')).deepEqual(['queued', 'draft', 'a']);
  });

  it('should still have nothing typed behind it after Ferretry was started again', async () => {
    const w = world();

    await w.say('a', YARD);
    const again = w.restarted();
    await again.say('b', SHED);

    should(w.typed).deepEqual([YARD]);
    should(again.waits('b')).deepEqual(['queued', 'draft', 'a']);
  });

  it('should hold nothing after a start behind one that was typed longer ago, or was seen in the box', async () => {
    const old = world();
    await old.say('a', YARD);
    old.now.ms += 121_000;
    await old.restarted().say('b', SHED);
    should(old.typed).deepEqual([YARD, SHED]);

    const seen = world(true);
    await seen.say('a', YARD);
    await seen.restarted().say('b', SHED);
    should(seen.typed).deepEqual([YARD, SHED]);
  });

  it('should hold nothing after a start when another message was typed after it and landed', async () => {
    const w = world();

    await w.say('a', YARD);
    w.now.ms += 1_000;
    const at = new Date(w.now.ms).toISOString();
    w.rows.set('x', { ...(w.rows.get('a') as LedgerRecord), sendId: 'x', attemptAt: at, fate: 'delivered', unaccountedReason: undefined } as LedgerRecord);
    await w.restarted().say('b', SHED);

    should(w.typed).deepEqual([YARD, SHED]);
  });

  it('should hold no other one once two minutes have gone', async () => {
    const w = world();

    await w.say('a', YARD);
    w.now.ms += 121_000;
    await w.say('b', SHED);

    should(w.typed).deepEqual([YARD, SHED]);
  });

  it('should keep back a notice of Ferretry’s own too, which goes past the queue, and lose none', async () => {
    const w = world();

    await w.say('a', YARD);
    const receipt = await w.wake.wake(ID as never, { key: 'over:1', text: 'Your turn is over.' });

    should(w.typed).deepEqual([YARD]);
    should(receipt.kind).not.equal('refused');
    should(w.rows.get('over:1')).containEql({ untyped: true });
  });

  it('should hold nothing behind one that stood in the box unsent: that one was shown', async () => {
    const w = world(true);

    await w.say('a', YARD);
    await w.say('b', SHED);

    should(w.typed).deepEqual([YARD, SHED]);
  });

  it('should hold nothing behind it either once its Enter was pressed again and it has left the box', async () => {
    const w = world(true);

    await w.say('a', YARD);
    w.rows.set('a', { ...(w.rows.get('a') as LedgerRecord), typedNotSent: undefined });
    await w.say('b', SHED);

    should(w.typed).deepEqual([YARD, SHED]);
  });

  it('should hold nothing behind a command whose screen stood over the box, once that screen is closed', async () => {
    const w = world();
    w.screen.after = { ...EMPTY, promptReady: false, blockingPrompt: 'Harness dialog: Settings' };

    await w.say('a', '/status');
    w.screen.pane = EMPTY;
    await w.say('b', SHED);

    should(w.typed).deepEqual(['/status', SHED]);
  });
});
