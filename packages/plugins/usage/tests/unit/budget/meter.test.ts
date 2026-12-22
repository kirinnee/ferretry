import { describe, it } from 'bun:test';
import should from 'should';
import { type MeteredFerret, type MeterRead, SpendMeter } from '../../../daemon/lib/budget/meter.ts';
import { WINDOW_BUCKET_MS } from '../../../daemon/lib/context/fold-state.ts';
import type { SessionWindows } from '../../../daemon/lib/context/session-spend.ts';

const at = (iso: string): number => Date.parse(iso);
/** A cell key as the fold writes it: `<bucket start ms>|<login>|<model>`. */
const cell = (iso: string, login = 'liftoff', model = 'claude-opus-5-5'): string =>
  `${String(Math.floor(at(iso) / WINDOW_BUCKET_MS) * WINDOW_BUCKET_MS)}|${login}|${model}`;
const figure = (micros: number, calls = 1, unpricedCalls = 0) => ({ micros, calls, unpricedCalls });
const cells = (entries: Record<string, ReturnType<typeof figure>>, evictedThrough?: number): SessionWindows => ({
  windows: entries,
  ...(evictedThrough === undefined ? {} : { evictedThrough }),
});

/** Ferrets and what the reader holds for them; a ferret with no entry is one the reader has not read yet. */
class World {
  ferrets: MeteredFerret[] = [];
  reads = new Map<string, MeterRead>();
  asked: string[][] = [];
  failing = false;
  meter = new SpendMeter({
    ferrets: async () => this.ferrets,
    read: async ids => {
      this.asked.push([...ids]);
      if (this.failing) throw new Error('the reader is down');
      return this.reads;
    },
  });
  /** What the reader holds for one ferret: its whole fold. */
  holds(id: string, windows: SessionWindows, status: 'read' | 'partial' = 'read'): void {
    this.reads.set(id, { status, cells: windows });
  }
}

const WEEK = at('2026-10-26T00:00:00Z');
const DAY = { start: at('2026-10-30T00:00:00Z'), end: at('2026-10-31T00:00:00Z') };
const NOW = at('2026-10-30T12:00:00Z');
const LOGINS = new Set(['liftoff']);

