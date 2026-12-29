import { describe, it } from 'bun:test';
import type { Page } from 'playwright-core';
import should from 'should';
import { CastRearm } from '../../../daemon/worker/cast-rearm.ts';

/**
 * A withheld frame on a still page is asked for again, as ordinary work on the page's queue: cancelled when a frame goes out or
 * the viewer leaves, judged for staleness INSIDE the queue, bounded, and one ask at a time.
 */

const PAGE = { isClosed: () => false } as unknown as Page;

interface Scheduled {
  readonly work: () => void;
  readonly milliseconds: number;
  cleared: boolean;
}

/** `restartMoves`: a restart stops the cast first, which moves its epoch, as the worker's own does. */
function rig({ restartMoves = false, pace = 0 }: { readonly restartMoves?: boolean; readonly pace?: number } = {}) {
  const epochs = new Map<string, number>([['p1', 1]]);
  const timers: Scheduled[] = [];
  const restarts: string[] = [];
  const usedUp: string[] = [];
  /** The page's queue: one chain per page, in order, as the worker's own. */
  const queues = new Map<string, Promise<unknown>>();
  const order: string[] = [];
  const rearm = new CastRearm({
    restart: async (_page, id) => {
      order.push('restart');
      restarts.push(id);
      if (restartMoves) epochs.set(id, (epochs.get(id) ?? 0) + 1);
    },
    epoch: id => epochs.get(id),
    pace: () => pace,
    usedUp: id => usedUp.push(id),
    queue: (id, work) => {
      const next = (queues.get(id) ?? Promise.resolve()).then(work);
      queues.set(
        id,
        next.catch(() => undefined),
      );
      return next;
    },
    timers: {
      set: (work, milliseconds) => {
        const timer: Scheduled = { work, milliseconds, cleared: false };
        timers.push(timer);
        return timer;
      },
      clear: timer => {
        (timer as Scheduled).cleared = true;
      },
    },
  });
  /** Fires every timer that has not been cleared, then lets the queue drain. */
  const fire = async (): Promise<void> => {
    for (const timer of timers.splice(0)) if (!timer.cleared) timer.work();
    await Promise.all([...queues.values()]);
    await Bun.sleep(0);
  };
  return { rearm, epochs, timers, restarts, usedUp, queues, order, fire };
}

