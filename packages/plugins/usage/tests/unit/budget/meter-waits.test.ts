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
const rig = (options: { manyHung?: number; stopped?: boolean } = {}) => {
  const clock = new Clock();
  const hung = new Set<string>();
  const waiting: { name: string; wake: () => void }[] = [];
  const calls: string[] = [];
  const ferrets: MeteredFerret[] = [
    { id: 'a', login: 'office', running: true, changedAtMs: 1 },
    { id: 'b', login: 'home', running: true, changedAtMs: 1 },
    ...Array.from(
      { length: options.manyHung ?? 0 },
      (_, at): MeteredFerret => ({
        id: `o${String(at)}`,
        login: 'office',
        running: true,
        changedAtMs: 1,
      }),
    ),
  ];
  if (options.stopped === true)
    for (const ferret of ferrets) ferrets[ferrets.indexOf(ferret)] = { ...ferret, running: false };
  /** Ports that answer every time, but only after this long. */
  const delays = new Map<string, number>();
  const stuck = async (name: string): Promise<void> => {
    calls.push(name);
    if (delays.has(name)) await clock.sleep(delays.get(name) ?? 0);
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
        return [id === 'b' ? 'home' : 'office'];
      },
      read: async ids => {
        await stuck('read');
        return new Map(
          ids.map((id): [string, MeterRead] => [
            id,
            { status: 'read', cells: cellOf(id === 'b' ? 'home' : 'office'), readAtMs: clock.now },
          ]),
        );
      },
      archived: () => [],
    },
    { nowMs: () => clock.now, sleep: clock.sleep, waitMs: METER_WAIT_MS },
  );
  const logins = new Set(['office', 'home']);
  const refresh = async (): Promise<number> => {
    let done = false;
    const began = clock.now;
    const running = meter.refresh(WEEK, clock.now, logins).then(() => {
      done = true;
    });
    await flush();
    for (let at = 0; !done && at < 60; at += 1) await clock.elapse(1_000);
    should(done).be.true();
    await running;
    return clock.now - began;
  };
  const spent = (login: string) => meter.spent(new Set([login]), DAY.start, DAY.end);
  return { meter, hung, delays, release, calls, refresh, spent, clock };
};

describe('SpendMeter waits', () => {
  it('should read nothing as measured before the first whole refresh, so every amount reads at least', async () => {
    const world = rig();
    should(world.spent('home').partial).be.true();
    await world.refresh();
    should(world.spent('home').partial).be.false();
  });

  it('should not call a login measured when the first list never came, and answer whole once one has', async () => {
    const world = rig();
    world.hung.add('ferrets');
    await world.refresh();
    should(world.meter.measured).be.false();
    should(world.spent('home').partial).be.true();
    world.release('ferrets');
    await flush();
    await world.refresh();
    should(world.meter.measured).be.true();
    should(world.spent('home').partial).be.false();
  });

  it('should read whole again after ONE late list, also for a finished ferret, with no restart', async () => {
    const world = rig({ stopped: true });
    await world.refresh();
    await world.refresh();
    should(world.spent('office').partial).be.false();
    world.hung.add('ferrets');
    await world.refresh();
    should(world.spent('office').partial).be.true();
    world.release('ferrets');
    await flush();
    await world.refresh();
    await world.refresh();
    should(world.spent('office').partial).be.false();
  });

  it('should use the list that came late when the next one is late again, and read every amount as at least', async () => {
    const world = rig();
    world.delays.set('ferrets', 6_000);
    // The first list is late and nothing was kept yet: nothing measured.
    await world.refresh();
    should(world.meter.measured).be.false();
    await world.clock.elapse(2_000);
    // The next one is late again, but the first came meanwhile: its answer is used, and what it counts reads at least (it may be a minute old).
    await world.refresh();
    should(world.meter.measured).be.true();
    should(world.spent('home').usdMicros).equal(5_000_000);
    should(world.spent('home').partial).be.true();
  });

  it('should ask a ferret history again next minute when the one used was an old answer', async () => {
    const world = rig({ stopped: true });
    world.delays.set('history:a', 6_000);
    await world.refresh();
    await world.clock.elapse(2_000);
    // The second history of the ferret is late again: the first one that came is used, and it is NOT stored with the key.
    world.calls.length = 0;
    await world.refresh();
    await world.clock.elapse(2_000);
    world.delays.delete('history:a');
    world.calls.length = 0;
    await world.refresh();
    should(world.calls).containEql('history:a');
  });

  it('should wait for forty histories that never answer once, together, not one after the other', async () => {
    const world = rig({ manyHung: 40 });
    for (let at = 0; at < 40; at += 1) world.hung.add(`history:o${String(at)}`);
    const took = await world.refresh();
    // One limit for all forty, on the rows' own clock: one after the other would take forty of them.
    should(took).equal(METER_WAIT_MS);
    // The login that has nothing hung is still counted.
    should(world.spent('home').usdMicros).equal(5_000_000);
  });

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
