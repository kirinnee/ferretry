import type { Instant } from '@ferretry/std';
import { describe, it } from 'bun:test';
import should from 'should';
import { foldQueue, parseSessionId, type QueueEvent, type SessionQueueStore } from '../../../contract/index.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';

const ID = parseSessionId('session-1');
/** The instant the send half is built (its boot): a ferret record changed at or after it was changed by this process. */
const BOOT = Date.UTC(2026, 10, 16, 18, 0, 0);
const PERSON = { kind: 'person' } as never;

/** The REAL send half over an in-memory queue log and a Ferrets that holds one ferret in `state`, recorded at `stateAt`. */
function world(stateAt: number, state = 'starting') {
  const log: QueueEvent[] = [];
  const clock = { now: () => new Date(BOOT).toISOString() as Instant };
  const store: SessionQueueStore = {
    messages: async () => foldQueue(log),
    append: async (_id, event) => void log.push(event),
  };
  const queue = new SessionQueueService({
    store,
    clock,
    serial: { run: async (_key: string, work: () => Promise<never>) => await work() } as never,
  });
  const summary = () => ({
    id: ID,
    name: 'one',
    state,
    stateAt: new Date(stateAt).toISOString(),
    mode: 'auto',
    harness: 'claude-code',
  });
  const ferrets = {
    get: async () => summary(),
    list: async () => [summary()],
    harness: async () => ({
      // A starting ferret has no pane: the harness seam answers as it does for one that is not there.
      observe: async () => ({ ok: false, error: { refused: 'no_pane' } }),
      deliver: async () => ({ ok: false, error: { refused: 'no_pane' } }),
      queue: async () => ({ ok: false, error: { refused: 'no_pane' } }),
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
      clock: { now: clock.now, nowMs: () => BOOT, after: () => () => undefined },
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
  return { send, log };
}

describe('the real send half holds a message only for a start this process makes', () => {
  for (const [name, stateAt, held] of [
    ['after the boot', BOOT + 1_000, true],
    ['at the boot', BOOT, true],
    ['before the boot (a restart cut it off)', BOOT - 1_000, false],
  ] as const)
    it(`should ${held ? 'hold' : 'not hold'} a message to a start recorded ${name}`, async () => {
      const { send, log } = world(stateAt);

      await send.submit(ID, { sendId: 'q-1', message: 'hello', origin: PERSON }).catch(() => undefined);

      const message = foldQueue(log).find(entry => entry.id === 'q-1');
      should(message?.state === 'queued' && message.waitReason === 'launching').equal(held);
    });

  it('should not hold a message to a ferret that is no longer starting, whatever its record time', async () => {
    const { send, log } = world(BOOT + 1_000, 'working');

    await send.submit(ID, { sendId: 'q-1', message: 'hello', origin: PERSON }).catch(() => undefined);

    const message = foldQueue(log).find(entry => entry.id === 'q-1');
    should(message?.waitReason).not.equal('launching');
  });
});
