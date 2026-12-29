/** The number on the Requests entry: one count with the page, live, quiet, and never zero while it is only unknown. */
import { describe, expect, it } from 'bun:test';
import {
  type BadgeEnvironment,
  REQUESTS_BADGE_REFRESH_MIN_MS,
  requestsBadgeOf,
} from '../../../app/features/requests/requests-badge.ts';
import { KINDS, type requestRow } from './request-fixtures.ts';

type Stand = { state: 'allowed' } | { state: 'blocked'; reason: string };

function fake(options: {
  open?: ReturnType<typeof requestRow>[];
  questions?: number;
  more?: boolean;
  standing?: Stand;
}) {
  const calls: string[] = [];
  let standing: Stand = options.standing ?? { state: 'allowed' };
  let open = options.open ?? [KINDS.code, KINDS.phone];
  let fail = false;
  let hold: Promise<void> | undefined;
  const standingListeners = new Set<() => void>();
  const eventListeners = new Set<() => void>();
  const client = {
    call: async (route: string, init?: { quiet?: boolean }): Promise<unknown> => {
      calls.push(`${route}${init?.quiet === true ? ' (quiet)' : ''}`);
      if (fail) throw new Error('down');
      if (route === 'GET /v1/requests/rows') await hold;
      if (route === 'GET /v1/requests/rows')
        return { open, ended: [], ...(options.more === true ? { moreOpen: true } : {}) };
      if (route === 'GET /v1/ferrets') return [];
      if (route === 'GET /v1/questions') {
        return {
          questions: Array.from({ length: options.questions ?? 0 }, (_, index) => ({
            read: { id: `A${100 + index}` },
          })),
          more: false,
        };
      }
      throw new Error(`unexpected ${route}`);
    },
    subscribe: (_event: unknown, handler: () => void) => {
      eventListeners.add(handler);
      return () => eventListeners.delete(handler);
    },
    standing: () => standing,
    onChange: (listener: () => void) => {
      standingListeners.add(listener);
      return () => standingListeners.delete(listener);
    },
  };
  return {
    client,
    calls,
    setStanding: (next: Stand) => {
      standing = next;
      for (const listener of [...standingListeners]) listener();
    },
    setOpen: (next: ReturnType<typeof requestRow>[]) => {
      open = next;
    },
    setFail: (value: boolean) => {
      fail = value;
    },
    /** The next reads of the list wait until the returned function is called. */
    holdReads: (): (() => void) => {
      let release: () => void = () => undefined;
      hold = new Promise<void>(resolve => {
        release = () => {
          hold = undefined;
          resolve();
        };
      });
      return release;
    },
    announce: () => {
      for (const listener of [...eventListeners]) listener();
    },
    listening: () => standingListeners.size + eventListeners.size,
  };
}

/** A clock that only moves when the test says so: a held timer runs when its time has come, and a cleared one never does. */
function clock() {
  let now = 1_000_000;
  let next = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const environment: BadgeEnvironment = {
    now: () => now,
    setTimer: (run, ms) => {
      next += 1;
      timers.set(next, { at: now + ms, run });
      return next;
    },
    clearTimer: id => timers.delete(id as number),
  };
  return {
    environment,
    pending: () => timers.size,
    advance: async (ms: number) => {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.run();
      }
      await later();
    },
  };
}

const later = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setImmediate(resolve));
};

