/**
 * PR 11 of the perf lane: the device's link class (clean / A / B), read from the median round trip and the slow-link
 * mode, and what each class buys (s03 §3.4). The deadline is read by the bootstrap reads and the machine-read default;
 * a call the daemon may hold longer is never bounded by it.
 */
import { describe, expect, test } from 'bun:test';
import { publishLinkMode } from '@ferretry/plugin-connections/contract';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import {
  CLASS_A_RTT_MS,
  CLASS_B_RTT_MS,
  classOfLink,
  LINK_BUDGETS,
  LINK_CLASS_RECHECK_MS,
  linkClassReader,
  type LinkReading,
  readLinkPort,
} from '../../../src/client/link-class.ts';
import { withDeadline } from '../../../src/client/machine-deadline.ts';
import { FY_REQUEST_ID_HEADER } from '../../../src/client/request-id.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from './fixtures.ts';

describe('the class of a link', () => {
  test('is clean from a measured fast round trip with no slow mode', () => {
    expect(classOfLink({ saver: false, medianRttMs: 40 })).toBe('clean');
  });

  test('is A with no round trip yet (a cold open reads patiently, 30 s, until a ping has come back)', () => {
    expect(classOfLink({ saver: false, medianRttMs: undefined })).toBe('A');
    expect(LINK_BUDGETS[classOfLink({ saver: false, medianRttMs: undefined })].deadlineMs).toBe(30_000);
  });

  test('is A from a 600 ms median or the slow-link mode, and B from a 1,300 ms median', () => {
    expect(classOfLink({ saver: false, medianRttMs: CLASS_A_RTT_MS })).toBe('A');
    expect(classOfLink({ saver: false, medianRttMs: 800 })).toBe('A'); // rig profile A
    expect(classOfLink({ saver: true, medianRttMs: undefined })).toBe('A');
    expect(classOfLink({ saver: true, medianRttMs: 50 })).toBe('A');
    expect(classOfLink({ saver: false, medianRttMs: CLASS_B_RTT_MS })).toBe('B');
    expect(classOfLink({ saver: true, medianRttMs: 2_000 })).toBe('B'); // rig profile B
  });

  test('the budgets are the s03 table: deadline 10/30/60 s, rows 50/25/10, in flight 8/4/2', () => {
    expect(Object.values(LINK_BUDGETS).map(budget => budget.deadlineMs)).toEqual([10_000, 30_000, 60_000]);
    expect(Object.values(LINK_BUDGETS).map(budget => budget.rowsPerPage)).toEqual([50, 25, 10]);
    expect(Object.values(LINK_BUDGETS).map(budget => budget.inFlight)).toEqual([8, 4, 2]);
  });
});

describe('the reader holds a class for 30 s', () => {
  const setup = (first: LinkReading) => {
    let reading = first;
    let at = 1_000;
    const read = linkClassReader(
      () => reading,
      () => at,
    );
    return {
      read,
      set: (next: LinkReading) => (reading = next),
      advance: (ms: number) => (at += ms),
    };
  };

  test('a worse round trip is not believed until 30 s have passed', () => {
    const link = setup({ saver: false, medianRttMs: 50 });
    expect(link.read()).toBe('clean');
    link.set({ saver: false, medianRttMs: 2_000 });
    link.advance(LINK_CLASS_RECHECK_MS - 1);
    expect(link.read()).toBe('clean');
    link.advance(1);
    expect(link.read()).toBe('B');
  });

  test('the slow-link mode flipping is believed at once (the person’s own switch)', () => {
    const link = setup({ saver: false, medianRttMs: 50 });
    expect(link.read()).toBe('clean');
    link.set({ saver: true, medianRttMs: 50 });
    expect(link.read()).toBe('A');
  });

  test('no round trip yet reads A', () => {
    const link = setup({ saver: false, medianRttMs: undefined });
    expect(link.read()).toBe('A');
  });

  test('an unmeasured reading is never held: a 2,000 ms median 5 s later reads B at once', () => {
    const link = setup({ saver: false, medianRttMs: undefined });
    expect(link.read()).toBe('A');
    link.set({ saver: false, medianRttMs: 2_000 });
    link.advance(5_000);
    expect(link.read()).toBe('B');
  });

  test('a fast round trip 5 s after the unmeasured open reads clean at once', () => {
    const link = setup({ saver: false, medianRttMs: undefined });
    expect(link.read()).toBe('A');
    link.set({ saver: false, medianRttMs: 40 });
    link.advance(5_000);
    expect(link.read()).toBe('clean');
  });

  test('a clock that went backwards reads again rather than holding for ever', () => {
    const link = setup({ saver: false, medianRttMs: 50 });
    expect(link.read()).toBe('clean');
    link.set({ saver: false, medianRttMs: 2_000 });
    link.advance(-5_000);
    expect(link.read()).toBe('B');
  });
});

