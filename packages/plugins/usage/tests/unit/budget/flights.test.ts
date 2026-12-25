/** The reads of the minute check (flights.ts): one that never answers is let go and asked anew, a few times, and it is said in the log. */
import { describe, it } from 'bun:test';
import should from 'should';
import {
  BUSY,
  DEAD_AFTER_MS,
  KEEP_LATE_MS,
  LATE,
  MOST_DEAD,
  ReadFlights,
  RETRY_DEAD_MS,
} from '../../../daemon/lib/budget/flights.ts';

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 60; turn += 1) await Promise.resolve();
};

class Clock {
  now = 1_000_000;
  #sleepers: { due: number; wake: () => void }[] = [];
  nowMs = (): number => this.now;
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

const rig = () => {
  const clock = new Clock();
  const logs: string[] = [];
  const flights = new ReadFlights(clock, line => logs.push(line));
  /** Reads that never answer: the calls that began, and a way to answer them all. */
  const parked: ((value: string) => void)[] = [];
  const never = async (): Promise<string> => await new Promise<string>(resolve => parked.push(resolve));
  /** One try at the key, driven through the rig's clock until it answers or its limit passed. */
  const ask = async (make: () => Promise<string>, key = 'k', keepLate = false) => {
    let out: string | typeof LATE | typeof BUSY | undefined;
    const running = flights.read(key, make, 5_000, keepLate).then(answer => {
      out = answer;
    });
    await flush();
    for (let at = 0; out === undefined && at < 6; at += 1) await clock.elapse(1_000);
    await running;
    return out;
  };
  /** An answer that comes after `ms` of the rig's clock. */
  const after = (ms: number, value: string) => async (): Promise<string> => {
    await clock.sleep(ms);
    return value;
  };
  return { clock, logs, flights, parked, never, ask, after };
};

describe('ReadFlights', () => {
  it('should answer what the read answers inside its limit', async () => {
    const world = rig();
    should(await world.ask(async () => 'fine')).equal('fine');
  });

  it('should throw what a read throws', async () => {
    const world = rig();
    let seen: unknown;
    await world.flights
      .read('k', async () => await Promise.reject(new Error('down')), 5_000)
      .catch((error: unknown) => {
        seen = error;
      });
    should((seen as Error).message).equal('down');
  });

  it('should answer LATE past the limit, and BUSY while that read is out and not dead', async () => {
    const world = rig();
    should(await world.ask(world.never)).equal(LATE);
    should(await world.ask(async () => 'other')).equal(BUSY);
    should(world.parked).have.length(1);
  });

  it('should let a read go after 3 minutes, ask anew, say so, and say when it answers again', async () => {
    const world = rig();
    await world.ask(world.never);
    await world.clock.elapse(DEAD_AFTER_MS);
    should(await world.ask(async () => 'back')).equal('back');
    should(world.logs).have.length(2);
    should(world.logs[0]).match(/"k" has had no answer for 3 min; it is let go and asked anew/u);
    should(world.logs[1]).match(/"k" answers again/u);
    // The dead one answers at last: nothing changes, and the key keeps answering.
    for (const answer of world.parked) answer('late');
    await flush();
    should(await world.ask(async () => 'again')).equal('again');
    should(world.logs).have.length(2);
  });

  it('should ask a dead read anew at most three times, then once in ten minutes, and never twice in one minute', async () => {
    const world = rig();
    const calls: number[] = [];
    const startedAt = world.clock.now;
    for (let minute = 0; minute < 30; minute += 1) {
      const began = world.clock.now;
      await world.ask(async () => {
        calls.push((world.clock.now - startedAt) / 60_000);
        return await world.never();
      });
      await world.clock.elapse(60_000 - (world.clock.now - began));
    }
    // Asked at 0, 3 and 6 minutes (each let go after 3), then the ten-minute rule: 16 and 26.
    should(calls.map(Math.round)).eql([0, 3, 6, 16, 26]);
    should(MOST_DEAD).equal(3);
    should(RETRY_DEAD_MS).equal(10 * 60_000);
  });

  it('should use the answer that came late when the same question is late again, and say it at the third late answer in a row', async () => {
    const world = rig();
    should(await world.ask(world.after(6_000, 'v1'), 'k', true)).equal(LATE);
    await world.clock.elapse(2_000);
    should(world.logs).have.length(0);
    for (let at = 0; at < 3; at += 1) {
      should(await world.ask(world.after(6_000, `v${String(at + 2)}`), 'k', true)).equal(`v${String(at + 1)}`);
      should(world.flights.usedKept('k')).be.true();
      await world.clock.elapse(2_000);
    }
    should(world.logs.filter(line => line.includes('3 times in a row'))).have.length(1);
    should(world.logs[0]).match(/"k" has answered after its 5 s limit 3 times in a row; the last answer is used/u);
  });

  it('should never use a late answer for a read that does not keep one, nor one older than three minutes', async () => {
    const world = rig();
    await world.ask(world.after(6_000, 'v1'));
    await world.clock.elapse(2_000);
    should(await world.ask(world.after(6_000, 'v2'))).equal(LATE);
    await world.clock.elapse(2_000);
    await world.ask(world.after(6_000, 'v3'), 'kept', true);
    await world.clock.elapse(2_000);
    await world.clock.elapse(KEEP_LATE_MS + 1_000);
    should(await world.ask(world.after(6_000, 'v4'), 'kept', true)).equal(LATE);
  });

  it('should start counting again after an answer that came in time, and never keep the answer of a read that was let go', async () => {
    const world = rig();
    await world.ask(world.after(6_000, 'a'), 'k', true);
    await world.clock.elapse(2_000);
    await world.ask(world.after(6_000, 'b'), 'k', true);
    await world.clock.elapse(2_000);
    should(await world.ask(async () => 'quick', 'k', true)).equal('quick');
    await world.ask(world.after(6_000, 'c'), 'k', true);
    await world.clock.elapse(2_000);
    should(world.logs).have.length(0);
    // A read that never answers is let go; when it finally answers its answer is dropped, not kept.
    await world.ask(world.never, 'h', true);
    await world.clock.elapse(DEAD_AFTER_MS);
    should(await world.ask(async () => 'fresh', 'h', true)).equal('fresh');
    for (const answer of world.parked) answer('old');
    await flush();
    // Neither the answer of the one that was let go nor an answer that came in time is kept for a later hang: only a late one is.
    should(await world.ask(world.after(6_000, 'slow'), 'h', true)).equal(LATE);
  });

  it('should ask again every minute once a read that hung three times answers late, not once in ten minutes', async () => {
    const world = rig();
    const startedAt = world.clock.now;
    // Three reads hang and are let go (at 0, 3 and 6 minutes), then the computer is slow: every answer comes after 6 s (limit 5 s).
    for (let minute = 0; minute < 10; minute += 1) {
      const began = world.clock.now;
      await world.ask(world.never, 'k', true);
      await world.clock.elapse(60_000 - (world.clock.now - began));
    }
    should(world.logs.filter(line => line.includes('let go and asked anew')).length).be.aboveOrEqual(3);
    const outcomes: unknown[] = [];
    // The ten-minute rule may still hold the key for a while; the first read that is allowed answers late.
    for (let minute = 0; minute < 40; minute += 1) {
      const began = world.clock.now;
      outcomes.push(await world.ask(world.after(6_000, 'slow'), 'k', true));
      await world.clock.elapse(60_000 - (world.clock.now - began));
    }
    const first = outcomes.findIndex(outcome => outcome !== BUSY);
    const rest = outcomes.slice(first + 6);
    // After the first late answer the key is asked every minute (the kept answer or LATE, never BUSY twice in a row).
    should(rest.filter(outcome => outcome === BUSY).length).equal(0);
    should(world.logs.some(line => line.includes('answers again, but late'))).be.true();
    should(world.clock.now - startedAt).be.above(0);
  });

  it('should say the third late answer in a row of a read that keeps nothing, and keep nothing', async () => {
    const world = rig();
    for (let at = 0; at < 3; at += 1) {
      should(await world.ask(world.after(6_000, `v${String(at)}`), 'live')).equal(LATE);
      await world.clock.elapse(2_000);
    }
    should(world.logs).have.length(1);
    should(world.logs[0]).match(
      /"live" has answered after its 5 s limit 3 times in a row; it is not used, so nothing of it is acted on/u,
    );
    should(world.flights.usedKept('live')).be.false();
  });

  it('should end the strikes with a read that refuses, so the key is asked every minute again', async () => {
    const world = rig();
    // Three reads hang and are let go; the key then waits ten minutes between tries.
    for (let at = 0; at < MOST_DEAD; at += 1) {
      await world.ask(world.never, 'k');
      await world.clock.elapse(DEAD_AFTER_MS + 1_000);
    }
    await world.ask(world.never, 'k');
    await world.clock.elapse(RETRY_DEAD_MS);
    // The next try refuses at once: it answered, so the key is alive.
    await world.flights
      .read(
        'k',
        async () => {
          await Promise.resolve();
          throw new Error('refused');
        },
        5_000,
      )
      .then(
        () => undefined,
        () => undefined,
      );
    await world.clock.elapse(60_000);
    should(await world.ask(world.never, 'k')).equal(LATE);
    should(world.logs.some(line => line.includes('answers again (it refused)'))).be.true();
  });
});
