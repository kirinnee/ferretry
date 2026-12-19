import { describe, expect, test } from 'bun:test';
import { GoogleTurns, type GoogleThread, TurnUnavailable } from '../../../daemon/lib/google/turns.ts';
import type { GoogleCall } from '../../../daemon/lib/google/protocol.ts';

/** The turns of Google's transcriber over a fake host thread: one stream at a time, and what a cancel does in each state. */

class FakeThread implements GoogleThread {
  readonly calls: GoogleCall['kind'][] = [];
  /** Calls that never answer until released: a native call that is stuck. */
  stuck = new Set<GoogleCall['kind']>();
  private ended: ((stopped?: string) => void)[] = [];
  async call(request: GoogleCall) {
    this.calls.push(request.kind);
    if (this.stuck.has(request.kind)) return await new Promise<never>(() => undefined);
    switch (request.kind) {
      case 'push':
        return { id: 1, ok: true as const, kind: 'push' as const, words: 'hello' };
      case 'finish':
        return { id: 1, ok: true as const, kind: 'finish' as const, text: 'hello there', decodeMs: 12 };
      case 'reset':
        return { id: 1, ok: true as const, kind: 'reset' as const };
      default:
        throw new Error('not used here');
    }
  }
  async terminate() {
    for (const listener of this.ended) listener();
  }
  onEnd(listener: (stopped?: string) => void) {
    this.ended.push(listener);
  }
}

