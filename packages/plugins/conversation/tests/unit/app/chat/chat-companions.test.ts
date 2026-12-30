import { expect, test } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { startChatCompanions } from '../../../../app/chat/chat-companions.ts';

test('companion refresh reads session, sends and queue independently and never a transcript', async () => {
  const called: string[] = [];
  let tick!: () => void;
  let shown = '';
  const control = startChatCompanions({
    api: {
      get: async () => {
        called.push('session');
        return { config: { id: 'f' } } as never;
      },
      sends: async () => {
        called.push('sends');
        return [];
      },
      queue: async () => {
        called.push('queue');
        return [];
      },
    },
    ferretId: 'f',
    environment: {
      visible: () => true,
      setInterval: fn => {
        tick = fn;
        return 1;
      },
      clearInterval: () => {},
      onVisibility: () => () => {},
    },
    onSession: () => {
      shown = 'session';
    },
    onError: () => {},
  });
  await control.initial;
  expect(called).toEqual(['session', 'sends', 'queue']);
  expect(shown).toBe('session');
  tick();
  await control.refresh();
  expect(called.filter(call => call === 'queue')).toHaveLength(1);
  control.stop();
  tick();
  await control.refresh();
  expect(called.filter(call => call === 'session')).toHaveLength(2);
});

test('one failed companion leaves the others readable, and teardown fences late responses', async () => {
  const errors: (string | null)[] = [];
  let sends = 0;
  const control = startChatCompanions({
    api: {
      get: async () => {
        throw new Error('invented refusal');
      },
      sends: async () => [],
    },
    ferretId: 'f',
    environment: { visible: () => true, setInterval: () => 1, clearInterval: () => {}, onVisibility: () => () => {} },
    onSession: () => {},
    onSends: () => sends++,
    onError: error => errors.push(error),
  });
  await control.initial;
  expect(sends).toBe(1);
  expect(errors).toEqual(['Session: invented refusal']);
  control.stop();
});

test('only the machine’s own "no such ferret" says that there is none', async () => {
  for (const [error, none] of [
    [new DaemonCallError(404, 'not-found', 'no ferret machine-agenda'), 1],
    [new DaemonCallError(404, 'unknown_route', 'no such route'), 0],
    [new Error('the line went'), 0],
  ] as const) {
    let told = 0;
    const control = startChatCompanions({
      api: { get: async () => Promise.reject(error), sends: async () => [] },
      ferretId: 'f',
      environment: { visible: () => true, setInterval: () => 1, clearInterval: () => {}, onVisibility: () => () => {} },
      onSession: () => {},
      onNoSuchFerret: () => (told += 1),
      onError: () => {},
    });
    await control.initial;
    expect(told).toBe(none);
    control.stop();
  }
});

test('a ferret that was deleted is said so once, as no failure, and nothing is asked again', async () => {
  const errors: (string | null)[] = [];
  let told = 0;
  let reads = 0;
  let beat = () => {};
  let cleared = 0;
  const control = startChatCompanions({
    api: {
      get: async () => {
        reads += 1;
        throw new DaemonCallError(410, 'ferret_purged', 'ferret f was deleted by retention');
      },
      sends: async () => [],
    },
    ferretId: 'f',
    environment: {
      visible: () => true,
      setInterval: fn => {
        beat = fn;
        return 1;
      },
      clearInterval: () => (cleared += 1),
      onVisibility: () => () => {},
    },
    onSession: () => {},
    onDeleted: () => (told += 1),
    onNoSuchFerret: () => {
      throw new Error('it had one');
    },
    onError: error => errors.push(error),
  });
  await control.initial;
  beat();
  await control.refresh(true);
  expect({ told, reads, cleared, errors }).toEqual({ told: 1, reads: 1, cleared: 1, errors: [null] });
  control.stop();
});

/** A deterministic browser clock; each pulse waits for the same read a real wake-up starts. */
const browser = () => {
  let at = 0,
    visible = true;
  let beat = () => {},
    wake = () => {},
    settle = () => {};
  let cancelled = 0;
  return {
    env: {
      now: () => at,
      visible: () => visible,
      setInterval: (fn: () => void) => {
        beat = fn;
        return 1;
      },
      clearInterval: () => {},
      onVisibility: (fn: () => void) => {
        wake = fn;
        return () => {
          wake = () => {};
        };
      },
      setTimeout: (fn: () => void) => {
        settle = fn;
        return 2;
      },
      clearTimeout: () => {
        cancelled++;
        settle = () => {};
      },
    },
    advance: (ms: number) => {
      at += ms;
    },
    hide: () => {
      visible = false;
    },
    show: () => {
      visible = true;
      wake();
    },
    beat: () => beat(),
    settle: () => settle(),
    cancelled: () => cancelled,
  };
};
const drained = async () => {
  for (let step = 0; step < 12; step++) await Promise.resolve();
};