describe('the number on the Requests entry', () => {
  it('with the Agenda on counts the open Requests alone and reads nothing else', async () => {
    const world = fake({ questions: 4 });
    const badge = requestsBadgeOf(world.client as never, clock().environment);
    badge.subscribe(() => undefined);
    await later();
    expect(badge.count()).toBe(2);
    expect(badge.partial()).toBe(false);
    expect(world.calls).toEqual(['GET /v1/requests/rows (quiet)']);
  });

  it('with the Agenda off adds the questions that wait, and every read is quiet', async () => {
    const world = fake({ questions: 3, standing: { state: 'blocked', reason: 'off' } });
    const badge = requestsBadgeOf(world.client as never, clock().environment);
    badge.subscribe(() => undefined);
    await later();
    expect(badge.count()).toBe(2 + 3);
    expect(world.calls.every(call => call.endsWith('(quiet)'))).toBe(true);
  });

  it('counts a machine that does not have the Agenda built in like one with it off, and one whose plugin list is unread as only Requests', async () => {
    for (const [standing, expected] of [
      [{ state: 'blocked', reason: 'missing' }, 5],
      [{ state: 'blocked', reason: 'unread' }, 2],
      [{ state: 'blocked', reason: 'unreadable' }, 2],
    ] as const) {
      const world = fake({ questions: 3, standing });
      const badge = requestsBadgeOf(world.client as never, clock().environment);
      badge.subscribe(() => undefined);
      await later();
      expect(badge.count(), standing.reason).toBe(expected);
    }
  });

  it('drops the questions the moment the Agenda is switched on, without a read of its own, and tells the shell', async () => {
    const world = fake({ questions: 3, standing: { state: 'blocked', reason: 'off' } });
    const badge = requestsBadgeOf(world.client as never, clock().environment);
    let told = 0;
    badge.subscribe(() => {
      told += 1;
    });
    await later();
    expect(badge.count()).toBe(5);
    const before = told;
    world.setStanding({ state: 'allowed' });
    expect(badge.count()).toBe(2);
    expect(told).toBeGreaterThan(before);
  });

  it('rises when something new is announced and drops when he answers, without a reload', async () => {
    const world = fake({});
    const time = clock();
    const badge = requestsBadgeOf(world.client as never, time.environment);
    badge.subscribe(() => undefined);
    await later();
    expect(badge.count()).toBe(2);
    world.setOpen([KINDS.code, KINDS.phone, KINDS.allow]);
    world.announce();
    // A burst is one read, and it waits for the gap since the last one.
    world.announce();
    expect(time.pending()).toBe(1);
    await time.advance(REQUESTS_BADGE_REFRESH_MIN_MS + 1);
    expect(badge.count()).toBe(3);
    world.setOpen([KINDS.code]);
    world.announce();
    await time.advance(REQUESTS_BADGE_REFRESH_MIN_MS + 1);
    expect(badge.count()).toBe(1);
  });

  it('does not tell the shell when a read finds the same, and reads once more when a change is announced while a read is out', async () => {
    const world = fake({});
    const time = clock();
    const badge = requestsBadgeOf(world.client as never, time.environment);
    let told = 0;
    badge.subscribe(() => {
      told += 1;
    });
    await later();
    const first = told;
    world.announce();
    await time.advance(REQUESTS_BADGE_REFRESH_MIN_MS + 1);
    expect(told, 'a read that finds the same number says nothing').toBe(first);
    const release = world.holdReads();
    world.announce();
    await time.advance(REQUESTS_BADGE_REFRESH_MIN_MS + 1);
    world.setOpen([KINDS.code]);
    world.announce();
    await time.advance(REQUESTS_BADGE_REFRESH_MIN_MS + 1);
    release();
    await later();
    // The change that came while the read was out is read once more, after the gap.
    await time.advance(REQUESTS_BADGE_REFRESH_MIN_MS + 1);
    expect(badge.count()).toBe(1);
    expect(time.pending()).toBe(0);
  });

  it('keeps the last number while a read fails, says a floor when the list goes on, and stops listening with the last subscriber', async () => {
    const world = fake({ more: true });
    const time = clock();
    const badge = requestsBadgeOf(world.client as never, time.environment);
    const stop = badge.subscribe(() => undefined);
    await later();
    expect(badge.count()).toBe(2);
    expect(badge.partial()).toBe(true);
    world.setFail(true);
    world.announce();
    await time.advance(REQUESTS_BADGE_REFRESH_MIN_MS + 1);
    expect(badge.count()).toBe(2);
    expect(world.listening()).toBeGreaterThan(0);
    // A change announced and then the last subscriber leaving: the held read never runs.
    world.announce();
    expect(time.pending()).toBe(1);
    stop();
    expect(world.listening()).toBe(0);
    expect(time.pending()).toBe(0);
  });
});