describe('SpendMeter', () => {
  it('should add the cells of every ferret, running or finished, to the day each request was made in', async () => {
    const world = new World();
    world.ferrets = [
      { id: 'running', login: 'liftoff' },
      { id: 'finished', login: 'liftoff' },
    ];
    world.holds(
      'running',
      cells({ [cell('2026-10-29T23:50:00Z')]: figure(100), [cell('2026-10-30T00:10:00Z')]: figure(30) }),
    );
    world.holds('finished', cells({ [cell('2026-10-30T08:00:00Z')]: figure(5, 2) }));

    should(world.meter.measured).be.false();
    await world.meter.refresh(WEEK, NOW);

    should(world.meter.measured).be.true();
    should(world.meter.spent(LOGINS, DAY.start, DAY.end)).eql({
      usdMicros: 35,
      unpriced: 0,
      requests: 3,
      partial: false,
    });
    should(world.meter.spent(LOGINS, WEEK, DAY.end)).eql({ usdMicros: 135, unpriced: 0, requests: 4, partial: false });
  });

  it('should count a request with no price as unpriced, never as nothing spent', async () => {
    const world = new World();
    world.ferrets = [{ id: 'f1', login: 'liftoff' }];
    world.holds(
      'f1',
      cells({
        [cell('2026-10-30T01:00:00Z')]: figure(7, 1),
        [cell('2026-10-30T01:15:00Z', 'liftoff', 'x')]: figure(0, 3, 3),
      }),
    );
    await world.meter.refresh(WEEK, NOW);

    should(world.meter.spent(LOGINS, DAY.start, DAY.end)).eql({
      usdMicros: 7,
      unpriced: 3,
      requests: 4,
      partial: false,
    });
  });

  it('should count a ferret that moved to another login on each login, by the login each request ran on', async () => {
    const world = new World();
    world.ferrets = [{ id: 'f1', login: 'home' }];
    world.holds(
      'f1',
      cells({
        [cell('2026-10-30T01:00:00Z', 'liftoff')]: figure(40),
        [cell('2026-10-30T05:00:00Z', 'home')]: figure(9),
      }),
    );
    await world.meter.refresh(WEEK, NOW);

    should(world.meter.spent(LOGINS, DAY.start, DAY.end).usdMicros).equal(40);
    should(world.meter.spent(new Set(['home']), DAY.start, DAY.end).usdMicros).equal(9);
  });

  it('should read a ferret the reader has not read yet as PARTIAL, never as a free one', async () => {
    const world = new World();
    world.ferrets = [{ id: 'f1', login: 'liftoff' }];
    await world.meter.refresh(WEEK, NOW);

    should(world.meter.spent(LOGINS, DAY.start, DAY.end)).eql({
      usdMicros: 0,
      unpriced: 0,
      requests: 0,
      partial: true,
    });
    should(world.asked).eql([['f1']]);
  });

  it('should not let an unread ferret on another login, or none, make this login partial', async () => {
    const world = new World();
    world.ferrets = [
      { id: 'f1', login: 'home' },
      { id: 'f2', login: null },
    ];
    await world.meter.refresh(WEEK, NOW);

    should(world.meter.spent(LOGINS, DAY.start, DAY.end).partial).be.false();
  });

  it('should read a ferret read only in part as PARTIAL and still count what was read', async () => {
    const world = new World();
    world.ferrets = [{ id: 'f1', login: 'liftoff' }];
    world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z')]: figure(20) }), 'partial');
    await world.meter.refresh(WEEK, NOW);

    should(world.meter.spent(LOGINS, DAY.start, DAY.end)).eql({
      usdMicros: 20,
      unpriced: 0,
      requests: 1,
      partial: true,
    });
  });

  it('should keep what a ferret gave before when the reader cannot give it this time, and read PARTIAL', async () => {
    const world = new World();
    world.ferrets = [{ id: 'f1', login: 'liftoff' }];
    world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z')]: figure(20) }));
    await world.meter.refresh(WEEK, NOW);

    world.reads.delete('f1');
    await world.meter.refresh(WEEK, NOW);
    should(world.meter.spent(LOGINS, DAY.start, DAY.end)).eql({
      usdMicros: 20,
      unpriced: 0,
      requests: 1,
      partial: true,
    });

    // And a third refresh that cannot read it either still keeps the figure it last had.
    await world.meter.refresh(WEEK, NOW);
    should(world.meter.spent(LOGINS, DAY.start, DAY.end).usdMicros).equal(20);
  });

  it('should read every ferret as PARTIAL when the reader itself fails, and never reject', async () => {
    const world = new World();
    world.ferrets = [{ id: 'f1', login: 'liftoff' }];
    world.failing = true;
    await world.meter.refresh(WEEK, NOW);

    should(world.meter.measured).be.true();
    should(world.meter.spent(LOGINS, DAY.start, DAY.end).partial).be.true();
  });

  it('should read PARTIAL when the cell cap dropped cells inside the period, and not when it only dropped older ones', async () => {
    const world = new World();
    world.ferrets = [{ id: 'f1', login: 'liftoff' }];
    world.holds('f1', cells({ [cell('2026-10-30T06:00:00Z')]: figure(3) }, at('2026-10-30T02:00:00Z')));
    await world.meter.refresh(WEEK, NOW);
    should(world.meter.spent(LOGINS, DAY.start, DAY.end).partial).be.true();

    world.holds('f1', cells({ [cell('2026-10-30T06:00:00Z')]: figure(3) }, at('2026-10-29T02:00:00Z')));
    await world.meter.refresh(WEEK, NOW);
    should(world.meter.spent(LOGINS, DAY.start, DAY.end).partial).be.false();
  });

  it('should read a call whose login could not be read as PARTIAL, and not count it on a login', async () => {
    const world = new World();
    world.ferrets = [{ id: 'f1', login: 'liftoff' }];
    world.holds(
      'f1',
      cells({ [cell('2026-10-30T06:00:00Z', '')]: figure(50), [cell('2026-10-30T07:00:00Z')]: figure(4) }),
    );
    await world.meter.refresh(WEEK, NOW);

    should(world.meter.spent(LOGINS, DAY.start, DAY.end)).eql({
      usdMicros: 4,
      unpriced: 0,
      requests: 1,
      partial: true,
    });
  });

  it('should read a period that reaches back past the seven days a fold keeps as PARTIAL', async () => {
    const world = new World();
    world.ferrets = [{ id: 'f1', login: 'liftoff' }];
    world.holds('f1', cells({ [cell('2026-11-03T06:00:00Z')]: figure(4) }));
    // A daylight-saving week is 169 hours: its first hour is older than the fold's seven days.
    const now = at('2026-11-08T00:30:00Z');
    const start = at('2026-11-01T00:00:00Z');
    await world.meter.refresh(start, now);

    should(world.meter.spent(LOGINS, start, now + 1).partial).be.true();
    should(world.meter.spent(LOGINS, at('2026-11-05T00:00:00Z'), now + 1).partial).be.false();
  });

  it('should count only cells inside the span, the first bucket of the period included and its end excluded', async () => {
    const world = new World();
    world.ferrets = [{ id: 'f1', login: 'liftoff' }];
    world.holds(
      'f1',
      cells({
        [String(DAY.start - WINDOW_BUCKET_MS) + '|liftoff|m']: figure(1),
        [String(DAY.start) + '|liftoff|m']: figure(2),
        [String(DAY.end - WINDOW_BUCKET_MS) + '|liftoff|m']: figure(4),
        [String(DAY.end) + '|liftoff|m']: figure(8),
      }),
    );
    await world.meter.refresh(WEEK, NOW);

    should(world.meter.spent(LOGINS, DAY.start, DAY.end).usdMicros).equal(6);
  });

  it('should drop a ferret from the amount once it is no longer one the period needs', async () => {
    const world = new World();
    world.ferrets = [{ id: 'f1', login: 'liftoff' }];
    world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z')]: figure(20) }));
    await world.meter.refresh(WEEK, NOW);
    world.ferrets = [];
    await world.meter.refresh(WEEK, NOW);

    should(world.meter.spent(LOGINS, DAY.start, DAY.end).usdMicros).equal(0);
  });
});