test('queue wake-ups coalesce, watched queues stay current, and stop cancels a pending nudge', async () => {
  const tab = browser();
  let reads = 0;
  const control = startChatCompanions({
    ferretId: 'f',
    environment: tab.env,
    api: {
      get: async () => ({ config: { id: 'f' } }) as never,
      queue: async () => {
        reads++;
        return [];
      },
    },
    onSession: () => {},
    onError: () => {},
  });
  await control.initial;
  control.nudge();
  control.nudge();
  control.nudge();
  expect(reads).toBe(1);
  tab.settle();
  await drained();
  expect(reads).toBe(2);
  const release = control.watchQueue();
  await drained();
  tab.beat();
  await drained();
  expect(reads).toBe(4);
  release();
  release();
  tab.beat();
  await drained();
  expect(reads).toBe(4);
  control.nudge();
  control.stop();
  tab.settle();
  await drained();
  expect(tab.cancelled()).toBe(1);
  expect(reads).toBe(4);
});

test('failed queue reads back off and a successful retry restores the slow beat', async () => {
  const tab = browser();
  let reads = 0,
    failing = true;
  const control = startChatCompanions({
    ferretId: 'f',
    environment: tab.env,
    api: {
      get: async () => ({ config: { id: 'f' } }) as never,
      queue: async () => {
        reads++;
        if (failing) throw new Error('unreachable');
        return [];
      },
    },
    onSession: () => {},
    onError: () => {},
  });
  await control.initial;
  tab.advance(3_000);
  tab.beat();
  await drained();
  expect(reads).toBe(2);
  tab.advance(3_000);
  tab.beat();
  await drained();
  expect(reads).toBe(2);
  failing = false;
  tab.advance(3_000);
  tab.beat();
  await drained();
  expect(reads).toBe(3);
  tab.advance(29_999);
  tab.beat();
  await drained();
  expect(reads).toBe(3);
  tab.advance(1);
  tab.beat();
  await drained();
  expect(reads).toBe(4);
  tab.hide();
  tab.advance(30_000);
  tab.beat();
  await drained();
  expect(reads).toBe(4);
  tab.show();
  await drained();
  expect(reads).toBe(5);
  control.stop();
});

test('a grant refusal drops only the held companions with no fresh answer and fences a late held read', async () => {
  const tab = browser();
  let refuse = false;
  const dropped: unknown[] = [],
    held: unknown[] = [];
  let answer!: (value: { savedAt: number; sends: unknown[]; queue: [] }) => void;
  const control = startChatCompanions({
    ferretId: 'f',
    environment: tab.env,
    api: {
      get: async () => {
        if (refuse) throw { status: 403, code: 'grant_not_granted' };
        return { config: { id: 'f' } } as never;
      },
      sends: async () => [],
      queue: async () => {
        throw new Error('machine unavailable');
      },
      held: async () =>
        await new Promise(resolve => {
          answer = resolve;
        }),
    },
    onSession: () => {},
    onError: () => {},
    onHeld: value => held.push(value),
    onHeldDropped: value => dropped.push(value),
  });
  await control.initial;
  answer({ savedAt: 4, sends: ['old'], queue: [] });
  await drained();
  expect(held).toEqual([{ savedAt: 4, queue: [] }]);
  refuse = true;
  await control.refresh();
  expect(dropped).toEqual([{ sends: false, queue: true }]);
  control.stop();
});

test('a held read completing after stop or grant loss is never drawn', async () => {
  for (const stop of [false, true]) {
    let answer!: (value: { savedAt: number; sends: unknown[] }) => void;
    const shown: unknown[] = [];
    const control = startChatCompanions({
      ferretId: 'f',
      environment: browser().env,
      api: {
        get: async () => {
          if (!stop) throw { status: 403, code: 'grant_not_granted' };
          return { config: { id: 'f' } } as never;
        },
        held: async () =>
          await new Promise(resolve => {
            answer = resolve;
          }),
      },
      onSession: () => {},
      onError: () => {},
      onHeld: value => shown.push(value),
    });
    await control.initial;
    if (stop) control.stop();
    answer({ savedAt: 1, sends: ['invented old send'] });
    await drained();
    expect(shown).toEqual([]);
    control.stop();
  }
});

