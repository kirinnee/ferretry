import { describe, expect, it } from 'bun:test';
import {
  createUndoHold,
  type HeldAnswer,
  type Returned,
  type SendOutcome,
  UNDO_WINDOW_MS,
} from '../../../app/features/deck/undo-hold.ts';

/** A clock the test moves by hand. */
const clock = () => {
  let now = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  let next = 0;
  return {
    set: (run: () => void, ms: number) => {
      timers.set(++next, { at: now + ms, run });
      return next;
    },
    clear: (handle: unknown) => void timers.delete(handle as number),
    advance: (ms: number) => {
      now += ms;
      for (const [id, timer] of [...timers])
        if (timer.at <= now) {
          timers.delete(id);
          timer.run();
        }
    },
  };
};

const answer = (outcome: (stored: () => void) => Promise<SendOutcome>) => {
  const log = { sent: 0, returned: [] as Returned[], settled: 0 };
  const held: HeldAnswer = {
    sentence: 'Sent: Home server',
    send: stored => {
      log.sent += 1;
      return outcome(stored);
    },
    restore: returned => void log.returned.push(returned),
    settled: () => {
      log.settled += 1;
    },
  };
  return { held, log };
};
const ok = (stored: () => void) => {
  stored();
  return Promise.resolve<SendOutcome>('sent');
};

describe('the undo window', () => {
  it('sends nothing while it is open, and exactly once when it ends', async () => {
    const time = clock();
    const hold = createUndoHold(time);
    const { held, log } = answer(ok);
    hold.hold(held);
    expect(hold.waiting()).toBe('Sent: Home server');
    time.advance(UNDO_WINDOW_MS - 1);
    expect(log.sent).toBe(0);
    time.advance(1);
    await hold.flush();
    time.advance(60_000);
    expect(log.sent).toBe(1);
    expect(log.settled).toBe(1);
    expect(hold.waiting()).toBeUndefined();
  });
  it('Undo sends none and gives the card back', async () => {
    const time = clock();
    const hold = createUndoHold(time);
    const { held, log } = answer(ok);
    hold.hold(held);
    expect(hold.undo()).toBe(true);
    time.advance(60_000);
    await hold.flush();
    expect(log.sent).toBe(0);
    expect(log.returned).toEqual([{ why: 'undo' }]);
    expect(hold.undo()).toBe(false);
  });
  it('X, a hidden tab and a second flush send the waiting one once', async () => {
    const hold = createUndoHold(clock());
    const { held, log } = answer(ok);
    hold.hold(held);
    await Promise.all([hold.flush(), hold.flush()]);
    await hold.flush();
    expect(log.sent).toBe(1);
  });
  it('the next answer sends the waiting one at once', async () => {
    const hold = createUndoHold(clock());
    const first = answer(ok);
    const second = answer(ok);
    hold.hold(first.held);
    hold.hold(second.held);
    expect(first.log.sent).toBe(1);
    expect(second.log.sent).toBe(0);
    await hold.flush();
    expect(second.log.sent).toBe(1);
  });
  it('a refusal brings the item back with the machine’s words, never retried', async () => {
    const hold = createUndoHold(clock());
    const { held, log } = answer(() => Promise.reject(new Error('The ask changed.')));
    hold.hold(held);
    await hold.flush();
    await hold.flush();
    expect(log.sent).toBe(1);
    expect(log.returned).toEqual([{ why: 'refused', message: 'The ask changed.' }]);
    expect(log.settled).toBe(0);
  });
  it('an answer nobody knows arrived comes back as maybe', async () => {
    const hold = createUndoHold(clock());
    const { held, log } = answer(() => Promise.resolve<SendOutcome>('maybe'));
    hold.hold(held);
    await hold.flush();
    expect(log.returned).toEqual([{ why: 'maybe' }]);
  });
  it('tells listeners when something starts or stops waiting', () => {
    const hold = createUndoHold(clock());
    let told = 0;
    const off = hold.subscribe(() => {
      told += 1;
    });
    hold.hold(answer(ok).held);
    hold.undo();
    off();
    hold.hold(answer(ok).held);
    expect(told).toBe(2);
  });
});

describe('leaving', () => {
  it('waits only until the device has the answer, never for a machine that does not answer', async () => {
    const hold = createUndoHold(clock());
    // Offline: stored on the device, the machine never answers.
    const { held } = answer(stored => {
      stored();
      return new Promise<SendOutcome>(() => undefined);
    });
    hold.hold(held);
    expect(await hold.leave(5_000)).toBe('done');
  });
  it('waits for a reply that has no outbox, at most the time given, then says it may not have arrived', async () => {
    const time = clock();
    const hold = createUndoHold(time);
    const { held } = answer(() => new Promise<SendOutcome>(() => undefined));
    hold.hold(held);
    const left = hold.leave(5_000);
    time.advance(5_000);
    expect(await left).toBe('late');
  });
  it('is done at once when the reply settles', async () => {
    const hold = createUndoHold(clock());
    const { held } = answer(() => Promise.resolve<SendOutcome>('sent'));
    hold.hold(held);
    expect(await hold.leave(5_000)).toBe('done');
  });
  it('waits for EVERY answer in flight, not only the newest', async () => {
    const hold = createUndoHold(clock());
    let release: (() => void) | undefined;
    const slow = answer(stored => {
      release = stored;
      return new Promise<SendOutcome>(() => undefined);
    });
    const fast = answer(ok);
    hold.hold(slow.held);
    hold.hold(fast.held);
    let finished = false;
    void hold.leave(60_000).then(() => {
      finished = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(finished).toBe(false);
    release?.();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(finished).toBe(true);
  });
});