/** A clock whose timers are fired by the test. */
function clock() {
  const timers: { fn: () => void; live: boolean }[] = [];
  return {
    after: (_delay: never, fn: () => void) => {
      const timer = { fn, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    fire: () => {
      for (const timer of timers.filter(entry => entry.live)) timer.fn();
    },
  };
}

const audio = (seconds: number) => new Float32Array(Math.round(seconds * 16_000));

describe('the turns of one Google transcriber', () => {
  test('a turn pushes audio, answers the words so far, and finishes with the text and the real-time factor', async () => {
    const thread = new FakeThread();
    const turns = new GoogleTurns(thread, clock(), () => undefined);
    const turn = await turns.open();
    expect(await turn.push(audio(0.5))).toBe('hello');
    const done = await turn.finish();
    expect(done).toMatchObject({ text: 'hello there', decodeMs: 12 });
    expect(done.realTimeFactor).toBeCloseTo(12 / 1000 / 0.5, 5);
    expect(thread.calls).toEqual(['push', 'finish']);
  });

  test('turns take the transcriber in turn: the second waits for the first to finish', async () => {
    const turns = new GoogleTurns(new FakeThread(), clock(), () => undefined);
    const first = await turns.open();
    const order: string[] = [];
    const second = turns.open().then(turn => {
      order.push('second opened');
      return turn;
    });
    await Promise.resolve();
    expect(order).toEqual([]);
    await first.finish();
    const turn = await second;
    expect(order).toEqual(['second opened']);
    await turn.finish();
  });

  test("a turn that waits too long for another stream's turn is refused, and does not hold the line", async () => {
    const time = clock();
    const turns = new GoogleTurns(new FakeThread(), time, () => undefined);
    const first = await turns.open();
    const waiting = turns.open();
    time.fire();
    await expect(waiting).rejects.toBeInstanceOf(TurnUnavailable);
    await first.finish();
    const later = await turns.open(); // nobody is still queued for a turn that gave up
    await later.finish();
  });

  test('V-B38 RED→GREEN: a cancel with a call in flight ENDS the host, so the next turn does not wait for a call that never returns', async () => {
    const thread = new FakeThread();
    thread.stuck.add('finish');
    let abandoned = 0;
    const turns = new GoogleTurns(thread, clock(), () => {
      abandoned += 1;
    });
    const stuck = await turns.open();
    const finishing = stuck.finish();
    finishing.catch(() => undefined);
    await Promise.resolve();
    stuck.cancel();
    expect(abandoned).toBe(1);
    // The line is not held: the next turn is answered at once (refused: this host is ended) without anything having come back.
    const next = await Promise.race([
      turns.open().catch((error: unknown) => error),
      new Promise<'waited'>(resolve => setTimeout(() => resolve('waited'), 20)),
    ]);
    expect(next).toBeInstanceOf(TurnUnavailable);
  });

  test('a cancel between calls only flushes the transcriber: the host is kept', async () => {
    const thread = new FakeThread();
    let abandoned = 0;
    const turns = new GoogleTurns(thread, clock(), () => {
      abandoned += 1;
    });
    const turn = await turns.open();
    await turn.push(audio(0.2));
    turn.cancel();
    await Promise.resolve();
    expect(abandoned).toBe(0);
    expect(thread.calls).toEqual(['push', 'reset']);
    await expect(turn.push(audio(0.2))).rejects.toBeInstanceOf(TurnUnavailable);
  });

  test('a cancelled or finished turn can be cancelled again without effect', async () => {
    const thread = new FakeThread();
    const turns = new GoogleTurns(thread, clock(), () => undefined);
    const turn = await turns.open();
    await turn.finish();
    turn.cancel();
    expect(thread.calls).toEqual(['finish']);
  });
});

describe('a host whose flush failed is never leased to the next chat', () => {
  test('a finish that throws ends the host (once) and still frees the line', async () => {
    const thread = new FakeThread();
    thread.call = async () => {
      throw new Error('the flush failed');
    };
    let abandoned = 0;
    const turns = new GoogleTurns(thread, clock(), () => {
      abandoned += 1;
    });
    const turn = await turns.open();
    await expect(turn.finish()).rejects.toThrow('the flush failed');
    expect(abandoned).toBe(1);
    turn.cancel();
    expect(abandoned).toBe(1);
    // The ended host leases nothing more: the engine loads a new one (and a new scheduler) at its next use.
    await expect(turns.open()).rejects.toBeInstanceOf(TurnUnavailable);
  });

  test('V-U2-r5 RED→GREEN: a cancel in the microtask after a failed finish reply still ends the host, so the next chat never sees the old words', async () => {
    const thread = new FakeThread();
    const answer = thread.call.bind(thread);
    thread.call = async request => {
      if (request.kind !== 'finish') return await answer(request);
      thread.calls.push(request.kind);
      throw new Error('the flush failed');
    };
    let abandoned = 0;
    const turns = new GoogleTurns(thread, clock(), () => {
      abandoned += 1;
    });
    const turn = await turns.open();
    const finishing = turn.finish();
    // The call has failed and its flight count is back to zero, but the finish has not yet seen the failure.
    queueMicrotask(() => turn.cancel());
    await expect(finishing).rejects.toThrow('the flush failed');
    expect(abandoned).toBe(1);
    await expect(turns.open()).rejects.toBeInstanceOf(TurnUnavailable);
    expect(thread.calls).toEqual(['finish', 'reset']);
  });

  test('a cancel whose reset fails ends the host, and the next chat waits for the reset to have answered, then is refused', async () => {
    const thread = new FakeThread();
    let fail: (error: Error) => void = () => undefined;
    thread.call = async request => {
      if (request.kind !== 'reset') return { id: 1, ok: true as const, kind: 'push' as const, words: 'x' };
      return await new Promise<never>((_resolve, reject) => {
        fail = reject;
      });
    };
    let abandoned = 0;
    const turns = new GoogleTurns(thread, clock(), () => {
      abandoned += 1;
    });
    const first = await turns.open();
    await first.push(audio(0.2));
    first.cancel();
    let opened = false;
    const second = turns.open().then(
      turn => {
        opened = true;
        return turn;
      },
      (error: unknown) => error,
    );
    await Bun.sleep(5);
    expect(opened).toBe(false); // the transcriber is still being flushed
    fail(new Error('the reset failed'));
    expect(await second).toBeInstanceOf(TurnUnavailable); // never leased the host whose flush failed
    expect(opened).toBe(false);
    expect(abandoned).toBe(1);
  });
});

describe('V-U2-r2 RED→GREEN: a chat already queued for the line is never handed a host that is being ended', () => {
  /** Two chats on one host: the second is queued (it asked while the first was open) and holds this scheduler. */
  async function queued(thread: FakeThread) {
    let abandoned = 0;
    const turns = new GoogleTurns(thread, clock(), () => {
      abandoned += 1;
    });
    const first = await turns.open();
    const second = turns.open();
    const outcome = second.then(
      turn => ({ turn }),
      (error: unknown) => ({ error }),
    );
    await Promise.resolve();
    return { turns, first, outcome, abandoned: () => abandoned };
  }

  test('a finish that throws refuses the queued chat, which never runs a call on the old host', async () => {
    const thread = new FakeThread();
    thread.call = async request => {
      thread.calls.push(request.kind);
      throw new Error('the flush failed');
    };
    const { first, outcome, abandoned } = await queued(thread);
    await expect(first.finish()).rejects.toThrow('the flush failed');
    expect(abandoned()).toBe(1);
    expect(await outcome).toMatchObject({ error: expect.any(TurnUnavailable) });
    expect(thread.calls).toEqual(['finish']);
  });

  test('a finish cancelled while its call is in flight refuses the queued chat', async () => {
    const thread = new FakeThread();
    thread.stuck.add('finish');
    const { first, outcome, abandoned } = await queued(thread);
    const finishing = first.finish();
    finishing.catch(() => undefined);
    await Promise.resolve();
    first.cancel();
    expect(abandoned()).toBe(1);
    expect(await outcome).toMatchObject({ error: expect.any(TurnUnavailable) });
    expect(thread.calls).toEqual(['finish']);
  });

  test('a cancel whose reset fails refuses the queued chat', async () => {
    const thread = new FakeThread();
    thread.call = async request => {
      thread.calls.push(request.kind);
      throw new Error('the reset failed');
    };
    const { first, outcome, abandoned } = await queued(thread);
    first.cancel();
    expect(await outcome).toMatchObject({ error: expect.any(TurnUnavailable) });
    expect(abandoned()).toBe(1);
    expect(thread.calls).toEqual(['reset']);
  });

  test('a chat that asks after the host was ended is refused too, and a queued chat that had given up is not counted twice', async () => {
    const time = clock();
    const thread = new FakeThread();
    thread.stuck.add('finish');
    const turns = new GoogleTurns(thread, time, () => undefined);
    const first = await turns.open();
    const late = turns.open();
    time.fire();
    await expect(late).rejects.toBeInstanceOf(TurnUnavailable);
    first.finish().catch(() => undefined);
    await Promise.resolve();
    first.cancel();
    await expect(turns.open()).rejects.toBeInstanceOf(TurnUnavailable);
  });
});

describe('a host that answers the wrong thing', () => {
  test('a finish answered with another kind of reply is a failed turn, said in words, and frees the line', async () => {
    const thread = new FakeThread();
    thread.call = async () => ({ id: 1, ok: true as const, kind: 'push' as const, words: 'hello' });
    const turns = new GoogleTurns(thread, clock(), () => undefined);
    const turn = await turns.open();
    await expect(turn.finish()).rejects.toThrow('answered something else');
    // The failed turn ended its host and kept nothing of the line: whoever asks next is refused, and the engine starts a new host.
    await expect(turns.open()).rejects.toBeInstanceOf(TurnUnavailable);
  });
});

describe('V-U2-r3 RED→GREEN: a successful hand-off never leaves the line free for a third chat to take', () => {
  test('three concurrent chats across successful finishes never hold the transcriber at once, and each keeps its own words', async () => {
    const thread = new FakeThread();
    const turns = new GoogleTurns(thread, clock(), () => undefined);
    let holders = 0;
    let most = 0;
    const chat = async (): Promise<void> => {
      const turn = await turns.open();
      holders += 1;
      most = Math.max(most, holders);
      await turn.push(audio(0.1));
      await Promise.resolve();
      holders -= 1;
      await turn.finish();
    };
    await Promise.all([chat(), chat(), chat()]);
    expect(most).toBe(1);
    // every open was served by exactly one lease: push, then finish, for each of the three chats
    expect(thread.calls).toEqual(['push', 'finish', 'push', 'finish', 'push', 'finish']);
  });

  test('a third opener arriving right after a successful hand-off queues behind the waiter instead of overlapping it', async () => {
    const turns = new GoogleTurns(new FakeThread(), clock(), () => undefined);
    const first = await turns.open();
    const order: string[] = [];
    const second = turns.open().then(turn => (order.push('second'), turn));
    await Promise.resolve();
    await first.finish();
    // the line was just released: a third chat that asks now, before the waiter has resumed, must find it already leased
    const third = turns.open().then(turn => (order.push('third'), turn));
    const opened = await second;
    await Promise.resolve();
    expect(order).toEqual(['second']);
    await opened.finish();
    await (await third).finish();
    expect(order).toEqual(['second', 'third']);
  });

  test('a lease handed over in the instant the wait ran out is used by that caller, never orphaned', async () => {
    const time = clock();
    const turns = new GoogleTurns(new FakeThread(), time, () => undefined);
    const first = await turns.open();
    const waiting = turns.open();
    await Promise.resolve();
    time.fire();
    // the release lands before the timed-out waiter has resumed: the line was already leased to it
    (turns as unknown as { release: (turn: unknown) => void }).release(first);
    const turn = await waiting;
    await turn.finish();
    await (await turns.open()).finish(); // the line is free again afterwards
  });
});
