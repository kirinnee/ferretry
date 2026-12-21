import type { Instant } from '@ferretry/std';
import { describe, it } from 'bun:test';
import should from 'should';
import {
  foldQueue,
  parseSessionId,
  type QueueEvent,
  type QueuedMessage,
  type SessionQueueStore,
} from '../../../contract/index.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';

/**
 * WARDEN PIECE 10 — STOP STAYS STOPPED (lifecycle page, Case 3 "Stopped ferret wakes"): stopping a ferret with held
 * messages woke it again at once, because the stop handed the held messages over by relaunching it. A stop marks the
 * ferret stopped FIRST; a late message goes back to its sender, and no message ever relaunches a stopped ferret.
 *
 * The REAL send half (typing send, deliverer, senders, failure notifier) over an in-memory queue log and a Ferrets whose
 * one target the test stops, counting every relaunch (`resume`) and every typed line. Senders are real ferrets of the
 * rig, so what each is told is read from what typed into ITS pane.
 */

const TARGET = parseSessionId('target');
const SENDERS = ['s1', 's2', 's3'].map(parseSessionId);
const T0 = Date.UTC(2026, 11, 19, 18, 0, 0);
const PERSON = { kind: 'person' } as never;
const agent = (id: string) => ({ kind: 'agent', ferret: id }) as never;

