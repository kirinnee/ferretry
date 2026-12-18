import type { Instant } from '@ferretry/std';
import { describe, it } from 'bun:test';
import should from 'should';
import {
  foldQueue,
  KeyedSerialExecutor,
  parseSessionId,
  type QueueEvent,
  type SessionQueueStore,
} from '../../../contract/index.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import { sendApi } from '../../../daemon/mailbox-api.ts';
import { type SendLaps, SLOW_SEND_MS, sendTiming } from '../../../daemon/send-timing.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';

const ID = parseSessionId('session-1');
const OWNER = { kind: 'owner' } as never;
const SECRET_WORDS = 'the words of this very private message';

type Line = { event: string; fields: Record<string, string | number | boolean> | undefined };

/** A promise settled from outside: how a test holds a step open, and learns that it was reached, without a sleep. */
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => {
    release = resolve;
  });
  return { promise, release };
}

/**
 * The REAL send half and port over a fake ledger/transform whose steps can be made slow, and a log that is kept.
 * Time is a VIRTUAL clock the test owns: a "slow" step advances it by exactly its stated milliseconds and nothing else
 * does, so no wall-clock reading (and no loaded CI runner) can add a millisecond to a lap.
 */
function world(
  slow: {
    accept?: number;
    transform?: number;
    kept?: number;
    /** Each transform call in turn: how long it takes and whether it fails (the overlap case). */
    transforms?: { ms: number; fail?: boolean; hold?: Promise<void> }[];
    /** A log sink that throws for this event only. */
    throwOn?: string;
  } = {},
) {
  let virtualMs = 0;
  const advance = (ms: number): void => {
    virtualMs += ms;
  };
  const transformEntered = deferred();
  const log: QueueEvent[] = [];
  const lines: Line[] = [];
  const wait = async (ms: number | undefined): Promise<void> => {
    if (ms !== undefined) advance(ms);
    await Promise.resolve();
  };
  const clock = { now: () => new Date(virtualMs).toISOString() as Instant };
  const store: SessionQueueStore = {
    messages: async () => foldQueue(log),
    append: async (_id, event) => {
      log.push(event);
    },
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
      deliver: async () => ({ ok: true, value: { typed: true } }),
      queue: async () => ({ ok: true, value: undefined }),
    }),
  };
  const rows: { sendId: string; fate: string }[] = [];
  const ledger = {
    list: async () => {
      await wait(slow.kept);
      return rows;
    },
    accept: async (_ferret: string, row: { sendId: string }) => {
      await wait(slow.accept);
      rows.push({ sendId: row.sendId, fate: 'accepted' });
      return { created: true };
    },
    settle: async () => undefined,
    withdraw: async () => undefined,
    revise: async () => undefined,
  };
  let minted = 0;
  let transformCalls = 0;
  const kernel = {
    clock: { now: clock.now, nowMs: () => virtualMs, after: () => () => undefined },
    log: {
      info: (event: string, fields?: Line['fields']) => {
        if (event === slow.throwOn) throw new Error('log sink is down');
        lines.push({ event, fields });
      },
      warn: () => undefined,
      error: () => undefined,
    },
    ids: { mint: () => `minted-${++minted}` },
    redaction: { read: (text: string) => text },
  };
  const send = buildSendHalf({
    kernel,
    ferrets,
    gate: { send: true, interrupt: true },
    transformMessage: async ({ text }: { text: string }) => {
      const call = slow.transforms?.[transformCalls++];
      transformEntered.release();
      if (call?.hold !== undefined) await call.hold;
      await wait(call?.ms ?? slow.transform);
      if (call?.fail === true) throw new Error('transform refused');
      return { ok: true, value: { text } };
    },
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
  const api = sendApi({ kernel: kernel as never, send, queue, ledger: ledger as never });
  const go = async (sendId: string) => await api.send(ID, OWNER, { sendId, message: SECRET_WORDS } as never);
  const timing = (): Line[] => lines.filter(line => line.event === 'send.timing');
  return { go, timing, lines, advance, transformEntered };
}

describe('a slow send says where its time went', () => {
  it('should log nothing for a fast send', async () => {
    const { go, timing } = world();

    await go('fast-1');

    should(timing()).have.length(0);
  });

  it('should log each step in whole ms, with the ferret and send ids, when the ledger is slow', async () => {
    const { go, timing } = world({ accept: SLOW_SEND_MS + 50 });

    await go('slow-1');

    const [line] = timing();
    should(timing()).have.length(1);
    const fields = line!.fields!;
    should(fields.ferret).equal(ID);
    should(fields.sendId).equal('slow-1');
    for (const key of ['totalMs', 'keptSendMs', 'attachmentsMs', 'transformMs', 'bindMs', 'queueMs', 'acceptMs'])
      should(Number.isInteger(fields[key])).equal(true, key);
    should(fields.acceptMs as number).be.aboveOrEqual(SLOW_SEND_MS);
    should(fields.totalMs as number).be.aboveOrEqual(fields.acceptMs as number);
  });

  it('should name the slow transform and the slow kept-send read', async () => {
    const { go, timing } = world({ transform: SLOW_SEND_MS + 50, kept: 5 });

    await go('slow-2');

    const fields = timing()[0]!.fields!;
    should(fields.transformMs as number).be.aboveOrEqual(SLOW_SEND_MS);
    should(fields.keptSendMs as number).be.below(SLOW_SEND_MS);
  });

  it('should carry the lane wait of a send that typed', async () => {
    const { go, timing } = world({ accept: SLOW_SEND_MS + 50 });

    await go('lane-1');

    const fields = timing()[0]!.fields!;
    // Nothing held the lane, so it waited exactly no time and there is nobody to name.
    should(fields.laneWaitMs).equal(0);
    should(fields.laneBehind).equal(undefined);
  });

  it('should carry no message text in any log line', async () => {
    const { go, lines } = world({ accept: SLOW_SEND_MS + 50 });

    await go('slow-3');

    should(JSON.stringify(lines)).not.containEql('private message');
  });

  it("should keep a send's laps when a retry with the same id overlaps it and fails", async () => {
    const hold = deferred();
    const { go, timing, transformEntered } = world({
      transforms: [
        { ms: SLOW_SEND_MS + 50, hold: hold.promise },
        { ms: 0, fail: true },
      ],
      accept: 20,
    });

    const first = go('same-1');
    await transformEntered.promise;
    const second = await go('same-1');
    hold.release();
    const firstResult = await first;

    should(second.ok).equal(false);
    should(firstResult.ok).equal(true);
    // The retry that failed in transform logs nothing slow of its own; the first send's line keeps every lap.
    const lines = timing();
    should(lines).have.length(1);
    const fields = lines[0]!.fields!;
    for (const key of ['bindMs', 'queueMs', 'acceptMs', 'laneWaitMs'])
      should(Number.isInteger(fields[key])).equal(true, key);
    should(fields.acceptMs as number).be.aboveOrEqual(20);
  });

  it('should answer a send exactly as before when the log sink throws for the timing line', async () => {
    const { go, timing } = world({ accept: SLOW_SEND_MS + 50, throwOn: 'send.timing' });

    const result = await go('throw-1');

    should(result.ok).equal(true);
    should(timing()).have.length(0);
  });
});

describe('the lane wait is read off the injected clock', () => {
  /** A lane whose time is a number the test moves, and a submit that takes the lane the way the send half does. */
  const setup = () => {
    let now = 0;
    const timing = sendTiming({ nowMs: () => now }, new KeyedSerialExecutor());
    const submit = timing.registered(
      async (ferret: string, request: { sendId: string; timing: SendLaps; run: () => Promise<void> }) =>
        await timing.onLane(ferret, request.sendId, 'send', request.run),
    );
    return {
      submit,
      advance: (ms: number) => {
        now += ms;
      },
    };
  };

  it('should wait no time and name nobody when nothing held the lane', async () => {
    const { submit, advance } = setup();
    const laps: SendLaps = {};

    await submit('f', { sendId: 'alone', timing: laps, run: async () => advance(500) });

    should(laps).eql({ laneWaitMs: 0 });
  });

  it('should wait exactly as long as the clock moved, and name the holder, for a send queued behind it', async () => {
    const { submit, advance } = setup();
    const held = deferred();
    const entered = deferred();
    const laps: SendLaps = {};

    const first = submit('f', {
      sendId: 'first',
      timing: {},
      run: async () => {
        entered.release();
        await held.promise;
      },
    });
    await entered.promise;
    // `from` is read synchronously as this send reaches the lane, so the clock moves after it is waiting.
    const second = submit('f', { sendId: 'second', timing: laps, run: async () => undefined });
    advance(40);
    held.release();
    await Promise.all([first, second]);

    should(laps).eql({ laneWaitMs: 40, laneBehind: 'send' });
  });

  it('should name `other` when the lane was busy but nobody named is holding it', async () => {
    const laps: SendLaps = {};
    const lane = new KeyedSerialExecutor();
    let now = 0;
    const timing = sendTiming({ nowMs: () => now }, lane);
    const held = deferred();
    const taken = lane.run('f', async () => await held.promise);

    const waiting = timing.registered(
      async (ferret: string, request: { sendId: string; timing: SendLaps }) =>
        await timing.onLane(ferret, request.sendId, 'send', async () => undefined),
    )('f', { sendId: 'behind-a-stranger', timing: laps });
    now += 7;
    held.release();
    await Promise.all([taken, waiting]);

    should(laps).eql({ laneWaitMs: 7, laneBehind: 'other' });
  });
});