describe('the device port is what the class reads', () => {
  test('mode and median round trip come through the contract port', () => {
    const withdraw = publishLinkMode({
      linkMode: () => 'saver',
      medianRttMs: () => 900,
      subscribe: () => () => undefined,
    });
    try {
      expect(readLinkPort()).toEqual({ saver: true, medianRttMs: 900 });
    } finally {
      withdraw();
    }
    expect(readLinkPort()).toEqual({ saver: false, medianRttMs: undefined });
  });

  test('a port with no round trip (an older publisher) reads as none, never as zero', () => {
    const withdraw = publishLinkMode({ linkMode: () => 'normal', subscribe: () => () => undefined });
    try {
      expect(readLinkPort().medianRttMs).toBeUndefined();
    } finally {
      withdraw();
    }
  });
});

/**
 * The delays of every `setTimeout` made WHILE `work` runs, which may only await microtasks: `work` is handed `turn`, a
 * bounded run of microtask turns that ends once `done(timers)` holds. No macrotask runs in between, so each timer seen was
 * set by the code under test. (A real wait also saw the timers another file left running in the same process.)
 */
async function timersOf(
  work: (turn: (done: (timers: readonly number[]) => boolean) => Promise<void>) => Promise<void>,
): Promise<readonly number[]> {
  const timers: number[] = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
    if (typeof ms === 'number') timers.push(ms);
    return realSetTimeout(run, ms, ...rest);
  }) as typeof setTimeout;
  try {
    await work(async done => {
      for (let turns = 0; turns < 200 && !done(timers); turns += 1) await Promise.resolve();
      for (let extra = 0; extra < 20; extra += 1) await Promise.resolve(); // and a few more, for a timer set just after
    });
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  return timers;
}

describe('the deadline follows the class', () => {
  const hung = () =>
    new FakeTransport(
      request =>
        new Promise((_, reject) => {
          request.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );

  test('the machine read default is the class deadline: 60 s on B, 10 s on a clean link (red on base: 20 s)', async () => {
    const delays: number[] = [];
    const schedule = (_run: () => void, delay: number) => {
      delays.push(delay);
      return () => undefined;
    };
    const withdraw = publishLinkMode({
      linkMode: () => 'saver',
      medianRttMs: () => 2_000,
      subscribe: () => () => undefined,
    });
    try {
      await withDeadline(Promise.resolve(1), undefined, schedule);
    } finally {
      withdraw();
    }
    const withdrawClean = publishLinkMode({
      linkMode: () => 'normal',
      medianRttMs: () => 40,
      subscribe: () => () => undefined,
    });
    try {
      await withDeadline(Promise.resolve(1), undefined, schedule);
    } finally {
      withdrawClean();
    }
    await withDeadline(Promise.resolve(1), 5_000, schedule);
    expect(delays).toEqual([60_000, 10_000, 5_000]);
  });

  test('a bootstrap read of class B is not given up at the clean deadline (red on base: boolean saver)', async () => {
    const client = new DaemonClient({
      transport: hung(),
      surfaces: CORE,
      rereadAfterMs: [],
      linkClass: () => 'B',
    });
    let timers: readonly number[] = [];
    try {
      timers = await timersOf(async turn => {
        void client.start();
        await turn(seen => seen.includes(LINK_BUDGETS.B.deadlineMs));
      });
    } finally {
      client.stop();
    }
    expect(timers).toContain(LINK_BUDGETS.B.deadlineMs);
    expect(timers).not.toContain(LINK_BUDGETS.clean.deadlineMs);
  });
});

describe('a call the daemon may hold is not bounded by the class deadline', () => {
  const sends = surface('sends', { routes: ['POST /v1/sends'] });

  test('a send held past the clean deadline is asked once, under one request id, with no deadline timer of ours', async () => {
    let release: (() => void) | undefined;
    const transport = new FakeTransport(request => {
      if (request.path === '/v1/plugins') return json(inventoryOf([...CORE, sends]));
      if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
      return new Promise(resolve => {
        release = () => resolve(json({ queued: true }, 202));
      });
    });
    const client = new DaemonClient({ transport, surfaces: [...CORE, sends], linkClass: () => 'clean' });
    await client.start();

    let answer: unknown;
    try {
      let sent: Promise<unknown> = Promise.resolve();
      const timers = await timersOf(async turn => {
        sent = client.forPackage('sends').call('POST /v1/sends', {
          body: { text: 'hi' },
          headers: { [FY_REQUEST_ID_HEADER]: 'send-1' },
        });
        await turn(() => release !== undefined); // the send reached the transport and is held there
      });
      expect(release).toBeDefined();
      expect(timers).not.toContain(LINK_BUDGETS.clean.deadlineMs); // nothing of ours would give up at 10 s
      release?.();
      answer = await sent;
    } finally {
      client.stop();
    }
    expect(answer).toEqual({ queued: true });
    const posts = transport.requests.filter(request => request.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]?.headers?.[FY_REQUEST_ID_HEADER]).toBe('send-1'); // the id the outbox would retry under, untouched
  });
});
