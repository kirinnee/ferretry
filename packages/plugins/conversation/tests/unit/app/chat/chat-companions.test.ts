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
