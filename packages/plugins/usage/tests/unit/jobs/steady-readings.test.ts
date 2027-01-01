import { expect, test } from 'bun:test';
import type { JobSpec } from '@ferretry/kernel/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { steadyUsageReadings } from '../../../daemon/jobs/steady-reads.ts';

async function settle() {
  for (let step = 0; step < 40; step++) await Promise.resolve();
}

function fixture(read: (login: string) => Promise<boolean> = async () => true, savedAt?: number, off = () => false) {
  const clock = { now: 0 };
  const jobs: JobSpec[] = [];
  const calls: string[] = [];
  const readings = steadyUsageReadings(
    {
      clock: { nowMs: () => clock.now },
      jobs: {
        add: job => {
          jobs.push(job);
        },
      },
    },
    {
      get: async id =>
        sampleLogin(id, { store: 'environment', ...(off() ? { disabled: { source: 'login' as const } } : {}) }),
    },
    {
      peek: () => undefined,
      lastAttempt: async () => savedAt,
      readLogin: async id => {
        calls.push(id);
        return await read(id);
      },
    },
  );
  return {
    readings,
    calls,
    clock,
    tick: async () => {
      await jobs[0]!.run(new AbortController().signal);
      await settle();
    },
  };
}

test('a hung login never holds readings, ticks or a newly requested login', async () => {
  let release = () => {};
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  const { readings, calls, clock, tick } = fixture(async id => {
    if (id === 'held') await held;
    return true;
  });
  const request = { logins: ['held', 'healthy'], busy: ['held', 'healthy'] };
  try {
    let response: unknown;
    void readings(request).then(rows => {
      response = rows;
    });
    await settle();
    expect(response).toBeDefined();
    for (let step = 1; step <= 4; step++) {
      clock.now = 15_000 * step;
      await tick();
      expect(calls.filter(id => id === 'healthy')).toHaveLength(step + 1);
      expect(calls.filter(id => id === 'held')).toHaveLength(1);
    }
    await readings({ logins: ['held', 'healthy', 'new'], busy: ['healthy'] });
    await settle();
    expect(calls.filter(id => id === 'new')).toHaveLength(1);
  } finally {
    release();
    await settle();
  }
});

test('removing and readding an idle login retains its hourly attempt history', async () => {
  const { readings, calls, clock, tick } = fixture();
  const request = { logins: ['idle'], busy: [] };
  await readings(request);
  await settle();
  await readings({ logins: [], busy: [] });
  clock.now = 15_000;
  await readings(request);
  await settle();
  expect(calls).toEqual(['idle']);
  clock.now = 3_600_000;
  await tick();
  expect(calls).toEqual(['idle', 'idle']);
});

test('removing and readding a failed login retains its exponential backoff', async () => {
  const { readings, calls, clock, tick } = fixture(async () => false);
  const request = { logins: ['failed'], busy: ['failed'] };
  await readings(request);
  await settle();
  await readings({ logins: [], busy: [] });
  clock.now = 15_000;
  await readings(request);
  await settle();
  expect(calls).toHaveLength(1);
  clock.now = 30_000;
  await tick();
  expect(calls).toHaveLength(2);
  await readings({ logins: [], busy: [] });
  clock.now = 60_000;
  await readings(request);
  await settle();
  expect(calls).toHaveLength(2);
  clock.now = 90_000;
  await tick();
  expect(calls).toHaveLength(3);
});

test('a login that is switched on again is read by the next round, for nobody was asked while it was off', async () => {
  let off = true;
  const asked: string[] = [];
  const { readings, clock, tick } = fixture(
    async id => {
      if (!off) asked.push(id);
      return true;
    },
    undefined,
    () => off,
  );
  await readings({ logins: ['idle'], busy: [] });
  await settle();
  clock.now = 15_000;
  await tick();
  expect(asked).toEqual([]);
  off = false;
  clock.now = 30_000;
  await tick();
  expect(asked).toEqual(['idle']);
  // From here its usual hour counts again.
  clock.now = 45_000;
  await tick();
  expect(asked).toEqual(['idle']);
});

test('restart schedules from the saved readAt for both busy and idle logins', async () => {
  const { readings, calls, clock, tick } = fixture(async () => true, 0);
  clock.now = 10_000;
  await readings({ logins: ['busy', 'idle'], busy: ['busy'] });
  await settle();
  expect(calls).toEqual([]);
  clock.now = 15_000;
  await tick();
  expect(calls).toEqual(['busy']);
  clock.now = 3_600_000;
  await tick();
  expect(calls).toEqual(['busy', 'busy', 'idle']);
});
