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
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';

const ID = parseSessionId('session-1');
const T0 = Date.UTC(2026, 11, 14, 18, 0, 0);
const OWNER = { kind: 'person' } as never;

/**
 * The PRODUCTION path of a typed send queued while voice mode is toggled (review of PR 3394): the REAL send half — its
 * queue, its deliverer, the hand-over and the send service with the merge in it — over a harness that models one Claude
 * composer. Voice mode's speech wins stops the turn (`interruptFerret(…, 'speech-wins')`), voice mode is turned off, and a
 * message the owner typed waits behind the busy pane. Nothing here may append to the box: the message arrives ONCE, by
 * the ordinary typed delivery, and the box ends empty.
 */
function world() {
  const log: QueueEvent[] = [];
  const records = new Map<string, LedgerRecord>();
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
  const pane = { working: true, composer: '' };
  const delivered: string[] = [];
  const appended: string[] = [];
  const pressed: string[] = [];
  const summary = () => ({ id: ID, name: 'one', state: 'working', mode: 'interactive', harness: 'claude-code' });
  const observe = () => ({
    alive: true,
    dead: false,
    promptReady: !pane.working && pane.composer === '',
    activeWork: pane.working,
    ...(pane.composer === '' ? {} : { draft: pane.composer }),
  });
  const ferrets = {
    get: async () => summary(),
    list: async () => [summary()],
    resume: async () => ({ ok: false, error: { reason: 'relaunch refused' } }),
    harness: async () => ({
      observe: async () => ({ ok: true, value: observe() }),
      deliver: async ({ text, beforeWrite }: { text: string; beforeWrite?: () => Promise<void> }) => {
        await beforeWrite?.();
        if (pane.working || pane.composer !== '') return { ok: false, error: { refused: 'not_ready', why: 'busy' } };
        // Typed into an empty box and submitted: the box is empty again and the turn runs.
        delivered.push(text);
        pane.working = true;
        return { ok: true, value: { typed: true } };
      },
      queue: async () => ({ ok: false, error: { refused: 'plugin_unavailable' } }),
      submitComposer: async (text: string) => {
        pressed.push(text);
        pane.composer = '';
        return { ok: true, value: 'submitted' };
      },
      appendAndSubmitComposer: async (base: string, addition: string) => {
        appended.push(`${base}\n${addition}`);
        return { ok: true, value: 'submitted' };
      },
      interrupt: async () => {
        pane.working = false;
        return { ok: true, value: { pressed: true, working: false } };
      },
    }),
  };
  const ledger = {
    list: async () => [...records.values()],
    get: async (_id: string, sendId: string) => records.get(sendId),
    accept: async (_id: string, record: LedgerRecord) => {
      const existing = records.get(record.sendId);
      if (existing !== undefined) return { created: false, record: existing };
      records.set(record.sendId, record);
      return { created: true, record };
    },
    settle: async (_id: string, sendId: string, change: Partial<LedgerRecord>) => {
      const record = records.get(sendId);
      if (record === undefined) return undefined;
      const next = { ...record, ...change } as LedgerRecord;
      records.set(sendId, next);
      return next;
    },
    withdraw: async (_id: string, sendId: string) => void records.delete(sendId),
    revise: async () => undefined,
    recent: async () => ({ records: [...records.values()], size: 0 }),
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
  return { send, pane, delivered, appended, pressed, queued: () => foldQueue(log) };
}

describe('voice mode toggled with a typed send waiting: the production path', () => {
  it('delivers the typed send ONCE, leaves the box empty and appends nothing', async () => {
    const w = world();
    // The owner types while the ferret works: the message waits in the queue behind the busy pane.
    await w.send
      .submit(ID, { sendId: 'typed-1', message: 'please check the build', origin: OWNER })
      .catch(() => undefined);
    // Voice mode's speech wins stops the turn (voice on), then voice mode is turned off: the box is empty.
    await w.send.interruptFerret(ID, 'speech-wins');
    w.pane.working = false;
    await w.send.interruptFerret(ID).catch(() => undefined);
    // The queue looks again now the pane is idle.
    for (let look = 0; look < 20 && w.delivered.length === 0; look += 1) {
      w.send.turnLooked(ID, 'idle');
      await new Promise(resolve => setTimeout(resolve, 5));
    }

    should(w.delivered).eql(['please check the build']);
    should(w.appended).eql([]);
    should(w.pressed).eql([]);
    should(w.pane.composer).equal('');
  });
});
