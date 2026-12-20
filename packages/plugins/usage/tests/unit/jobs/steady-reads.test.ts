import { describe, expect, test } from 'bun:test';
import { SteadyUsageReads } from '../../../daemon/lib/jobs/steady-reads.ts';

const BUSY = 15_000;
const IDLE = 60 * 60_000;

function fixture(read: (login: string) => Promise<boolean | void> = async () => {}) {
  const attempts = new Map<string, number>();
  const failures = new Map<string, number>();
  const reads: string[] = [];
  const clock = { now: 0 };
  const job = new SteadyUsageReads({
    clock: { nowMs: () => clock.now },
    history: {
      lastAttempt: login => attempts.get(login),
      recordAttempt: (login, at) => {
        attempts.set(login, at);
      },
      failures: login => failures.get(login) ?? 0,
      recordResult: (login, succeeded) => {
        failures.set(login, succeeded ? 0 : (failures.get(login) ?? 0) + 1);
      },
    },
    read: async login => {
      reads.push(login);
      return await read(login);
    },
  });
  return { job, clock, reads, attempts };
}

describe('steady Usage reads', () => {
  test('reads each new login, then respects busy and idle policies independently', async () => {
    const { job, clock, reads } = fixture();
    const policy = [
      { login: 'busy', everyMs: BUSY },
      { login: 'idle', everyMs: IDLE },
    ];
    await job.run(policy);
    await settle();
    expect(reads).toEqual(['busy', 'idle']);
    clock.now = BUSY - 1_001;
    await job.run(policy);
    await settle();
    expect(reads).toHaveLength(2);
    clock.now = BUSY;
    await job.run(policy);
    await settle();
    expect(reads).toEqual(['busy', 'idle', 'busy']);
    clock.now = IDLE;
    await job.run(policy);
    await settle();
    expect(reads).toEqual(['busy', 'idle', 'busy', 'busy', 'idle']);
  });

  test('an idle login that becomes busy is due according to its latest policy', async () => {
    const { job, clock, reads } = fixture();
    await job.run([{ login: 'work', everyMs: IDLE }]);
    await settle();
    clock.now = BUSY;
    await job.run([{ login: 'work', everyMs: BUSY }]);
    await settle();
    clock.now += BUSY;
    await job.run([{ login: 'work', everyMs: IDLE }]);
    await settle();
    expect(reads).toEqual(['work', 'work']);
  });

  test('a login named twice gets one read at the shorter interval', async () => {
    const { job, clock, reads } = fixture();
    const policy = [
      { login: 'work', everyMs: BUSY },
      { login: 'work', everyMs: IDLE },
    ];
    await job.run(policy);
    await settle();
    clock.now = BUSY;
    await job.run(policy);
    await settle();
    expect(reads).toEqual(['work', 'work']);
  });

  test('an unanswered login consumes its interval while other logins still refresh', async () => {
    const { job, clock, reads, attempts } = fixture(async login => {
      if (login === 'unanswered') throw new Error('provider did not answer');
    });
    const policy = [
      { login: 'unanswered', everyMs: BUSY },
      { login: 'ready', everyMs: BUSY },
    ];
    await job.run(policy);
    await settle();
    expect(attempts.get('unanswered')).toBe(0);
    clock.now = BUSY - 1_001;
    await job.run(policy);
    await settle();
    expect(reads).toEqual(['unanswered', 'ready']);
    clock.now = BUSY;
    await job.run(policy);
    await settle();
    expect(reads).toEqual(['unanswered', 'ready', 'ready']);
    clock.now = BUSY * 2;
    await job.run(policy);
    await settle();
    expect(reads).toEqual(['unanswered', 'ready', 'ready', 'unanswered', 'ready']);
  });

  test('reported failures back off exponentially up to an hour and success restores the busy cadence', async () => {
    let succeeded = false;
    const { job, clock, reads } = fixture(async () => succeeded);
    const policy = [{ login: 'work', everyMs: BUSY }];
    await job.run(policy);
    await settle();
    for (let failure = 1; failure <= 10; failure++) {
      const interval = Math.min(IDLE, BUSY * 2 ** failure);
      clock.now += interval - 1;
      await job.run(policy);
      await settle();
      expect(reads).toHaveLength(failure);
      clock.now += 1;
      await job.run(policy);
      await settle();
      expect(reads).toHaveLength(failure + 1);
    }
    succeeded = true;
    clock.now += IDLE;
    await job.run(policy);
    await settle();
    clock.now += BUSY;
    await job.run(policy);
    await settle();
    expect(reads).toHaveLength(13);
  });

  test('overlapping ticks cannot start the same read twice', async () => {
    let release = () => {};
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    const { job, reads } = fixture(async () => await pending);
    const policy = [{ login: 'work', everyMs: BUSY }];
    const first = job.run(policy);
    const second = job.run(policy);
    await Promise.resolve();
    await Promise.resolve();
    expect(reads).toEqual(['work']);
    release();
    await Promise.all([first, second]);
    await settle();
    expect(reads).toEqual(['work']);
  });

  test('an empty policy performs no read', async () => {
    const { job, reads } = fixture();
    await job.run([]);
    expect(reads).toEqual([]);
  });

  test('callers arriving during a slow read share it even after the busy interval elapsed', async () => {
    let release = () => {};
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    const { job, clock, reads } = fixture(async () => await pending);
    const policy = [{ login: 'work', everyMs: BUSY }];
    const first = job.run(policy);
    await Promise.resolve();
    await Promise.resolve();
    clock.now = BUSY * 2;
    const second = job.run(policy);
    release();
    await Promise.all([first, second]);
    await settle();
    expect(reads).toEqual(['work']);
    clock.now += BUSY;
    await job.run(policy);
    await settle();
    expect(reads).toEqual(['work', 'work']);
  });
});

// Drain promise continuations without advancing the fake clock.
async function settle() {
  for (let step = 0; step < 30; step++) await Promise.resolve();
}

test('a held login never holds a tick or a new login while a healthy peer keeps 15 seconds', async () => {
  let release = () => {};
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  const { job, clock, reads } = fixture(async login => {
    if (login === 'held') await held;
  });
  const policy = [
    { login: 'held', everyMs: BUSY },
    { login: 'healthy', everyMs: BUSY },
  ];
  try {
    let returned = false;
    void job.run(policy).then(() => {
      returned = true;
    });
    await settle();
    expect(returned).toBe(true);
    for (let tick = 1; tick <= 4; tick++) {
      clock.now = tick * BUSY;
      void job.run([...policy, { login: 'new', everyMs: IDLE }]);
      await settle();
      expect(reads.filter(login => login === 'healthy')).toHaveLength(tick + 1);
      expect(reads.filter(login => login === 'held')).toHaveLength(1);
      expect(reads.filter(login => login === 'new')).toHaveLength(1);
    }
  } finally {
    release();
    await settle();
  }
});

test('an attempt in the future is due after the wall clock moves back', async () => {
  const { job, clock, reads } = fixture();
  clock.now = BUSY;
  await job.run([{ login: 'work', everyMs: BUSY }]);
  await settle();
  clock.now = 0;
  await job.run([{ login: 'work', everyMs: BUSY }]);
  await settle();
  expect(reads).toEqual(['work', 'work']);
});
