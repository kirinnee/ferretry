import type { Instant } from '@ferretry/std';
import { describe, it } from 'bun:test';
import should from 'should';
import { foldQueue, parseSessionId, type QueueEvent, type SessionQueueStore } from '../../../contract/index.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import { sendRoutes } from '../../../daemon/mailbox-api.ts';
import { oneSendAtATime } from '../../../daemon/send-serial.ts';
import { answerOf } from '../../support/mount-call.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';

const ID = parseSessionId('session-1');
const T0 = Date.UTC(2026, 10, 16, 18, 0, 0);
const AGENT = { kind: 'agent' } as never;

/** The REAL send half over a queue store that is slow to answer, so two concurrent sends really interleave. */
function world(
  hold?: { started: () => void; release: Promise<void> },
  /** The ferret's terminal is slow to open: a send has arrived, and nothing of it is kept yet. */
  opening?: { started: () => void; release: Promise<void> },
) {
  const log: QueueEvent[] = [];
  const typed: string[] = [];
  let seconds = 0;
  const clock = { now: () => new Date(T0 + seconds++ * 1_000).toISOString() as Instant };
  const tick = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 5));
  const store: SessionQueueStore = {
    messages: async () => {
      await tick();
      return foldQueue(log);
    },
    append: async (_id, event) => {
      await tick();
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
    harness: async () => {
      if (opening !== undefined) {
        opening.started();
        await opening.release;
      }
      return harness;
    },
  };
  const harness = {
    observe: async () => ({ ok: true, value: { alive: true, dead: false, promptReady: true, activeWork: false } }),
    deliver: async ({ text }: { text: string }) => {
      // A delivery that is held: the first send of an id is still on its way to the pane when the second arrives.
      if (hold !== undefined && typed.length === 0) {
        hold.started();
        await hold.release;
      }
      typed.push(text);
      return { ok: true, value: { typed: true } };
    },
    queue: async () => ({ ok: true, value: undefined }),
  };
  const rows: { sendId: string; fate: string }[] = [];
  const ledger = {
    list: async () => {
      await tick();
      return rows;
    },
    accept: async (_ferret: string, row: { sendId: string }) => {
      const seen = rows.some(entry => entry.sendId === row.sendId);
      await tick(); // the real ledger reads, then writes: another send can slip in between
      if (seen) return { created: false };
      rows.push({ sendId: row.sendId, fate: 'accepted' });
      return { created: true };
    },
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
  const queued = (): number => typed.length;
  return { send, typed, queued, queue, ledger };
}

/** A gate a row opens by hand, and the moment something stands before it. */
const gate = () => {
  let started = (): void => undefined;
  const begun = new Promise<void>(resolve => {
    started = resolve;
  });
  let open = (): void => undefined;
  const release = new Promise<void>(resolve => {
    open = resolve;
  });
  return { held: { started: () => started(), release }, begun, open: () => open() };
};

describe('a cancel or an edit of a message that is on its way in', () => {
  const MESSAGE = '/v1/ferrets/:ferretId/queue/:messageId';
  const at = (id: string) => ({ params: { ferretId: ID, messageId: id } });
  const statusOf = async (call: Promise<{ readonly status: number }>): Promise<number> =>
    await call.then(
      answer => answer.status,
      (error: unknown) => (error as { readonly status: number }).status,
    );
  /** The routes over the real send half; `sleep` is the longest a change waits for a send that is on its way in. */
  const routed = (
    opening: ReturnType<typeof gate>,
    sleep: () => Promise<void> = async () => await new Promise(() => undefined),
  ) => {
    const { send, queue, ledger, typed } = world(undefined, opening.held);
    const routes = sendRoutes({ send, queue, ledger, kernel: { clock: { sleep } } } as never, undefined);
    const post = (id: string) =>
      answerOf(routes, 'POST', '/v1/ferrets/:ferretId/send', {
        params: { ferretId: ID },
        headers: { 'x-fy-request-id': id },
        body: { message: 'old words' },
      });
    return { routes, typed, post };
  };

  it('should not say "not found" while the send of that id still opens the terminal: it answers once that is over', async () => {
    for (const [method, body] of [
      ['DELETE', undefined],
      ['PATCH', { text: 'new words' }],
    ] as const) {
      const opening = gate();
      const { routes, typed, post } = routed(opening);
      const sent = post('m-1');
      await opening.begun;
      let answered = false;
      const change = statusOf(
        answerOf(routes, method, MESSAGE, { ...at('m-1'), ...(body === undefined ? {} : { body }) }),
      ).finally(() => {
        answered = true;
      });
      await new Promise(resolve => setTimeout(resolve, 40));
      should(answered).equal(false);
      should(typed).deepEqual([]);

      opening.open();
      await sent;
      should(await change).equal(409);
      should(typed).deepEqual(['old words']);
    }
  });

  it('should say "not found" at once for an id nobody sent, while another send is on its way in', async () => {
    const opening = gate();
    const { routes, post } = routed(opening);
    const sent = post('m-1');
    await opening.begun;
    should(await statusOf(answerOf(routes, 'DELETE', MESSAGE, at('m-2')))).equal(404);
    opening.open();
    await sent;
  });

  it('should ask to come back when the send does not get in, never "not found"', async () => {
    const opening = gate();
    const { routes, post } = routed(opening, async () => undefined);
    const sent = post('m-1');
    await opening.begun;
    should(await statusOf(answerOf(routes, 'DELETE', MESSAGE, at('m-1')))).equal(503);
    opening.open();
    await sent;
  });
});

describe('a send is serialized per sendId', () => {
  it('should keep ONE message when two sends with one sendId run at the same time', async () => {
    const { send, queued } = world();
    const request = { sendId: 'same-id', message: 'ship it', origin: AGENT };

    await Promise.all([send.submit(ID, request), send.submit(ID, request)]);

    should(queued()).equal(1);
  });

  it('should answer the repeat of an id that is still being typed only after the first, and type it once', async () => {
    let started = (): void => undefined;
    const begun = new Promise<void>(resolve => {
      started = resolve;
    });
    let release = (): void => undefined;
    const open = new Promise<void>(resolve => {
      release = resolve;
    });
    const { send, typed } = world({ started, release: open });
    const request = { sendId: 'same-id', message: 'ship it', origin: AGENT };

    const first = send.submit(ID, request);
    await begun;
    // The first is inside the pane's delivery (nothing typed yet); the page gave up on it and sends the same id again.
    let secondDone = false;
    const second = send.submit(ID, request).then(answer => {
      secondDone = true;
      return answer;
    });
    await new Promise(resolve => setTimeout(resolve, 30));
    should(secondDone).equal(false);
    should(typed.length).equal(0);

    release();
    const [one, two] = await Promise.all([first, second]);

    should(typed).deepEqual(['[automatic message · from Ferretry (Delivery) · not typed by the owner] ship it']);
    should(two).have.property('sendId', 'same-id');
    should(one).have.property('sendId', 'same-id');
  });

  it('should not make two different sendIds wait on each other', async () => {
    const { send, queued } = world();

    await Promise.all([
      send.submit(ID, { sendId: 'same-id', message: 'ship it', origin: AGENT }),
      send.submit(ID, { sendId: 'other-id', message: 'two', origin: AGENT }),
    ]);

    should(queued()).equal(2);
  });
});

describe('oneSendAtATime', () => {
  const gate = () => {
    let open: () => void = () => undefined;
    const opened = new Promise<void>(resolve => (open = resolve));
    return { open, opened };
  };

  it('should run two sends with one sendId one after the other, never inside the send path together', async () => {
    let inside = 0;
    let most = 0;
    const g = gate();
    const send = oneSendAtATime(async (_ferret: string, _request: { sendId: string }) => {
      inside++;
      most = Math.max(most, inside);
      await g.opened;
      inside--;
      return 'done';
    });

    const both = Promise.all([send('f', { sendId: 'a' }), send('f', { sendId: 'a' })]);
    await new Promise(resolve => setTimeout(resolve, 10));
    should(inside).equal(1);
    g.open();
    await both;

    should(most).equal(1);
  });

  it('should let different ids and different ferrets go at once', async () => {
    let inside = 0;
    let most = 0;
    const g = gate();
    const send = oneSendAtATime(async (_ferret: string, _request: { sendId: string }) => {
      inside++;
      most = Math.max(most, inside);
      await g.opened;
      inside--;
    });

    const all = Promise.all([send('f', { sendId: 'a' }), send('f', { sendId: 'b' }), send('g', { sendId: 'a' })]);
    await new Promise(resolve => setTimeout(resolve, 10));
    g.open();
    await all;

    should(most).equal(3);
  });

  it('should run the next send of an id after a send that threw, and forget the id when it is idle', async () => {
    let calls = 0;
    const send = oneSendAtATime(async (_ferret: string, _request: { sendId: string }) => {
      calls++;
      if (calls === 1) throw new Error('refused');
      return 'ok';
    });

    const first = send('f', { sendId: 'a' }).catch((error: Error) => error.message);
    const second = send('f', { sendId: 'a' });

    should(await first).equal('refused');
    should(await second).equal('ok');
  });
});
