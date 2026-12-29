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
  const log: QueueEvent[] = [];
  const resumed: { from: unknown; text: string }[] = [];
  const typed = new Map<string, string[]>();
  let state: 'working' | 'stopped' = 'working';
  let cause: { readonly kind: string } | undefined;
  /** Why Ferrets refuses a relaunch now (its login has ended), or `undefined`: it goes. */
  let refusesRelaunch: string | undefined;
  let leavesLine = false;
  /** Its pane can be typed into: a message goes on to the ferret's own queue, where a stop may be before it. */
  let ready = false;
  let ahead: Promise<void> | undefined;
  const settled: { sendId: string; patch: Record<string, unknown> }[] = [];
  const withdrawn: string[] = [];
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
  const summary = (id: string) => ({
    id,
    name: id,
    state: id === TARGET ? state : 'idle',
    mode: 'auto',
    harness: 'claude-code',
    ...(id === TARGET && state === 'stopped' && cause !== undefined ? { cause } : {}),
  });
  const ferrets = {
    get: async (id: string) => summary(id),
    list: async () => [TARGET, ...SENDERS].map(summary),
    resume: async (
      id: string,
      text: string,
      options: { origin: unknown; onCarried?: (typed: { text: string; turn: number; file: string }) => void },
    ) => {
      if (refusesRelaunch !== undefined)
        return { ok: false, error: { code: 'login_unavailable', reason: refusesRelaunch } };
      resumed.push({ from: options.origin, text });
      state = 'working';
      options.onCarried?.({ text, turn: 2, file: '/state/turn-002.md' });
      if (leavesLine) return { ok: false, error: { code: 'failed', reason: 'could not be typed' } };
      return { ok: true, value: id };
    },
    exclusive: async <T>(_id: string, work: () => Promise<T>): Promise<T> => {
      await ahead;
      return await work();
    },
    harness: async (id: string) => ({
      observe: async () => ({
        ok: true,
        value:
          id === TARGET && state === 'working' && !ready
            ? { alive: true, dead: false, promptReady: false, activeWork: false, blockingPrompt: 'Allow this?' }
            : id === TARGET && state === 'stopped'
              ? { alive: false, dead: true, promptReady: false, activeWork: false }
              : { alive: true, dead: false, promptReady: true, activeWork: false },
      }),
      deliver: async ({ text }: { text: string }) => {
        if (id === TARGET && state === 'stopped') return { ok: false, error: { refused: 'no_pane' } };
        typed.set(id, [...(typed.get(id) ?? []), text]);
        return { ok: true, value: { typed: true } };
      },
      queue: async () => ({ ok: true, value: undefined }),
    }),
  };
  const ledger = {
    list: async () => [],
    accept: async () => ({ created: true }),
    settle: async (_id: string, sendId: string, patch: Record<string, unknown>) => void settled.push({ sendId, patch }),
    withdraw: async (_id: string, sendId: string) => void withdrawn.push(sendId),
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
  return {
    send,
    queued,
    settled,
    withdrawn,
    leaveLine: () => {
      leavesLine = true;
    },
    resumed,
    typed,
    stop: (): void => {
      state = 'stopped';
    },
    /** The agent died on a login that has ended; `signIn` is the person signing that login in again. */
    dieOnEndedLogin: (): void => {
      state = 'stopped';
      cause = { kind: 'login_ended' };
      refusesRelaunch = 'the login codex-work has ended; sign it in again';
    },
    signIn: (): void => {
      refusesRelaunch = undefined;
    },
    stopped: (): boolean => state === 'stopped',
    /** The pane can be typed into, and a stop is under way on the ferret's own queue until `done`. */
    beginStop: (): { readonly done: () => void } => {
      ready = true;
      const stopping = Promise.withResolvers<void>();
      ahead = stopping.promise;
      return {
        done: () => {
          state = 'stopped';
          stopping.resolve();
        },
      };
    },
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

  it('should give back a message that waited behind the stop itself, type nothing, and tell the ferret that sent it once', async () => {
    const { send, queued, resumed, typed, beginStop } = world();
    const stopping = beginStop();
    const sending = send.submit(TARGET, {
      sendId: 'behind',
      message: 'behind',
      label: 'action',
      origin: agent(SENDERS[0]!),
      senderSessionId: SENDERS[0],
    });
    await Bun.sleep(20);
    stopping.done();
    await sending.catch(() => undefined);
    await send.deliverer.changed(TARGET);

    should(resumed).deepEqual([]);
    should(typed.get(TARGET) ?? []).deepEqual([]);
    should(queued()[0]).containEql({ id: 'behind', state: 'failed' });
    should(queued()[0]?.failure).match(/the ferret is stopped/u);
    should(typed.get(SENDERS[0]!) ?? []).have.length(1);
    should(typed.get(SENDERS[0]!)?.[0]).match(/target is stopped, and a message never starts it/u);
  });

  it('should hear a message of a person once when it was given back, sent again in vain, and sent again once more', async () => {
    const { send, queued, resumed, typed, beginStop, dieOnEndedLogin, signIn } = world();
    const stopping = beginStop();
    const waited = send
      .submit(TARGET, { sendId: 'm', message: 'and the tests', origin: PERSON })
      .catch(() => undefined);
    await Bun.sleep(20);
    stopping.done();
    await waited;
    // Each press is an ordinary send under the next id (the page works it out from the old one).
    const press = async (sendId: string) =>
      await send.submit(TARGET, { sendId, message: 'and the tests', origin: PERSON }).catch(() => undefined);
    dieOnEndedLogin();
    await press('m-again-1');
    should(queued().map(entry => [entry.id, entry.state])).deepEqual([
      ['m', 'failed'],
      ['m-again-1', 'failed'],
    ]);
    should(resumed).deepEqual([]);
    signIn();
    await press('m-again-2');
    await send.deliverer.changed(TARGET);
    should(resumed.map(entry => entry.text)).deepEqual(['and the tests']);
    should(typed.get(TARGET) ?? []).deepEqual([]);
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

describe('an owner message that starts a stopped ferret', () => {
  it('should stay on its way when its line is left in the box, watched as any typed line, never taken back as not typed', async () => {
    const { send, settled, withdrawn, leaveLine, stop } = world();
    stop();
    leaveLine();
    const sent = await send.submit(TARGET, { sendId: 'owner', message: 'carry on', origin: PERSON });
    should(sent.fate).equal('accepted');
    should(withdrawn).deepEqual([]);
    const row = settled.find(entry => entry.sendId === 'owner')?.patch;
    should({ path: row?.path, matchText: row?.matchText, turn: row?.turn }).deepEqual({
      path: 'turn-file',
      matchText: 'carry on',
      turn: 2,
    });
  });

  it('should keep the path of a start when the line went in', async () => {
    const { send, settled, stop } = world();
    stop();
    await send.submit(TARGET, { sendId: 'owner', message: 'carry on', origin: PERSON });
    const row = settled.find(entry => entry.sendId === 'owner')?.patch ?? {};
    should({ matchText: row.matchText, turn: row.turn }).deepEqual({ matchText: 'carry on', turn: 2 });
    should(Object.hasOwn(row, 'path')).equal(false);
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

describe('a ferret whose agent died on a login that has ended', () => {
  it('should refuse the owner message in one clear sentence while the login is ended, and type it nowhere', async () => {
    const { send, queued, resumed, typed, dieOnEndedLogin } = world();
    dieOnEndedLogin();
    let refusal: unknown;

    await send
      .submit(TARGET, { sendId: 'before', message: 'carry on', origin: PERSON })
      .catch((error: unknown) => (refusal = error));

    should(String(refusal)).containEql('the login codex-work has ended; sign it in again');
    should(queued().map(entry => [entry.id, entry.state])).deepEqual([['before', 'failed']]);
    should(resumed).deepEqual([]);
    should(typed.get(TARGET) ?? []).deepEqual([]);
  });

  it('should start it once with the owner message after the sign-in, and never bring the refused one back', async () => {
    const { send, resumed, typed, dieOnEndedLogin, signIn } = world();
    dieOnEndedLogin();
    await send.submit(TARGET, { sendId: 'before', message: 'too early', origin: PERSON }).catch(() => undefined);

    signIn();
    await send.submit(TARGET, { sendId: 'after', message: 'carry on', origin: PERSON });
    await send.deliverer.changed(TARGET);

    should(resumed).deepEqual([{ from: PERSON, text: 'carry on' }]);
    should(typed.get(TARGET) ?? []).deepEqual([]);
  });

  it('should not start it for a ferret, the Warden or a notice, before or after the sign-in', async () => {
    const { send, resumed, dieOnEndedLogin, signIn } = world();
    dieOnEndedLogin();
    signIn();

    for (const [sendId, flags] of [
      ['ferret', { senderSessionId: SENDERS[0]! }],
      ['warden', { warden: true }],
      ['notice', { notice: true }],
    ] as const)
      await send
        .submit(TARGET, { sendId, message: sendId, origin: agent(SENDERS[0]!), ...flags })
        .catch(() => undefined);

    should(resumed).deepEqual([]);
  });

  it('should type the owner message into a ferret that still lives, whatever its login says, and start nothing', async () => {
    const { send, resumed, typed } = world();

    await send.submit(SENDERS[0]!, { sendId: 'live', message: 'carry on', origin: PERSON });

    should(typed.get(SENDERS[0]!)).deepEqual(['carry on']);
    should(resumed).deepEqual([]);
  });
});