function world() {
  // One log PER SESSION, as the real store keeps them: a shared one let a sender's own look hand over the target's row.
  const logs = new Map<string, QueueEvent[]>();
  const logOf = (id: string): QueueEvent[] => {
    const found = logs.get(id) ?? [];
    logs.set(id, found);
    return found;
  };
  const resumed: { from: unknown; text: string }[] = [];
  const typed = new Map<string, string[]>();
  let state: 'working' | 'stopped' = 'working';
  let seconds = 0;
  const clock = { now: () => new Date(T0 + seconds++ * 1_000).toISOString() as Instant };
  const store: SessionQueueStore = {
    messages: async id => foldQueue(logOf(id)),
    append: async (id, event) => void logOf(id).push(event),
  };
  const queue = new SessionQueueService({
    store,
    clock,
    serial: { run: async (_key: string, work: () => Promise<never>) => await work() } as never,
  });
  const summary = (id: string) => ({
    id,
    name: id,
    state: id === TARGET ? state : 'idle',
    mode: 'auto',
    harness: 'claude-code',
  });
  const ferrets = {
    get: async (id: string) => summary(id),
    list: async () => [TARGET, ...SENDERS].map(summary),
    resume: async (
      id: string,
      text: string,
      options: { origin: unknown; onCarried?: (typed: { text: string; turn: number; file: string }) => void },
    ) => {
      resumed.push({ from: options.origin, text });
      state = 'working';
      options.onCarried?.({ text, turn: 2, file: '/state/turn-002.md' });
      return { ok: true, value: id };
    },
    harness: async (id: string) => ({
      observe: async () => ({
        ok: true,
        value:
          id === TARGET && state === 'working'
            ? { alive: true, dead: false, promptReady: false, activeWork: false, blockingPrompt: 'Allow this?' }
            : id === TARGET
              ? { alive: false, dead: true, promptReady: false, activeWork: false }
              : { alive: true, dead: false, promptReady: true, activeWork: false },
      }),
      deliver: async ({ text }: { text: string }) => {
        typed.set(id, [...(typed.get(id) ?? []), text]);
        return { ok: true, value: { typed: true } };
      },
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
  const queued = (): readonly QueuedMessage[] => foldQueue(logOf(TARGET));
  return {
    send,
    queued,
    resumed,
    typed,
    stop: (): void => {
      state = 'stopped';
    },
    stopped: (): boolean => state === 'stopped',
  };
}

describe('stop stays stopped', () => {
  it('should leave a ferret with three held messages stopped, relaunch nothing, and tell each sender', async () => {
    const { send, queued, resumed, typed, stop, stopped } = world();
    for (const [index, from] of SENDERS.entries())
      await send.submit(TARGET, {
        sendId: `held-${index}`,
        message: `held ${index}`,
        label: ['fyi', 'action', 'fyi'][index],
        origin: agent(from),
        senderSessionId: from,
      });
    should(queued().map(entry => entry.state)).deepEqual(['queued', 'queued', 'queued']);

    stop();
    await send.deliverer.changed(TARGET);

    should(stopped()).equal(true);
    should(resumed).deepEqual([]);
    should(typed.get(TARGET) ?? []).deepEqual([]);
    should(
      queued()
        .filter(entry => entry.sender === 'agent')
        .map(entry => entry.state),
    ).deepEqual(['failed', 'failed', 'failed']);
    for (const from of SENDERS) should((typed.get(from) ?? []).join('\n')).containEql('stopped');
  });

  it('should return a NEW message from a ferret to an already stopped ferret, and not wake it', async () => {
    const { send, resumed, typed, stop, stopped } = world();
    stop();
    let refusal: unknown;

    await send
      .submit(TARGET, {
        sendId: 'late',
        message: 'late',
        label: 'blocker',
        origin: agent(SENDERS[0]!),
        senderSessionId: SENDERS[0],
      })
      .catch((error: unknown) => (refusal = error));

    should(stopped()).equal(true);
    should(resumed).deepEqual([]);
    should(typed.get(TARGET) ?? []).deepEqual([]);
    should(String(refusal)).containEql('stopped');
    should(String(refusal)).containEql('fy resume target "<message>" (your own helpers only; if the owner stopped it');
  });

  it('should still let the owner start a stopped ferret with their own message', async () => {
    const { send, resumed, stop } = world();
    stop();

    await send.submit(TARGET, { sendId: 'owner', message: 'carry on', origin: PERSON }).catch(() => undefined);

    should(resumed.map(entry => entry.from)).deepEqual([PERSON]);
  });
});

describe('stop stays stopped, for every way a message could wake it', () => {
  it('should tell each sender once, in words that say the ferret is stopped and nothing was typed', async () => {
    const { send, typed, stop } = world();
    await send.submit(TARGET, {
      sendId: 'held',
      message: 'held',
      label: 'action',
      origin: agent(SENDERS[0]!),
      senderSessionId: SENDERS[0],
    });
    stop();
    await send.deliverer.changed(TARGET);
    await send.deliverer.changed(TARGET);

    const told = typed.get(SENDERS[0]!) ?? [];
    should(told).have.length(1);
    should(told[0]).match(/target is stopped, and a message never starts it, so nothing was typed\. To start it again/);
    should(told[0]).containEql('fy resume target "<message>"');
  });

  it('should not wake a stopped sender to tell it, and should not wake a stopped ferret for the Warden or a notice', async () => {
    const { send, resumed, typed, stop } = world();
    stop();

    for (const [sendId, flags] of [
      ['warden', { warden: true }],
      ['notice', { notice: true }],
    ] as const)
      await send
        .submit(TARGET, { sendId, message: sendId, origin: agent(SENDERS[1]!), ...flags })
        .catch(() => undefined);

    should(resumed).deepEqual([]);
    should(typed.get(TARGET) ?? []).deepEqual([]);
  });

  it('should still let an explicit start of the ferret carry later messages', async () => {
    const { send, queued, resumed, stop, stopped } = world();
    stop();
    await send
      .submit(TARGET, { sendId: 'early', message: 'early', origin: agent(SENDERS[0]!), senderSessionId: SENDERS[0] })
      .catch(() => undefined);
    should(stopped()).equal(true);

    // The owner starts it themselves (the rig's own `resume`, as `fy resume` is); a message after that is carried, not refused.
    await send.submit(TARGET, { sendId: 'owner', message: 'start', origin: PERSON });
    should(resumed).have.length(1);
    should(stopped()).equal(false);
    await send.submit(TARGET, {
      sendId: 'later',
      message: 'later',
      label: 'action',
      origin: agent(SENDERS[0]!),
      senderSessionId: SENDERS[0],
    });
    should(queued().find(entry => entry.id === 'later')?.state).not.equal('failed');
  });
});
