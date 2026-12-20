import { describe, it } from 'bun:test';
import should from 'should';
import { SHARP_ECHO_MS, SHARP_SETTLE_MS, SharpSettle } from '../../../daemon/worker/sharp-settle.ts';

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
  const clock = { now: 1_000 };
  const timers: Scheduled[] = [];
  const sent: string[] = [];
  /** Each look at what the echo window dropped. */
  const rechecks: { id: string; epoch: number }[] = [];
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
    recheck: (id, epoch) => {
      rechecks.push({ id, epoch });
    },
    now: () => clock.now,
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
  return { settle, clock, epochs, timers, sent, rechecks, takes, live, fire, flush };
}

describe('SharpSettle', () => {
  it('should send one sharp picture after the page has been quiet for the settle time', async () => {
    // Arrange
    const { settle, live, fire, takes, sent, flush } = rig();

    // Act
    settle.arrived('p1');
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
      settle.arrived('p1');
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

    // Act: the page is acted on before the picture is back
    settle.touched('p1');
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
    settle.touched('p1');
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

  it('should not count the frames its own shot causes as changes, but count the first one after them', async () => {
    // Arrange: a picture being taken
    const { settle, clock, live, fire, takes, sent, flush } = rig();
    settle.settling('p1', 1);
    fire(live()[0]);
    await flush();

    // Act: Chrome redraws for the screenshot and reports it, while it is taken and just after
    const during = settle.arrived('p1');
    takes[0]?.resolve('sharp');
    await flush();
    clock.now += SHARP_ECHO_MS - 1;
    const justAfter = settle.arrived('p1');
    clock.now += 2;
    const later = settle.arrived('p1');

    // Assert: the echo is dropped by the caller and cancels nothing; a frame after it is a change
    should([during, justAfter, later]).deepEqual([true, true, false]);
    should(sent).deepEqual(['sharp']);
  });

  it('should take what follows an input for a change even inside the echo window, and not send a picture older than it', async () => {
    // Arrange: a picture just taken
    const { settle, clock, live, fire, takes, sent, flush } = rig();
    settle.settling('p1', 1);
    fire(live()[0]);
    await flush();
    takes[0]?.resolve('sharp');
    await flush();

    // Act: a key is pressed, and a frame arrives a moment after the shot ended
    clock.now += 3;
    settle.touched('p1');
    const reaction = settle.arrived('p1');

    // Assert
    should(reaction).be.false();
    should(sent).deepEqual(['sharp']);
  });

  it('should send nothing when an input came in while the picture was being taken', async () => {
    // Arrange
    const { settle, clock, live, fire, takes, sent, flush } = rig();
    settle.settling('p1', 1);
    fire(live()[0]);
    await flush();

    // Act: the input waits for the shot, then runs; the shot's picture is now older than it
    settle.touched('p1');
    takes[0]?.resolve('old');
    await flush();
    clock.now += 1;

    // Assert: dropped, and what the page shows after the input is a change
    should(sent).deepEqual([]);
    should(settle.arrived('p1')).be.false();
  });

  it('should leave a shown sharp picture alone when the page repeats its last 1x frame, and ask for one that is not shown yet', async () => {
    // Arrange: a sharp picture is on screen
    const { settle, live, fire, takes, flush } = rig();
    settle.settling('p1', 1);
    fire(live()[0]);
    await flush();
    takes[0]?.resolve('sharp');
    await flush();

    // Act: the page repeats its last frame: nothing is waited for
    settle.unchanged('p1', 1);
    const afterRepeat = live().length;
    // A change shows a 1x frame, then the same frame repeats: now a sharp picture is waited for
    settle.settling('p1', 1);
    fire(live()[0]);
    await flush();
    takes[1]?.reject(new Error('withheld'));
    await flush();
    settle.unchanged('p1', 1);

    // Assert
    should(afterRepeat).equal(0);
    should(live()).have.length(1);
  });

  describe('the frames its own shot\u2019s window dropped', () => {
    /** A shot has been taken and sent; `held` frames arrived inside its window. Returns the rig with the look owed. */
    async function shotWithEcho(arrivals: number) {
      const r = rig();
      r.settle.settling('p1', 1);
      r.fire(r.live()[0]);
      await r.flush();
      for (let n = 0; n < arrivals; n += 1) r.settle.arrived('p1');
      r.takes[0]?.resolve('sharp');
      await r.flush();
      return r;
    }

    it('should owe ONE look when the window ends, however many frames it dropped', async () => {
      // Arrange + Act: three frames inside the window (the shot's own redraw and a page's last update)
      const { live, fire, rechecks, clock } = await shotWithEcho(3);

      // Assert: one wait for the rest of the window, then one look
      should(live()).have.length(1);
      should(live()[0]?.milliseconds).equal(SHARP_ECHO_MS);
      clock.now += SHARP_ECHO_MS;
      fire(live()[0]);
      should(rechecks).deepEqual([{ id: 'p1', epoch: 1 }]);
      should(live()).have.length(0);
    });

    it('should owe the look when the only frame the window dropped arrived after the shot had ended', async () => {
      // Arrange: the shot is taken and sent with nothing dropped yet
      const { settle, live, fire, rechecks, clock } = await shotWithEcho(0);
      should(live()).have.length(0);

      // Act: the page's own update lands 3 ms after the shot, inside the window
      clock.now += 3;
      const dropped = settle.arrived('p1');
      should(live()).have.length(1);
      should(live()[0]?.milliseconds).equal(SHARP_ECHO_MS - 3);
      // A second one in the same window does not owe a second look
      settle.arrived('p1');
      clock.now += SHARP_ECHO_MS;
      fire(live()[0]);

      // Assert
      should(dropped).be.true();
      should(live()).have.length(0);
      should(rechecks).deepEqual([{ id: 'p1', epoch: 1 }]);
    });

    it('should owe no look when the window dropped nothing', async () => {
      // Arrange + Act
      const { live, rechecks } = await shotWithEcho(0);

      // Assert
      should(live()).have.length(0);
      should(rechecks).have.length(0);
    });

    it('should wait for the rest of the window when its wait fires early, and look when it is over', async () => {
      // Arrange
      const { live, fire, rechecks, clock } = await shotWithEcho(1);

      // Act: fires 5 ms short of the window
      clock.now += SHARP_ECHO_MS - 5;
      fire(live()[0]);
      const early = rechecks.length;
      should(live()).have.length(1);
      should(live()[0]?.milliseconds).equal(5);
      clock.now += 5;
      fire(live()[0]);

      // Assert
      should(early).equal(0);
      should(rechecks).have.length(1);
    });

    it('should owe no look once a real frame arrived after the window: it is newer than what was dropped', async () => {
      // Arrange
      const { settle, live, fire, rechecks, clock } = await shotWithEcho(1);

      // Act
      clock.now += SHARP_ECHO_MS;
      settle.arrived('p1');
      fire(live()[0]);

      // Assert
      should(live().filter(timer => timer.milliseconds === SHARP_ECHO_MS)).have.length(0);
      should(rechecks).have.length(0);
    });

    it('should owe no look once an input was sent, or the cast ended, or it was replaced', async () => {
      for (const end of ['input', 'stop', 'replaced'] as const) {
        // Arrange
        const { settle, epochs, live, fire, rechecks, clock } = await shotWithEcho(1);

        // Act
        if (end === 'input') settle.touched('p1');
        if (end === 'stop') settle.stop('p1');
        if (end === 'replaced') epochs.set('p1', 2);
        clock.now += SHARP_ECHO_MS;
        fire(live().find(timer => timer.milliseconds === SHARP_ECHO_MS));

        // Assert
        should(rechecks).have.length(0);
      }
    });

    it('should owe no look for a shot that a change overtook, and keep one wait when a second shot ends before it fires', async () => {
      // Arrange: a shot overtaken by an input, with a frame dropped while it ran
      const first = rig();
      first.settle.settling('p1', 1);
      first.fire(first.live()[0]);
      await first.flush();
      first.settle.arrived('p1');
      first.settle.touched('p1');
      first.takes[0]?.resolve('old');
      await first.flush();

      // Assert
      should(first.live()).have.length(0);

      // Arrange: a shot that the guard withheld leaves a look owed; the next shot replaces its wait
      const second = rig();
      second.settle.settling('p1', 1);
      second.fire(second.live()[0]);
      await second.flush();
      second.settle.arrived('p1');
      second.takes[0]?.reject(new Error('withheld'));
      await second.flush();
      second.settle.unchanged('p1', 1);
      second.clock.now += SHARP_ECHO_MS;
      second.fire(second.live().find(timer => timer.milliseconds === SHARP_ECHO_MS));
      second.fire(second.live()[0]);
      await second.flush();
      second.settle.arrived('p1');
      second.takes[1]?.resolve('sharp');
      await second.flush();

      // Assert: exactly one look was owed and made before the second shot, and one is pending for the second
      should(second.rechecks).have.length(1);
      should(second.live().filter(timer => timer.milliseconds === SHARP_ECHO_MS)).have.length(1);
    });
  });
});
