/**
 * The meter's waits have a time limit each (docs/budgets.md): a ferret or a list that never answers reads as "unread" for its own login only,
 * its late answer is dropped, and it is never asked a second time beside itself. Time is the rows' own clock.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { METER_WAIT_MS, type MeteredFerret, type MeterRead, SpendMeter } from '../../../daemon/lib/budget/meter.ts';
import { WINDOW_BUCKET_MS } from '../../../daemon/lib/context/fold-state.ts';

const NOW = Date.parse('2026-10-30T12:00:00Z');
const WEEK = Date.parse('2026-10-26T00:00:00Z');
const DAY = { start: Date.parse('2026-10-30T00:00:00Z'), end: Date.parse('2026-10-31T00:00:00Z') };

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 80; turn += 1) await Promise.resolve();
};

class Clock {
  now = NOW;
  #sleepers: { due: number; wake: () => void }[] = [];
  sleep = async (ms: number, signal?: AbortSignal): Promise<void> =>
    await new Promise<void>(resolve => {
      const sleeper = { due: this.now + ms, wake: resolve };
      this.#sleepers.push(sleeper);
      signal?.addEventListener(
        'abort',
        () => {
          this.#sleepers = this.#sleepers.filter(entry => entry !== sleeper);
          resolve();
        },
        { once: true },
      );
    });
  async elapse(ms: number): Promise<void> {
    this.now += ms;
    const due = this.#sleepers.filter(entry => entry.due <= this.now);
    this.#sleepers = this.#sleepers.filter(entry => entry.due > this.now);
    for (const entry of due) entry.wake();
    await flush();
  }
}

const cellOf = (login: string) => {
  const bucket = Math.floor(Date.parse('2026-10-30T08:00:00Z') / WINDOW_BUCKET_MS) * WINDOW_BUCKET_MS;
  return {
    windows: { [`${String(bucket)}|${login}|claude-opus-5-5`]: { micros: 5_000_000, calls: 1, unpricedCalls: 0 } },
  };
};

/** Two ferrets, one per login; each port can be made never to answer. */
const rig = () => {
  const clock = new Clock();
  const hung = new Set<string>();
  const waiting: { name: string; wake: () => void }[] = [];
  const calls: string[] = [];
  const ferrets: MeteredFerret[] = [
    { id: 'a', login: 'office', running: true, changedAtMs: 1 },
    { id: 'b', login: 'home', running: true, changedAtMs: 1 },
  ];
  const stuck = async (name: string): Promise<void> => {
    calls.push(name);
    if (hung.has(name)) await new Promise<void>(resolve => waiting.push({ name, wake: resolve }));
  };
  /** The port answers at last: what was held is let go. */
  const release = (name: string): void => {
    hung.delete(name);
    for (const entry of waiting.filter(held => held.name === name)) entry.wake();
  };
  const meter = new SpendMeter(
    {
      ferrets: async () => {
        await stuck('ferrets');
        return ferrets;
      },
      history: async id => {
        await stuck(`history:${id}`);
        return [id === 'a' ? 'office' : 'home'];
      },
      read: async ids => {
        await stuck('read');
        return new Map(
          ids.map((id): [string, MeterRead] => [id, { status: 'read', cells: cellOf(id === 'a' ? 'office' : 'home') }]),
        );
      },
      archived: () => [],
    },
    { nowMs: () => clock.now, sleep: clock.sleep, waitMs: METER_WAIT_MS },
  );
  const logins = new Set(['office', 'home']);
  const refresh = async (): Promise<void> => {
    let done = false;
    const running = meter.refresh(WEEK, clock.now, logins).then(() => {
      done = true;
    });
    await flush();
    for (let at = 0; !done && at < 60; at += 1) await clock.elapse(1_000);
    should(done).be.true();
    await running;
  };
  const spent = (login: string) => meter.spent(new Set([login]), DAY.start, DAY.end);
  return { meter, hung, release, calls, refresh, spent };
};

describe('SpendMeter waits', () => {
  it('should go on counting every login when one ferret’s history never answers, and read them all as at least', async () => {
    const world = rig();
    world.hung.add('history:a');
    await world.refresh();
    // Which logins that ferret ever ran on is not known, so no login reads whole (the meter's rule for a history it cannot read) — but
    // nothing is dropped: both logins still count what they spent, and the step was not held.
    should(world.spent('office').partial).be.true();
    should(world.spent('home').partial).be.true();
    should(world.spent('home').usdMicros).equal(5_000_000);
    should(world.spent('office').usdMicros).equal(5_000_000);
  });

  it('should not ask a history again beside one that still runs, and take the answer when it lands', async () => {
    const world = rig();
    world.hung.add('history:a');
    await world.refresh();
    await world.refresh();
    should(world.calls.filter(call => call === 'history:a')).have.length(1);
    // It is let go (the port answers at last): the next refresh asks again and the login reads whole.
    world.release('history:a');
    await flush();
    await world.refresh();
    await world.refresh();
    should(world.spent('office').partial).be.false();
  });

  it('should keep what was measured, and read partial, when the list of ferrets never answers', async () => {
    const world = rig();
    await world.refresh();
    should(world.spent('office').partial).be.false();
    world.hung.add('ferrets');
    await world.refresh();
    should(world.meter.measured).be.true();
    should(world.spent('office').usdMicros).equal(5_000_000);
    should(world.spent('office').partial).be.true();
    should(world.spent('home').partial).be.true();
  });

  it('should read every wanted ferret as unread when the read never answers, and drop what it answers late', async () => {
    const world = rig();
    world.hung.add('read');
    await world.refresh();
    should(world.spent('office').partial).be.true();
    should(world.spent('office').usdMicros).equal(0);
  });
});
