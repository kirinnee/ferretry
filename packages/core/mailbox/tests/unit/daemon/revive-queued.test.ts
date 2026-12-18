import type { Instant } from '@ferretry/std';
import { describe, it } from 'bun:test';
import should from 'should';
import { foldQueue, parseSessionId, type QueueEvent, type SessionQueueStore } from '../../../contract/index.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';

const ID = parseSessionId('session-1');
const T0 = Date.UTC(2026, 10, 16, 18, 0, 0);
const PERSON = { kind: 'person' } as never;

/** The REAL send half over an in-memory queue log and a Ferrets that records the options each resume was asked with. */
function world(mode: 'auto' | 'interactive', initial: 'working' | 'stopped' = 'working') {
  const log: QueueEvent[] = [];
  const resumes: { origin: unknown; queued: unknown }[] = [];
  let state: 'working' | 'stopped' = initial;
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
  const summary = () => ({ id: ID, name: 'one', state, mode, harness: 'claude-code' });
  const ferrets = {
    get: async () => summary(),
    list: async () => [summary()],
    resume: async (_ferret: unknown, _text: unknown, options: { origin: unknown; queued?: unknown }) => {
      resumes.push({ origin: options.origin, queued: options.queued });
      return { ok: false, error: { reason: 'stopped by its owner' } };
    },
    harness: async () => ({
      observe: async () => ({
        ok: true,
        value:
          state === 'working'
            ? { alive: true, dead: false, promptReady: false, activeWork: false, blockingPrompt: 'Allow this?' }
            : { alive: false, dead: true, promptReady: false, activeWork: false },
      }),
      deliver: async () => ({ ok: true, value: { typed: true } }),
      queue: async () => ({ ok: true, value: undefined }),
    }),
  };
  const ledger = {
    list: async () => [],
    accept: async () => ({ created: true }),
    settle: async () => undefined,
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
  return {
    send,
    resumes,
    stop: (): void => {
      state = 'stopped';
    },
  };
}

describe('a person message that revives a stopped ferret says whether it was queued', () => {
  it('should revive a queued delivery as queued: it is never the owner act of the moment, so a stop made since holds', async () => {
    const { send, resumes, stop } = world('auto');

    // The owner's message waits behind a dialog; the owner then stops the ferret; the queue looks and finds it stopped.
    await send.submit(ID, { sendId: 'person-queued', message: 'carry on', origin: PERSON });
    stop();
    await send.deliverer.changed(ID);

    should(resumes).deepEqual([{ origin: PERSON, queued: true }]);
  });

  it('should revive a direct send to a stopped ferret as the person own act, not queued', async () => {
    const { send, resumes } = world('interactive', 'stopped');

    await send.submit(ID, { sendId: 'person-direct', message: 'wake up', origin: PERSON }).catch(() => undefined);

    should(resumes).deepEqual([{ origin: PERSON, queued: undefined }]);
  });
});
