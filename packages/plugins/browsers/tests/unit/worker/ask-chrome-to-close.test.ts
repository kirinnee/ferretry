import { describe, it } from 'bun:test';
import should from 'should';
import { ASK_CHROME_TO_CLOSE_MS, askChromeToClose } from '../../../daemon/worker/ask-chrome-to-close.ts';

/** A hand clock: a timer runs only when the test says time went by. */
function handClock() {
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  let now = 0;
  return {
    after: (ms: number, run: () => void) => {
      const timer = { at: now + ms, run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    advance: (ms: number) => {
      now += ms;
      for (const timer of timers) {
        if (!timer.live || timer.at > now) continue;
        timer.live = false;
        timer.run();
      }
    },
    live: () => timers.filter(timer => timer.live).length,
  };
}

/** A Chrome whose end the test controls: what it was asked, who listens, and when it is over. */
function chromeThatEnds() {
  const asked: string[] = [];
  const listeners = new Set<() => void>();
  let connected = true;
  return {
    asked,
    over: () => {
      connected = false;
    },
    listeners,
    chrome: {
      isConnected: () => connected,
      send: async () => void asked.push('Browser.close'),
      onGone: (done: () => void) => {
        listeners.add(done);
        return () => listeners.delete(done);
      },
    },
    end: () => {
      for (const listener of [...listeners]) listener();
    },
  };
}

describe('asking Chrome to close itself', () => {
  it('should ask Chrome to close and finish the moment Chrome is gone, leaving no timer and no listener behind', async () => {
    const clock = handClock();
    const world = chromeThatEnds();
    const asking = askChromeToClose(world.chrome, clock.after);
    await Promise.resolve();
    should(world.asked).eql(['Browser.close']);
    world.end();

    should(await asking).equal('gone');
    should(clock.live()).equal(0);
    should(world.listeners.size).equal(0);
  });

  it('should stop at the bound and say nothing came when Chrome never answers and never ends, and leave nothing behind', async () => {
    const clock = handClock();
    const world = chromeThatEnds();
    let settled: string | undefined;
    const asking = askChromeToClose(world.chrome, clock.after).then(answer => (settled = answer));
    await Promise.resolve();
    clock.advance(ASK_CHROME_TO_CLOSE_MS - 1);
    await Promise.resolve();
    should(settled).equal(undefined);
    clock.advance(1);
    await asking;

    should(settled).equal('unanswered');
    should(clock.live()).equal(0);
    should(world.listeners.size).equal(0);
  });

  it('should finish at once, ask nothing and start no timer for a Chrome that is already gone (it sent its end before anyone listened)', async () => {
    const clock = handClock();
    const world = chromeThatEnds();
    world.over();

    should(await askChromeToClose(world.chrome, clock.after)).equal('gone');
    should(world.asked).eql([]);
    should(clock.live()).equal(0);
    should(world.listeners.size).equal(0);
  });

  it('should treat a Chrome whose connection is already over, or that cannot be asked, as unanswered at the bound and never throw', async () => {
    const clock = handClock();
    const asking = askChromeToClose(
      {
        isConnected: () => true,
        send: async () => {
          throw new Error('the connection is closed');
        },
        onGone: () => () => undefined,
      },
      clock.after,
      500,
    );
    await Promise.resolve();
    clock.advance(500);

    should(await asking).equal('unanswered');
  });

  it('should survive an ask that throws before it returns a promise', async () => {
    const clock = handClock();
    const asking = askChromeToClose(
      {
        isConnected: () => true,
        send: () => {
          throw new Error('not connected');
        },
        onGone: () => () => undefined,
      },
      clock.after,
      100,
    );
    await Promise.resolve();
    clock.advance(100);

    should(await asking).equal('unanswered');
  });
});
