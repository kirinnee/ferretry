import { PERSON_ORIGIN } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import { describe, it } from 'bun:test';
import should from 'should';
import { foldQueue, parseSessionId, type QueueEvent, type SessionQueueStore } from '../../../contract/index.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';

const ID = parseSessionId('session-1');
const T0 = Date.UTC(2026, 11, 15, 18, 0, 0);
const PERSON = PERSON_ORIGIN;

/**
 * The REAL send half and queue over a ferret whose structured question opens DURING a hand-over: after the queue's
 * delivery view read the ferret (no question then) and before the send path's own question check. `opens` is the read
 * of the ferret's question at which it is first there; `answer()` closes it.
 */
function world(opens: number) {
  const log: QueueEvent[] = [];
  const typed: string[] = [];
  let seconds = 0;
  let reads = 0;
  let answered = false;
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
  const summary = () => ({ id: ID, name: 'one', state: 'working', mode: 'interactive', harness: 'claude-code' });
  const ferrets = {
    get: async () => summary(),
    list: async () => [summary()],
    resume: async () => ({ ok: false, error: { reason: 'relaunch refused' } }),
    harness: async () => ({
      observe: async () => ({ ok: true, value: { alive: true, dead: false, promptReady: true, activeWork: false } }),
      deliver: async ({ text }: { text: string }) => {
        typed.push(text);
        return { ok: true, value: { typed: true } };
      },
      queue: async () => ({ ok: true, value: undefined }),
    }),
  };
  const rows: { sendId: string; fate: string }[] = [];
  const ledger = {
    list: async () => rows,
    accept: async (_ferret: string, row: { sendId: string }) => {
      if (rows.some(entry => entry.sendId === row.sendId)) return { created: false };
      rows.push({ sendId: row.sendId, fate: 'accepted' });
      return { created: true };
    },
    settle: async () => undefined,
    withdraw: async (_ferret: string, sendId: string) => {
      const at = rows.findIndex(entry => entry.sendId === sendId);
      if (at >= 0) rows.splice(at, 1);
    },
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
    askedQuestion: async () => {
      reads += 1;
      return reads >= opens && !answered ? { toolUseId: 'tool-1' } : undefined;
    },
  } as unknown as SendHalfDeps);
  const state = (id: string) => foldQueue(log).find(message => message.id === id)?.state;
  const reason = (id: string) => foldQueue(log).find(message => message.id === id)?.waitReason;
  return {
    send,
    typed,
    state,
    reason,
    reads: () => reads,
    answer: () => {
      answered = true;
    },
  };
}

describe('3449 r1: a question that opens during a queued hand-over', () => {
  it('should leave the message waiting for the answer, never failed, and deliver it once the question is answered', async () => {
    // Find the read the send path's own check makes: the one after every read the queue's look made.
    const probe = world(Number.MAX_SAFE_INTEGER);
    await probe.send.submit(ID, { sendId: 'probe', message: 'probe', origin: PERSON });
    should(probe.typed).have.length(1);
    const lastRead = probe.reads();

    // Arrange — the question is there from the send path's own (last) read on, not at the queue's look.
    const race = world(lastRead);

    // Act
    await race.send.submit(ID, { sendId: 'q-1', message: 'ship it', origin: PERSON }).catch(() => undefined);

    // Assert — nothing typed, and the message waits for the question rather than failing.
    should(race.typed).be.empty();
    should(race.state('q-1')).equal('queued');
    should(race.reason('q-1')).equal('question');

    // Act — the question is answered, and the queue looks again.
    race.answer();
    await race.send.deliverer.look(ID);

    // Assert — delivered after the form closed.
    should(race.typed).have.length(1);
    should(race.typed[0]).containEql('ship it');
    should(race.state('q-1')).equal('delivered');
  });
});
