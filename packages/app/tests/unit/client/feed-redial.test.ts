/**
 * The live event feed is the machine's "Online": it must come back by itself after the link did, instead of waiting for a
 * request that happens to open a new session (a quiet page, a 4 s offline blip, "Offline" for ever). It is dialled again
 * after a growing capped wait, at once when the device says its link changed, never two at a time, never for a refused or
 * stopped client, and a machine that stays down is asked on the cap, not in a burst.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { RESTING_PAGES_FEATURE } from '@ferretry/kernel/contract';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import { installManualClock, type ManualClock } from '../../../src/testing/manual-clock.ts';
import type { RawEvent } from '../../../src/client/transport.ts';
import { CORE, FakeTransport, inventoryOf, json } from './fixtures.ts';

let clock: ManualClock;
/** The page clock moves one millisecond at a time with a real turn of the event loop between, so every answer the timers release settles. */
const wait = async (ms: number): Promise<void> => {
  for (let spent = 0; spent < ms; spent += 1) {
    clock.advance(1);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
};
const until = async (condition: () => boolean, what: string, limit = 1_000): Promise<void> => {
  for (let spent = 0; !condition(); spent += 1) {
    if (spent > limit) throw new Error(`waited ${limit} ms of page time for ${what}`);
    await wait(1);
  }
};

/** A transport that keeps EVERY dial's callbacks and says which dials are still open (not cancelled). */
class Dials extends FakeTransport {
  readonly closes: ((reason: string, code?: number) => void)[] = [];
  readonly opens: (() => void)[] = [];
  readonly cancelled: boolean[] = [];
  override events(
    listener: (event: RawEvent) => void,
    onClose?: (reason: string, code?: number) => void,
    onOpen?: () => void,
  ): () => void {
    const index = this.closes.length;
    this.closes.push((reason, code) => {
      this.cancelled[index] = true;
      onClose?.(reason, code);
    });
    this.opens.push(onOpen ?? (() => undefined));
    this.cancelled.push(false);
    const cancel = super.events(listener, onClose, onOpen);
    return () => {
      this.cancelled[index] = true;
      cancel();
    };
  }
  /** Dials made and not cancelled: how many feeds this client holds. */
  held(): number {
    return this.cancelled.filter(done => !done).length;
  }
}

const machine = () =>
  new Dials(request =>
    request.path === '/v1/health' ? json({ protocol: 1, version: '5.0.0' }) : json(inventoryOf(CORE)),
  );

const started = async (transport: Dials, options: Partial<ConstructorParameters<typeof DaemonClient>[0]> = {}) => {
  const client = new DaemonClient({ transport, surfaces: CORE, random: () => 0.99, ...options });
  await client.start();
  await until(() => transport.closes.length === 1, 'the first feed dial');
  transport.opens[0]?.();
  expect(client.feedLive).toBe(true);
  return client;
};

/**
 * The waits the client asked the runtime for. The steps used below are under the jitter floor, so a wait is EXACTLY its
 * step, and a test names the schedule without reading a clock.
 */
const asked: number[] = [];
beforeEach(() => {
  asked.length = 0;
  clock = installManualClock();
  const clockSetTimeout = globalThis.setTimeout;
  const spy = (handler: () => void, ms?: number): ReturnType<typeof setTimeout> => {
    if (typeof ms === 'number') asked.push(ms);
    return clockSetTimeout(handler, ms);
  };
  globalThis.setTimeout = spy as unknown as typeof setTimeout;
});
afterEach(() => clock.restore());

describe('whether the daemon tells all that a resting page reads', () => {
  test('is what its health answer lists, and is asked again after the feed was away: another build may have come back', async () => {
    const health = { protocol: 1, version: '5.0.0' };
    let features: readonly string[] | undefined = [RESTING_PAGES_FEATURE];
    let healthReads = 0;
    const transport = new Dials(request => {
      if (request.path !== '/v1/health') return json(inventoryOf(CORE));
      healthReads += 1;
      return json(features === undefined ? health : { ...health, features });
    });
    const client = await started(transport, { feedRedialMs: [30] });
    const feed = client.forPackage('ferrets').feed;
    await until(() => feed?.tellsAll?.() === true, 'the first health answer');
    expect(healthReads).toBe(1);

    // An older daemon of the same version comes back.
    features = undefined;
    transport.closes[0]?.('dropped');
    await until(() => transport.closes.length === 2, 'the second dial');
    transport.opens[1]?.();
    expect(feed?.isLive()).toBe(true);
    expect(feed?.tellsAll?.()).toBe(false);
    await until(() => healthReads === 2, 'the health read after the return');
    await wait(5);
    expect(feed?.tellsAll?.()).toBe(false);

    // And this one again.
    features = ['another.1', RESTING_PAGES_FEATURE];
    transport.closes[1]?.('dropped');
    await until(() => transport.closes.length === 3, 'the third dial');
    transport.opens[2]?.();
    await until(() => feed?.tellsAll?.() === true, 'the third health answer');
    expect(healthReads).toBe(3);
    client.stop();
  });
});

describe('a feed that closed is dialled again by itself', () => {
  test('after the first step, and it is live again once it opens (red on base: it stayed down for good)', async () => {
    const transport = machine();
    const client = await started(transport, { feedRedialMs: [30] });
    transport.closes[0]?.('dropped');
    expect(client.feedLive).toBe(false);
    await until(() => transport.closes.length === 2, 'the second dial');
    transport.opens[1]?.();
    expect(client.feedLive).toBe(true);
    client.stop();
  });

  test('the wait grows by step and stops growing at the last one (a hot loop is impossible)', async () => {
    const transport = machine();
    const client = await started(transport, { feedRedialMs: [21, 43, 87] });
    // A machine that is really down: every dial closes the moment it is made.
    for (let dial = 1; dial <= 5; dial += 1) {
      transport.closes[dial - 1]?.('refused');
      await until(() => transport.closes.length === dial + 1, `dial ${dial + 1}`);
    }
    expect(asked.filter(ms => [21, 43, 87].includes(ms))).toEqual([21, 43, 87, 87, 87]);
    client.stop();
  });

  test('a feed that opens starts the steps over', async () => {
    const transport = machine();
    const client = await started(transport, { feedRedialMs: [21, 43] });
    transport.closes[0]?.('dropped');
    await until(() => transport.closes.length === 2, 'the second dial');
    transport.closes[1]?.('dropped'); // a second failure in a row: the next wait is the long one
    await until(() => transport.closes.length === 3, 'the third dial');
    transport.opens[2]?.();
    transport.closes[2]?.('dropped'); // after an open the wait is the SHORT step again
    await until(() => transport.closes.length === 4, 'the fourth dial');
    expect(asked.filter(ms => ms === 21 || ms === 43)).toEqual([21, 43, 21]);
    client.stop();
  });

  test('a dial that neither opens nor closes (half-open on a throttled link) is given up and dialled again', async () => {
    const transport = machine();
    const client = await started(transport, { feedRedialMs: [10], feedOpenDeadlineMs: 40 });
    transport.closes[0]?.('dropped');
    await until(() => transport.closes.length === 2, 'the second dial');
    await until(() => transport.closes.length === 3, 'the dial after the deadline', 2_000);
    expect(transport.cancelled[1]).toBe(true); // the silent dial was ended, not left to pile up
    transport.opens[2]?.();
    expect(client.feedLive).toBe(true);
    client.stop();
  });

  test('never two feeds at a time, however many signals arrive', async () => {
    const transport = machine();
    const client = await started(transport, {
      feedRedialMs: [10],
      now: (() => {
        let t = 0;
        return () => (t += 5_000);
      })(),
    });
    transport.closes[0]?.('dropped');
    await until(() => transport.closes.length === 2, 'the redial');
    for (let signal = 0; signal < 6; signal += 1) {
      client.retryNow();
      expect(transport.held()).toBe(1);
    }
    client.stop();
  });

  test('a close from a feed this client already cancelled changes nothing about the feed that replaced it', async () => {
    const transport = machine();
    const client = await started(transport, {
      feedRedialMs: [10],
      now: (() => {
        let t = 0;
        return () => (t += 5_000);
      })(),
    });
    transport.closes[0]?.('dropped');
    await until(() => transport.closes.length === 2, 'the redial');
    client.retryNow(); // replaces dial 2 with dial 3
    expect(transport.closes.length).toBe(3);
    transport.opens[2]?.();
    expect(client.feedLive).toBe(true);
    transport.closes[1]?.('late close of the cancelled dial'); // arrives after the replacement is live
    transport.opens[1]?.();
    expect(client.feedLive).toBe(true);
    await wait(40);
    expect(transport.closes.length).toBe(3);
    client.stop();
  });
});

describe('when the device says its link changed', () => {
  test('a feed that is down is dialled NOW, not after the step (retryNow)', async () => {
    const transport = machine();
    const client = await started(transport, { feedRedialMs: [60_000] });
    transport.closes[0]?.('dropped');
    await wait(30);
    expect(transport.closes.length).toBe(1);
    client.retryNow();
    expect(transport.closes.length).toBe(2);
    client.stop();
  });

  test('a dial still in flight is replaced, because it may be half-open on the old link', async () => {
    const transport = machine();
    let now = 0;
    const client = await started(transport, { feedRedialMs: [10], now: () => now });
    transport.closes[0]?.('dropped');
    await until(() => transport.closes.length === 2, 'the redial');
    now += 5_000; // the dial has been waiting a while
    client.retryNow();
    expect(transport.closes.length).toBe(3);
    expect(transport.cancelled[1]).toBe(true);
    client.stop();
  });

  test('two signals in one second are one dial (online, then the page coming back)', async () => {
    const transport = machine();
    let now = 0;
    const client = await started(transport, { feedRedialMs: [10], now: () => now });
    transport.closes[0]?.('dropped');
    await until(() => transport.closes.length === 2, 'the redial');
    now += 300;
    client.retryNow();
    client.retryNow();
    expect(transport.closes.length).toBe(2);
    client.stop();
  });

  test('a live feed is left alone', async () => {
    const transport = machine();
    const client = await started(transport, { feedRedialMs: [10] });
    client.retryNow();
    client.retryNow();
    await wait(40);
    expect(transport.closes.length).toBe(1);
    client.stop();
  });
});

describe('a feed that must not be dialled again', () => {
  test('a device the daemon removed (4403) is never redialled, by a timer or by a signal', async () => {
    const transport = machine();
    const client = await started(transport, { feedRedialMs: [10] });
    transport.closes[0]?.('removed', 4403);
    await wait(60);
    client.retryNow();
    expect(transport.closes.length).toBe(1);
    client.stop();
  });

  test('stop() (dispose, sign-out, unpair) cancels the pending dial and the one in flight', async () => {
    const transport = machine();
    const client = await started(transport, { feedRedialMs: [30] });
    transport.closes[0]?.('dropped');
    client.stop(); // a timer is pending
    await wait(80);
    expect(transport.closes.length).toBe(1);
    client.retryNow();
    expect(transport.closes.length).toBe(1);

    const open = machine();
    const second = await started(open, { feedRedialMs: [10], feedOpenDeadlineMs: 40 });
    open.closes[0]?.('dropped');
    await until(() => open.closes.length === 2, 'the dial in flight');
    second.stop(); // a dial and its deadline are pending
    await wait(120);
    expect(open.closes.length).toBe(2);
    expect(open.held()).toBe(0);
  });

  test('an empty list of steps never dials by itself', async () => {
    const transport = machine();
    const client = await started(transport, { feedRedialMs: [] });
    transport.closes[0]?.('dropped');
    await wait(60);
    expect(transport.closes.length).toBe(1);
    client.stop();
  });
});