describe('asking a cast for a fresh frame after the guard withheld one', () => {
  it('should restart the cast once the wait is over', async () => {
    const { rearm, restarts, fire } = rig();

    rearm.withheld(PAGE, 'p1', 1);
    await fire();

    should(restarts).deepEqual(['p1']);
  });

  it('should wait two paces and a margin for a cast paced slowly, and never less than it always waited', () => {
    // A page that moves at 5 a second sends its next good frame after 200 ms: the first ask waits for 450
    const slow = rig({ pace: 200 });
    slow.rearm.withheld(PAGE, 'p1', 1);
    should(slow.timers.map(timer => timer.milliseconds)).deepEqual([450]);
    // The ordinary pace of 66 ms is under the 250 it always waited, and so is no pace at all
    const ordinary = rig({ pace: 66 });
    ordinary.rearm.withheld(PAGE, 'p1', 1);
    should(ordinary.timers.map(timer => timer.milliseconds)).deepEqual([250]);
    const none = rig();
    none.rearm.withheld(PAGE, 'p1', 1);
    should(none.timers.map(timer => timer.milliseconds)).deepEqual([250]);
  });

  it('should not restart a cast whose pending ask was cancelled by a frame going out or the viewer leaving', async () => {
    const { rearm, restarts, timers, fire } = rig();

    rearm.withheld(PAGE, 'p1', 1);
    rearm.settled('p1');

    should(timers.every(timer => timer.cleared)).be.true();
    await fire();
    should(restarts).be.empty();
  });

  it('should not restart a cast that was stopped after the ask was queued', async () => {
    // Arrange: the timer has fired and the restart is waiting behind a stop on the same page's queue.
    const { rearm, epochs, queues, restarts, timers } = rig();
    let release: () => void = () => undefined;
    queues.set(
      'p1',
      new Promise<void>(resolve => {
        release = resolve;
      }),
    );
    rearm.withheld(PAGE, 'p1', 1);
    timers.splice(0)[0]?.work();

    // Act: the last viewer stops (the epoch moves) before the queue reaches the restart.
    epochs.set('p1', 2);
    release();
    await Promise.all([...queues.values()]);

    // Assert: judged inside the queue, so nothing is left running.
    should(restarts).be.empty();
  });

  it('should not restart a cast a delivered frame already settled, even when the ask is already queued', async () => {
    const { rearm, queues, restarts, timers } = rig();
    let release: () => void = () => undefined;
    queues.set(
      'p1',
      new Promise<void>(resolve => {
        release = resolve;
      }),
    );
    rearm.withheld(PAGE, 'p1', 1);
    timers.splice(0)[0]?.work();

    rearm.settled('p1');
    release();
    await Promise.all([...queues.values()]);

    should(restarts).be.empty();
  });

  it('should run the restart after a resize already on the page’s queue, so there is one listener', async () => {
    // Arrange: a resize is mid-flight on the queue; it restarts the cast itself, which moves the epoch.
    const { rearm, epochs, queues, order, restarts, timers } = rig();
    let release: () => void = () => undefined;
    queues.set(
      'p1',
      new Promise<void>(resolve => {
        release = resolve;
      }),
    );
    rearm.withheld(PAGE, 'p1', 1);
    timers.splice(0)[0]?.work();

    // Act: the resize finishes first (its restart moved the epoch), then the queued ask is judged.
    order.push('resize');
    epochs.set('p1', 2);
    release();
    await Promise.all([...queues.values()]);

    // Assert: the stale ask did not start a second cast on top of the resize's.
    should(order).deepEqual(['resize']);
    should(restarts).be.empty();
  });

  it('should keep one ask pending per page, and grow the wait with each', async () => {
    const { rearm, timers, fire } = rig();

    rearm.withheld(PAGE, 'p1', 1);
    rearm.withheld(PAGE, 'p1', 1);
    should(timers).have.length(1);
    should(timers[0]?.milliseconds).equal(250);

    await fire();
    rearm.withheld(PAGE, 'p1', 1);
    should(timers[0]?.milliseconds).equal(500);
  });

  it('should say so after a few withheld frames in a row, ask seldom from then on, end, and start again once one goes out', async () => {
    const { rearm, restarts, usedUp, timers, fire } = rig();

    for (let ask = 0; ask < 45; ask += 1) {
      // Said once, when the eighth ask brought nothing, and not before.
      should(usedUp).have.length(ask > 8 ? 1 : 0);
      rearm.withheld(PAGE, 'p1', 1);
      if (ask >= 8) should(timers.map(timer => timer.milliseconds)).eql(ask < 38 ? [10_000] : []);
      await fire();
    }
    should(restarts).have.length(38);
    should(timers).be.empty();

    rearm.settled('p1');
    rearm.withheld(PAGE, 'p1', 1);
    should(timers.map(timer => timer.milliseconds)).eql([250]);
    await fire();
    should(restarts).have.length(39);
  });

  for (const replacement of ['resize', 'viewer join']) {
    it(`should ask again for a ${replacement}'s cast whose first frame was withheld while the old cast's ask was pending`, async () => {
      // Arrange: the old cast's frame was withheld and its ask is pending.
      const { rearm, epochs, restarts, fire } = rig({ restartMoves: true });
      rearm.withheld(PAGE, 'p1', 1);

      // Act: the replacement restarts the cast from outside (the epoch moves), and its own first frame is withheld too.
      epochs.set('p1', 2);
      rearm.withheld(PAGE, 'p1', 2);
      await fire();

      // Assert: the replacement's ask restarts the cast; the old cast's ask could only judge itself stale and stop there.
      should(restarts).deepEqual(['p1']);
      rearm.withheld(PAGE, 'p1', 3);
      await fire();
      should(restarts).deepEqual(['p1', 'p1']);
    });
  }

  it('should bound the asks of a cast across the casts its own restarts start, and bound a replacement afresh', async () => {
    const { rearm, epochs, restarts, timers, fire } = rig({ restartMoves: true });

    for (let ask = 0; ask < 45; ask += 1) {
      rearm.withheld(PAGE, 'p1', epochs.get('p1') ?? 0);
      await fire();
    }
    should(restarts).have.length(38);
    should(timers).be.empty();

    // A resize replaced the cast: its withheld frame is asked for again, with a fresh bound.
    epochs.set('p1', (epochs.get('p1') ?? 0) + 1);
    rearm.withheld(PAGE, 'p1', epochs.get('p1') ?? 0);
    await fire();
    should(restarts).have.length(39);
  });

  it('should ignore a withheld frame of a cast that was already replaced', async () => {
    const { rearm, epochs, restarts, timers, fire } = rig();
    epochs.set('p1', 2);

    rearm.withheld(PAGE, 'p1', 1);
    await fire();

    should(timers).be.empty();
    should(restarts).be.empty();
  });

  it('should not restart a page that has been closed', async () => {
    const { rearm, restarts, fire } = rig();

    rearm.withheld({ isClosed: () => true } as unknown as Page, 'p1', 1);
    await fire();

    should(restarts).be.empty();
  });
});