/** The daemon's event feed, driven by hand. */
const eventFeed = () => {
  let live = true;
  const heard = new Set<(live: boolean) => void>();
  return {
    feed: {
      isLive: () => live,
      tellsAll: () => true,
      subscribeLive: (listener: (live: boolean) => void) => {
        heard.add(listener);
        return () => heard.delete(listener);
      },
    },
    turn: (on: boolean) => {
      live = on;
      for (const listener of heard) listener(on);
    },
  };
};

test('a ferret at rest is read once a minute while the feed is live, and at the old pace whenever anything stirs', async () => {
  const tab = browser();
  const { feed, turn } = eventFeed();
  let reads = 0;
  let state = { status: 'running', turnState: 'your-turn' };
  const control = startChatCompanions({
    ferretId: 'f',
    environment: tab.env,
    feed,
    api: {
      get: async () => {
        reads += 1;
        return { config: { id: 'f' }, state } as never;
      },
      sends: async () => [],
      queue: async () => [],
    },
    onSession: () => {},
    onError: () => {},
  });
  await control.initial;
  /** The beat for so many seconds, every 3 s; how many of the turns read. */
  const over = async (seconds: number): Promise<number> => {
    const before = reads;
    for (let gone = 0; gone < seconds; gone += 3) {
      tab.advance(3_000);
      tab.beat();
      await drained();
    }
    return reads - before;
  };
  // For 30 s after it opened the page keeps the pace it always had.
  expect(await over(27)).toBe(9);
  // Then the ferret rests: five minutes cost five reads, not a hundred.
  expect(await over(300)).toBe(5);

  // An event reads at once, and what follows it by some seconds is met by the next beat.
  control.nudge();
  tab.settle();
  await drained();
  expect(await over(27)).toBe(9);
  expect(await over(60)).toBe(1);

  // A feed that is away: today's pace. Its return is read for at once, for it repeats nothing.
  turn(false);
  expect(await over(30)).toBe(10);
  const before = reads;
  turn(true);
  tab.settle();
  await drained();
  expect(reads - before).toBe(1);
  expect(await over(27)).toBe(9);
  expect(await over(60)).toBe(1);

  // A ferret that works keeps the pace however quiet the feed is.
  state = { status: 'running', turnState: 'working' };
  control.nudge();
  tab.settle();
  await drained();
  expect(await over(120)).toBe(40);
  control.stop();
});

test('a ferret on another computer, and any ferret beside a daemon that does not tell all, keep the old pace', async () => {
  for (const [elsewhere, tells] of [
    [true, true],
    [false, false],
  ]) {
    const tab = browser();
    const { feed } = eventFeed();
    let reads = 0;
    const control = startChatCompanions({
      ferretId: 'f',
      environment: tab.env,
      feed: { ...feed, tellsAll: () => tells === true },
      api: {
        get: async () => {
          reads += 1;
          const state = { status: 'running', turnState: 'your-turn' };
          return { config: { id: 'f' }, state, ...(elsewhere === true ? { elsewhere } : {}) } as never;
        },
        sends: async () => [],
        queue: async () => [],
      },
      onSession: () => {},
      onError: () => {},
    });
    await control.initial;
    const before = reads;
    for (let gone = 0; gone < 120; gone += 3) {
      tab.advance(3_000);
      tab.beat();
      await drained();
    }
    expect(reads - before).toBe(40);
    control.stop();
  }
});

test('a read that failed keeps the old pace until one works', async () => {
  const tab = browser();
  const { feed } = eventFeed();
  let failing = true;
  let reads = 0;
  const control = startChatCompanions({
    ferretId: 'f',
    environment: tab.env,
    feed,
    api: {
      get: async () => ({ config: { id: 'f' }, state: { status: 'running', turnState: 'your-turn' } }) as never,
      sends: async () => {
        reads += 1;
        if (failing) throw new Error('the line went');
        return [];
      },
      queue: async () => [],
    },
    onSession: () => {},
    onError: () => {},
  });
  await control.initial;
  const beats = async (count: number): Promise<number> => {
    const before = reads;
    for (let n = 0; n < count; n += 1) {
      tab.advance(3_000);
      tab.beat();
      await drained();
    }
    return reads - before;
  };
  expect(await beats(20)).toBe(20);
  failing = false;
  expect(await beats(1)).toBe(1);
  expect(await beats(10)).toBe(0);
  control.stop();
});
