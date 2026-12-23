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

const answer = (outcome: () => Promise<SendOutcome>) => {
  const log = { sent: 0, returned: [] as Returned[], settled: 0 };
  const held: HeldAnswer = {
    sentence: 'Sent: Home server',
    send: () => {
      log.sent += 1;
      return outcome();
    },
    restore: returned => void log.returned.push(returned),
    settled: () => log.settled++,
  };
  return { held, log };
};
const ok = () => Promise.resolve<SendOutcome>('sent');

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
  it('Undo sends none and gives the card and its words back', async () => {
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
    const off = hold.subscribe(() => told++);
    hold.hold(answer(ok).held);
    hold.undo();
    off();
    hold.hold(answer(ok).held);
    expect(told).toBe(2);
  });
});
