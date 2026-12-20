import { describe, it } from 'bun:test';
import should from 'should';
import { SHARP_SETTLE_MS, SharpSettle } from '../../../daemon/worker/sharp-settle.ts';

/**
 * A page that stops moving gets one sharp picture; one that keeps moving never does. A picture is never older than a frame already
 * sent, and every wait belongs to one cast.
 */

interface Scheduled {
  readonly work: () => void;
  readonly milliseconds: number;
  cleared: boolean;
}

function rig() {
  const epochs = new Map<string, number>([['p1', 1]]);
  const timers: Scheduled[] = [];
  const sent: string[] = [];
  /** Each picture being taken, resolved or refused by the test when it likes. */
  const takes: { resolve: (pixels: string) => void; reject: (reason: Error) => void }[] = [];
  const settle = new SharpSettle({
    epoch: id => epochs.get(id),
    take: () =>
      new Promise<string>((resolve, reject) => {
        takes.push({ resolve, reject });
      }),
    send: (_id, pixels) => {
      sent.push(pixels);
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
  /** The waits still pending: not cleared, not yet fired. */
  const live = () => timers.filter(timer => !timer.cleared);
  const fire = (timer: Scheduled | undefined) => {
    if (timer === undefined) return;
    timer.work();
    timer.cleared = true;
  };
  const flush = async () => await new Promise(resolve => setTimeout(resolve, 0));
  return { settle, epochs, timers, sent, takes, live, fire, flush };
}

describe('SharpSettle', () => {
  it('should send one sharp picture after the page has been quiet for the settle time', async () => {
    // Arrange
    const { settle, live, fire, takes, sent, flush } = rig();

    // Act
    settle.moved('p1');
    settle.settling('p1', 1);
    should(live()).have.length(1);
    should(live()[0]?.milliseconds).equal(SHARP_SETTLE_MS);
    fire(live()[0]);
    await flush();
    takes[0]?.resolve('sharp');
    await flush();

    // Assert
    should(sent).deepEqual(['sharp']);
  });

  it('should never send one while the page keeps moving: each event cancels the wait and each frame starts it afresh', () => {
    // Arrange
    const { settle, live, timers } = rig();

    // Act: a moving page, many events and many frames
    for (let step = 0; step < 20; step += 1) {
      settle.moved('p1');
      settle.settling('p1', 1);
    }

    // Assert: only the last wait is pending, and nothing was taken
    should(timers).have.length(20);
    should(live()).have.length(1);
  });

  it('should drop a picture when a change arrived while it was being taken', async () => {
    // Arrange
    const { settle, live, fire, takes, sent, flush } = rig();
    settle.settling('p1', 1);
    fire(live()[0]);
    await flush();

    // Act: the page moves before the picture is back
    settle.moved('p1');
    takes[0]?.resolve('old sharp');
    await flush();

    // Assert: never a sharp picture after a newer one
    should(sent).deepEqual([]);
  });

  it('should drop a picture of a cast that was replaced, and one of a page that closed', async () => {
    // Arrange
    const { settle, epochs, live, fire, takes, sent, flush } = rig();
    settle.settling('p1', 1);
    fire(live()[0]);
    await flush();

    // Act: the cast is replaced (a resize), then the same for a closed page
    epochs.set('p1', 2);
    takes[0]?.resolve('old cast');
    await flush();
    settle.settling('p1', 2);
    fire(live()[0]);
    await flush();
    settle.stop('p1');
    takes[1]?.resolve('closed');
    await flush();

    // Assert
    should(sent).deepEqual([]);
  });

  it('should do nothing when the wait fires for a cast that is no longer the page\u2019s', async () => {
    // Arrange
    const { settle, epochs, live, fire, takes, flush } = rig();
    settle.settling('p1', 1);
    epochs.set('p1', 2);

    // Act
    fire(live()[0]);
    await flush();

    // Assert
    should(takes).have.length(0);
  });

  it('should cancel the wait when the cast ends, and forget a page it never knew', () => {
    // Arrange
    const { settle, live } = rig();
    settle.settling('p1', 1);

    // Act
    settle.stop('p1');
    settle.stop('never-seen');

    // Assert
    should(live()).have.length(0);
  });

  it('should keep the 1x frame and take no second picture while one is being taken, asking again when it is done', async () => {
    // Arrange
    const { settle, live, fire, takes, sent, flush } = rig();
    settle.settling('p1', 1);
    fire(live()[0]);
    await flush();

    // Act: a frame goes out and its wait fires while the first picture is still being taken
    settle.moved('p1');
    settle.settling('p1', 1);
    fire(live()[0]);
    await flush();
    should(takes).have.length(1);
    takes[0]?.resolve('stale');
    await flush();
    fire(live()[0]);
    await flush();
    takes[1]?.resolve('fresh');
    await flush();

    // Assert
    should(sent).deepEqual(['fresh']);
  });

  it('should leave the 1x frame in place when the guard withholds the picture', async () => {
    // Arrange
    const { settle, live, fire, takes, sent, flush } = rig();
    settle.settling('p1', 1);
    fire(live()[0]);
    await flush();

    // Act
    takes[0]?.reject(new Error('withheld'));
    await flush();

    // Assert: nothing was sent, and a later quiet moment can take one
    should(sent).deepEqual([]);
    settle.settling('p1', 1);
    fire(live()[0]);
    await flush();
    should(takes).have.length(2);
  });
});
