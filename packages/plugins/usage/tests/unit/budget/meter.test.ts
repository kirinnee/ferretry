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
  /** Every login each ferret ever ran on; a ferret with no entry has a history that cannot be read. */
  histories = new Map<string, readonly string[]>();
  archive: string[] | undefined = [];
  /** The `sinceMs` each look through the archive asked for. */
  archiveSince: number[] = [];
  asked: string[][] = [];
  failing = false;
  meter = new SpendMeter({
    ferrets: async () => this.ferrets,
    read: async ids => {
      this.asked.push([...ids]);
      if (this.failing) throw new Error('the reader is down');
      return this.reads;
    },
    history: async id => this.histories.get(id),
    archived: sinceMs => {
      this.archiveSince.push(sinceMs);
      return this.archive;
    },
  });
  /** What the reader holds for one ferret now. */
  holds(id: string, windows: SessionWindows, status: 'read' | 'partial' = 'read', readAtMs: number | null = NOW): void {
    this.reads.set(id, { status, cells: windows, readAtMs: readAtMs ?? undefined });
  }
  /** A ferret on `login` that never moved, running or stopped (changed at `changedAtMs`). */
  add(id: string, login = 'liftoff', running = true, changedAtMs = 1): void {
    this.ferrets.push({ id, login, running, changedAtMs });
    this.histories.set(id, [login]);
  }
}

const WEEK = at('2026-10-26T00:00:00Z');
const DAY = { start: at('2026-10-30T00:00:00Z'), end: at('2026-10-31T00:00:00Z') };
const NOW = at('2026-10-30T12:00:00Z');
const LOGINS = new Set(['liftoff']);
const spentOn = (world: World, start = DAY.start, end = DAY.end) => world.meter.spent(LOGINS, start, end);

describe('SpendMeter', () => {
  it('should add the cells of every ferret, running or finished, to the day each request was made in', async () => {
    const world = new World();
    world.add('running');
    world.add('finished', 'liftoff', false);
    world.holds(
      'running',
      cells({ [cell('2026-10-29T23:50:00Z')]: figure(100), [cell('2026-10-30T00:10:00Z')]: figure(30) }),
    );
    world.holds('finished', cells({ [cell('2026-10-30T08:00:00Z')]: figure(5, 2) }));

    should(world.meter.measured).be.false();
    await world.meter.refresh(WEEK, NOW, LOGINS);

    should(world.meter.measured).be.true();
    should(spentOn(world)).eql({ usdMicros: 35, unpriced: 0, requests: 3, partial: false });
    should(spentOn(world, WEEK, DAY.end)).eql({ usdMicros: 135, unpriced: 0, requests: 4, partial: false });
  });

  it('should count a request with no price as unpriced, never as nothing spent', async () => {
    const world = new World();
    world.add('f1');
    world.holds(
      'f1',
      cells({
        [cell('2026-10-30T01:00:00Z')]: figure(7, 1),
        [cell('2026-10-30T01:15:00Z', 'liftoff', 'x')]: figure(0, 3, 3),
      }),
    );
    await world.meter.refresh(WEEK, NOW, LOGINS);

    should(spentOn(world)).eql({ usdMicros: 7, unpriced: 3, requests: 4, partial: false });
  });

  it('should count a ferret that moved to another login on each login, by the login each request ran on', async () => {
    const world = new World();
    world.add('f1', 'home');
    world.histories.set('f1', ['liftoff', 'home']);
    world.holds(
      'f1',
      cells({
        [cell('2026-10-30T01:00:00Z', 'liftoff')]: figure(40),
        [cell('2026-10-30T05:00:00Z', 'home')]: figure(9),
      }),
    );
    await world.meter.refresh(WEEK, NOW, new Set(['liftoff', 'home']));

    should(spentOn(world).usdMicros).equal(40);
    should(world.meter.spent(new Set(['home']), DAY.start, DAY.end).usdMicros).equal(9);
  });

  describe('money once counted never falls inside the period', () => {
    it('should keep the larger cell when the same ferret is read again from the start and shows less', async () => {
      const world = new World();
      world.add('f1');
      world.holds(
        'f1',
        cells({ [cell('2026-10-30T01:00:00Z')]: figure(40, 4), [cell('2026-10-30T02:00:00Z')]: figure(20, 2) }),
      );
      await world.meter.refresh(WEEK, NOW, LOGINS);

      // A read again from the start (after a login move) has only built part of it so far.
      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z')]: figure(10, 1) }), 'partial');
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(spentOn(world).usdMicros).equal(60);
      should(spentOn(world).partial).be.true();
    });

    it('should keep what a full fold cache forgot: cells missing from a later read are not lost', async () => {
      const world = new World();
      world.add('f1');
      world.holds(
        'f1',
        cells({ [cell('2026-10-30T01:00:00Z')]: figure(40, 4), [cell('2026-10-30T02:00:00Z')]: figure(20, 2) }),
      );
      await world.meter.refresh(WEEK, NOW, LOGINS);

      world.holds('f1', cells({ [cell('2026-10-30T02:00:00Z')]: figure(20, 2) }, at('2026-10-30T01:00:00Z')));
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(spentOn(world)).eql({ usdMicros: 60, unpriced: 0, requests: 6, partial: false });
    });

    it('should keep a ferret that left the list (archived, gone) until its cells are older than the week', async () => {
      const world = new World();
      world.add('f1');
      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z')]: figure(40, 4) }));
      await world.meter.refresh(WEEK, NOW, LOGINS);

      world.ferrets = [];
      await world.meter.refresh(WEEK, NOW, LOGINS);
      should(spentOn(world).usdMicros).equal(40);

      // Eight days on, the cells are older than the week and let go.
      await world.meter.refresh(WEEK, at('2026-11-07T12:00:00Z'), LOGINS);
      should(world.meter.spent(LOGINS, DAY.start, DAY.end).usdMicros).equal(0);
    });

    it('should keep the old cells when a new conversation in the same ferret starts a shorter fold', async () => {
      const world = new World();
      world.add('f1');
      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z')]: figure(11_400_000, 12) }));
      await world.meter.refresh(WEEK, NOW, LOGINS);

      world.holds('f1', cells({ [cell('2026-10-30T09:00:00Z')]: figure(60_000, 1) }));
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(spentOn(world).usdMicros).equal(11_460_000);
    });

    it('should keep what a transcript that was cut or shortened had already counted', async () => {
      const world = new World();
      world.add('f1');
      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z')]: figure(11_400_000, 12) }));
      await world.meter.refresh(WEEK, NOW, LOGINS);

      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z')]: figure(570_000, 1) }));
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(spentOn(world).usdMicros).equal(11_400_000);
    });

    it('should take a cell over when it holds as many requests at another price (a corrected request)', async () => {
      const world = new World();
      world.add('f1');
      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z')]: figure(500, 3, 3) }));
      await world.meter.refresh(WEEK, NOW, LOGINS);
      should(spentOn(world)).eql({ usdMicros: 500, unpriced: 3, requests: 3, partial: false });

      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z')]: figure(900, 3, 0) }));
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(spentOn(world)).eql({ usdMicros: 900, unpriced: 0, requests: 3, partial: false });
    });

    it('should drop a cell with no login once a whole read states every login', async () => {
      const world = new World();
      world.add('f1');
      world.holds(
        'f1',
        cells({ [cell('2026-10-30T01:00:00Z', '')]: figure(50), [cell('2026-10-30T07:00:00Z')]: figure(4) }),
      );
      await world.meter.refresh(WEEK, NOW, LOGINS);
      should(spentOn(world)).eql({ usdMicros: 4, unpriced: 0, requests: 1, partial: true });

      world.holds('f1', cells({ [cell('2026-10-30T07:00:00Z')]: figure(4) }));
      await world.meter.refresh(WEEK, NOW, LOGINS);
      should(spentOn(world).partial).be.false();
    });

    it('should read a first read that lost cells at the cap as PARTIAL, and a later growth of the same fold as whole', async () => {
      const world = new World();
      world.add('f1');
      world.holds('f1', cells({ [cell('2026-10-30T06:00:00Z')]: figure(3) }, at('2026-10-30T02:00:00Z')));
      await world.meter.refresh(WEEK, NOW, LOGINS);
      should(spentOn(world).partial).be.true();

      // The same loss before the day began is not this day's.
      const other = new World();
      other.add('f1');
      other.holds('f1', cells({ [cell('2026-10-30T06:00:00Z')]: figure(3) }, at('2026-10-29T02:00:00Z')));
      await other.meter.refresh(WEEK, NOW, LOGINS);
      should(spentOn(other).partial).be.false();

      // And what the fold drops later, that this meter already holds, is not lost.
      const kept = new World();
      kept.add('f1');
      kept.holds('f1', cells({ [cell('2026-10-30T02:00:00Z')]: figure(1), [cell('2026-10-30T06:00:00Z')]: figure(3) }));
      await kept.meter.refresh(WEEK, NOW, LOGINS);
      kept.holds('f1', cells({ [cell('2026-10-30T06:00:00Z')]: figure(3) }, at('2026-10-30T02:00:00Z')));
      await kept.meter.refresh(WEEK, NOW, LOGINS);
      should(spentOn(kept)).eql({ usdMicros: 4, unpriced: 0, requests: 2, partial: false });
    });
  });

  describe('when it is not sure', () => {
    it('should read a ferret the reader has not read yet as PARTIAL, never as a free one', async () => {
      const world = new World();
      world.add('f1');
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(spentOn(world)).eql({ usdMicros: 0, unpriced: 0, requests: 0, partial: true });
      should(world.asked).eql([['f1']]);
    });

    it('should read a ferret read only in part as PARTIAL and still count what was read', async () => {
      const world = new World();
      world.add('f1');
      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z')]: figure(20) }), 'partial');
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(spentOn(world)).eql({ usdMicros: 20, unpriced: 0, requests: 1, partial: true });
    });

    it('should keep what a ferret gave before when the reader cannot give it this time, and read PARTIAL', async () => {
      const world = new World();
      world.add('f1');
      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z')]: figure(20) }));
      await world.meter.refresh(WEEK, NOW, LOGINS);

      world.reads.delete('f1');
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(spentOn(world)).eql({ usdMicros: 20, unpriced: 0, requests: 1, partial: true });
    });

    it('should read every ferret as PARTIAL when the reader itself fails, and never reject', async () => {
      const world = new World();
      world.add('f1');
      world.failing = true;
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(world.meter.measured).be.true();
      should(spentOn(world).partial).be.true();
    });

    it('should read a call whose login could not be read as PARTIAL, and not count it on a login', async () => {
      const world = new World();
      world.add('f1');
      world.holds(
        'f1',
        cells({ [cell('2026-10-30T06:00:00Z', '')]: figure(50), [cell('2026-10-30T07:00:00Z')]: figure(4) }),
      );
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(spentOn(world)).eql({ usdMicros: 4, unpriced: 0, requests: 1, partial: true });
    });

    it('should read a period that reaches back past the seven days a fold keeps as PARTIAL', async () => {
      const world = new World();
      world.add('f1');
      world.holds('f1', cells({ [cell('2026-11-03T06:00:00Z')]: figure(4) }));
      // A daylight-saving week is 169 hours: its first hour is older than the fold's seven days.
      const now = at('2026-11-08T00:30:00Z');
      const start = at('2026-11-01T00:00:00Z');
      await world.meter.refresh(start, now, LOGINS);

      should(world.meter.spent(LOGINS, start, now + 1).partial).be.true();
      should(world.meter.spent(LOGINS, at('2026-11-05T00:00:00Z'), now + 1).partial).be.false();
    });

    it('should flag EVERY login the ferret ever ran on, not only the one it runs on now', async () => {
      const world = new World();
      world.add('f1', 'home');
      world.histories.set('f1', ['liftoff', 'home']);
      // It moved from liftoff to home and has not been read yet.
      await world.meter.refresh(WEEK, NOW, new Set(['liftoff', 'home']));

      should(spentOn(world).partial).be.true();
      should(world.meter.spent(new Set(['other']), DAY.start, DAY.end).partial).be.false();
    });

    it('should flag every budgeted login while a ferret has a login history that cannot be read, and still read it', async () => {
      const world = new World();
      world.add('f1', 'home');
      world.histories.delete('f1');
      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z', 'home')]: figure(4) }));
      await world.meter.refresh(WEEK, NOW, new Set(['liftoff', 'home']));

      should(world.asked).eql([['f1']]);
      should(spentOn(world).partial).be.true();
    });

    it('should read a ferret that is on another login only, and none that never ran on a budgeted one', async () => {
      const world = new World();
      world.add('on-budget');
      world.add('elsewhere', 'home');
      world.add('nowhere', 'home');
      world.histories.set('nowhere', ['home']);
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(world.asked).eql([['on-budget']]);
      should(spentOn(world).partial).be.true();
      // A ferret that never ran on a budgeted login does not make it partial.
      const quiet = new World();
      quiet.add('elsewhere', 'home');
      await quiet.meter.refresh(WEEK, NOW, LOGINS);
      should(spentOn(quiet).partial).be.false();
    });

    it('should not ask again for a stopped ferret that was read whole and has not changed since', async () => {
      const world = new World();
      world.add('done', 'liftoff', false, 7);
      world.holds('done', cells({ [cell('2026-10-30T01:00:00Z')]: figure(20) }));
      await world.meter.refresh(WEEK, NOW, LOGINS);
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(world.asked).eql([['done']]);
      should(spentOn(world)).eql({ usdMicros: 20, unpriced: 0, requests: 1, partial: false });

      // Resumed (its state changed): asked for again.
      world.ferrets = [{ id: 'done', login: 'liftoff', running: true, changedAtMs: 9 }];
      await world.meter.refresh(WEEK, NOW, LOGINS);
      should(world.asked).eql([['done'], ['done']]);
    });
  });

  describe('a stopped ferret is settled only on a read that began after its last change', () => {
    const STOPPED_AT = at('2026-10-30T11:59:00Z');

    it('should not settle on a read that began BEFORE the ferret stopped: it reads PARTIAL and is asked again', async () => {
      const world = new World();
      world.add('f1', 'liftoff', false, STOPPED_AT);
      // The reader looked 2 minutes ago, while it still ran: it holds $2.85, and the ferret spent more in its last minute.
      world.holds('f1', cells({ [cell('2026-10-30T11:00:00Z')]: figure(2_850_000, 2) }), 'read', STOPPED_AT - 60_000);
      await world.meter.refresh(WEEK, NOW, LOGINS);
      should(spentOn(world)).eql({ usdMicros: 2_850_000, unpriced: 0, requests: 2, partial: true });

      await world.meter.refresh(WEEK, NOW, LOGINS);
      should(world.asked).eql([['f1'], ['f1']]);

      // A read that began after the stop holds the rest: whole, and settled.
      world.holds('f1', cells({ [cell('2026-10-30T11:00:00Z')]: figure(11_400_000, 5) }), 'read', STOPPED_AT + 5_000);
      await world.meter.refresh(WEEK, NOW, LOGINS);
      await world.meter.refresh(WEEK, NOW, LOGINS);
      should(spentOn(world)).eql({ usdMicros: 11_400_000, unpriced: 0, requests: 5, partial: false });
      should(world.asked).eql([['f1'], ['f1'], ['f1']]);
    });

    it('should not settle on a read that says it is only in part, even one that began after the stop', async () => {
      const world = new World();
      world.add('f1', 'liftoff', false, STOPPED_AT);
      world.holds('f1', cells({ [cell('2026-10-30T11:00:00Z')]: figure(20) }), 'partial', STOPPED_AT + 5_000);
      await world.meter.refresh(WEEK, NOW, LOGINS);
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(spentOn(world).partial).be.true();
      should(world.asked).eql([['f1'], ['f1']]);
    });

    it('should never settle when the reader does not say when its read began', async () => {
      const world = new World();
      world.add('f1', 'liftoff', false, STOPPED_AT);
      world.holds('f1', cells({ [cell('2026-10-30T11:00:00Z')]: figure(20) }), 'read', null);
      await world.meter.refresh(WEEK, NOW, LOGINS);
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(spentOn(world).partial).be.true();
      should(world.asked).eql([['f1'], ['f1']]);
    });

    it('should call a RUNNING ferret whole on a read of any time (it is asked for again anyway)', async () => {
      const world = new World();
      world.add('f1', 'liftoff', true, STOPPED_AT);
      world.holds('f1', cells({ [cell('2026-10-30T11:00:00Z')]: figure(20) }), 'read', STOPPED_AT - 60_000);
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(spentOn(world).partial).be.false();
    });
  });

  describe('a stop does not turn the login to "at least" at once', () => {
    const STOPPED_AT = at('2026-10-30T11:59:30Z');

    it('should keep a ferret that was whole while it ran whole for a while after its stop, and settle it only on a read after the stop', async () => {
      const world = new World();
      world.add('f1');
      world.holds('f1', cells({ [cell('2026-10-30T11:00:00Z')]: figure(20) }), 'read', STOPPED_AT - 30_000);
      await world.meter.refresh(WEEK, STOPPED_AT - 10_000, LOGINS);
      should(spentOn(world).partial).be.false();

      // It stops; the reader still holds the read from before. One check later: still whole, but not settled (asked again).
      world.ferrets = [{ id: 'f1', login: 'liftoff', running: false, changedAtMs: STOPPED_AT }];
      await world.meter.refresh(WEEK, STOPPED_AT + 20_000, LOGINS);
      should(spentOn(world).partial).be.false();
      await world.meter.refresh(WEEK, STOPPED_AT + 80_000, LOGINS);
      should(world.asked).eql([['f1'], ['f1'], ['f1']]);

      // The grace is over (150 s) with no read after the stop: the amount reads at least.
      await world.meter.refresh(WEEK, STOPPED_AT + 200_000, LOGINS);
      should(spentOn(world).partial).be.true();

      // A read after the stop: whole and settled.
      world.holds('f1', cells({ [cell('2026-10-30T11:00:00Z')]: figure(900) }), 'read', STOPPED_AT + 100_000);
      await world.meter.refresh(WEEK, STOPPED_AT + 230_000, LOGINS);
      await world.meter.refresh(WEEK, STOPPED_AT + 260_000, LOGINS);
      should(spentOn(world)).eql({ usdMicros: 900, unpriced: 0, requests: 1, partial: false });
      should(world.asked).have.length(5);
    });

    it('should not call a ferret whole after a stop when it was only in part while it ran', async () => {
      const world = new World();
      world.add('f1');
      world.holds('f1', cells({ [cell('2026-10-30T11:00:00Z')]: figure(20) }), 'partial', STOPPED_AT - 30_000);
      await world.meter.refresh(WEEK, STOPPED_AT - 10_000, LOGINS);
      world.ferrets = [{ id: 'f1', login: 'liftoff', running: false, changedAtMs: STOPPED_AT }];
      world.holds('f1', cells({ [cell('2026-10-30T11:00:00Z')]: figure(20) }), 'read', STOPPED_AT - 20_000);
      await world.meter.refresh(WEEK, STOPPED_AT + 20_000, LOGINS);

      should(spentOn(world).partial).be.true();
    });

    it('should ask again for a ferret that stopped, ran and stopped again between two checks (it changed again)', async () => {
      const world = new World();
      world.add('f1', 'liftoff', false, STOPPED_AT);
      world.holds('f1', cells({ [cell('2026-10-30T11:00:00Z')]: figure(20) }), 'read', STOPPED_AT + 5_000);
      await world.meter.refresh(WEEK, STOPPED_AT + 10_000, LOGINS);
      await world.meter.refresh(WEEK, STOPPED_AT + 40_000, LOGINS);
      should(world.asked).eql([['f1']]);

      // Resumed and stopped again before the next check: only the state time says so.
      world.ferrets = [{ id: 'f1', login: 'liftoff', running: false, changedAtMs: STOPPED_AT + 50_000 }];
      await world.meter.refresh(WEEK, STOPPED_AT + 70_000, LOGINS);
      should(world.asked).eql([['f1'], ['f1']]);
    });

    it('should not stay in doubt for a stop dated by a wrong clock, far in the future', async () => {
      const world = new World();
      world.add('f1', 'liftoff', false, at('2099-01-01T00:00:00Z'));
      world.holds('f1', cells({ [cell('2026-10-30T11:00:00Z')]: figure(20) }), 'read', NOW);
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(spentOn(world).partial).be.false();
    });
  });

  describe('a login history that was corrected after the first read', () => {
    it('should drop the old login after a correction when the file is read in more than one bite', async () => {
      const world = new World();
      world.add('f1', 'work');
      world.histories.set('f1', ['work']);
      const both = new Set(['work', 'home']);
      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z', 'work')]: figure(11_400_000, 400) }), 'partial');
      await world.meter.refresh(WEEK, NOW, both);

      // Corrected: it ran on home. The next read is a bite of a bigger file: home 400 so far.
      world.histories.set('f1', ['home']);
      world.ferrets = [{ id: 'f1', login: 'home', running: true, changedAtMs: 5 }];
      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z', 'home')]: figure(5_700_000, 200) }), 'partial');
      await world.meter.refresh(WEEK, NOW, both);
      // Now both are kept (the read in part is not enough to drop anything).
      should(world.meter.spent(new Set(['work']), DAY.start, DAY.end).usdMicros).equal(11_400_000);

      // The read is whole at last: home 800 requests; work had 400 and the new read no longer has it.
      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z', 'home')]: figure(11_400_000, 800) }), 'read');
      await world.meter.refresh(WEEK, NOW, both);

      should(world.meter.spent(new Set(['work']), DAY.start, DAY.end).usdMicros).equal(0);
      should(world.meter.spent(new Set(['home']), DAY.start, DAY.end).usdMicros).equal(11_400_000);
    });

    it('should keep two models of the same quarter hour apart: only the model the new read holds is moved', async () => {
      const world = new World();
      world.add('f1', 'home');
      world.histories.set('f1', ['work']);
      const both = new Set(['work', 'home']);
      world.holds(
        'f1',
        cells({
          [cell('2026-10-30T01:00:00Z', 'work', 'model-a')]: figure(100, 4),
          [cell('2026-10-30T01:00:00Z', 'work', 'model-b')]: figure(70, 3),
        }),
      );
      await world.meter.refresh(WEEK, NOW, both);

      // Corrected: the requests of model-a ran on home; model-b is not in the new read at all.
      world.histories.set('f1', ['work', 'home']);
      world.ferrets = [{ id: 'f1', login: 'home', running: true, changedAtMs: 5 }];
      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z', 'home', 'model-a')]: figure(100, 4) }));
      await world.meter.refresh(WEEK, NOW, both);

      should(world.meter.spent(new Set(['work']), DAY.start, DAY.end).usdMicros).equal(70);
      should(world.meter.spent(new Set(['home']), DAY.start, DAY.end).usdMicros).equal(100);
    });

    it('should not count the same requests on two logins', async () => {
      const world = new World();
      world.add('f1', 'home');
      world.histories.set('f1', ['work']);
      const both = new Set(['work', 'home']);
      // First read: the ferret was believed to run on work.
      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z', 'work')]: figure(11_400_000, 200) }));
      await world.meter.refresh(WEEK, NOW, both);
      should(world.meter.spent(new Set(['work']), DAY.start, DAY.end).usdMicros).equal(11_400_000);

      // The move was recorded afterwards: the same 200 requests ran on home.
      world.histories.set('f1', ['home']);
      world.ferrets = [{ id: 'f1', login: 'home', running: true, changedAtMs: 5 }];
      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z', 'home')]: figure(11_400_000, 200) }));
      await world.meter.refresh(WEEK, NOW, both);

      should(world.meter.spent(new Set(['work']), DAY.start, DAY.end).usdMicros).equal(0);
      should(world.meter.spent(new Set(['home']), DAY.start, DAY.end).usdMicros).equal(11_400_000);
    });

    it('should keep the old login when the new read holds FEWER requests of that quarter hour (a read from the start)', async () => {
      const world = new World();
      world.add('f1', 'home');
      world.histories.set('f1', ['work', 'home']);
      const both = new Set(['work', 'home']);
      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z', 'work')]: figure(11_400_000, 200) }));
      await world.meter.refresh(WEEK, NOW, both);

      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z', 'home')]: figure(100_000, 2) }), 'partial');
      await world.meter.refresh(WEEK, NOW, both);

      should(world.meter.spent(new Set(['work']), DAY.start, DAY.end).usdMicros).equal(11_400_000);
    });

    it('should keep a login that the new read still holds', async () => {
      const world = new World();
      world.add('f1', 'home');
      world.histories.set('f1', ['work', 'home']);
      const both = new Set(['work', 'home']);
      world.holds('f1', cells({ [cell('2026-10-30T01:00:00Z', 'work')]: figure(100, 2) }));
      await world.meter.refresh(WEEK, NOW, both);
      world.holds(
        'f1',
        cells({
          [cell('2026-10-30T01:00:00Z', 'work')]: figure(100, 2),
          [cell('2026-10-30T01:00:00Z', 'home')]: figure(50, 1),
        }),
      );
      await world.meter.refresh(WEEK, NOW, both);

      should(world.meter.spent(new Set(['work']), DAY.start, DAY.end).usdMicros).equal(100);
      should(world.meter.spent(new Set(['home']), DAY.start, DAY.end).usdMicros).equal(50);
    });
  });

  describe('a line dated in the future', () => {
    it('should make the amount PARTIAL: the fold moved its week edge past the real week and the cells before it are gone', async () => {
      const world = new World();
      world.add('f1');
      // The ferret wrote a line dated 2099; the fold then dropped everything older than its week, so only that cell is left.
      world.holds('f1', cells({ [cell('2099-01-01T00:00:00Z')]: figure(11_400_000, 5) }));
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(spentOn(world)).eql({ usdMicros: 0, unpriced: 0, requests: 0, partial: true });
    });

    it('should not call a ferret with a cell a little ahead of the clock unsure', async () => {
      const world = new World();
      world.add('f1');
      world.holds('f1', cells({ [cell('2026-10-30T12:10:00Z')]: figure(5, 1) }));
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(spentOn(world, DAY.start, DAY.end).partial).be.false();
    });
  });

  describe('the archive', () => {
    it('should say PARTIAL while the list of archived ferrets is not known, and read it once it is', async () => {
      const world = new World();
      world.archive = undefined;
      await world.meter.refresh(WEEK, NOW, LOGINS);
      should(spentOn(world).partial).be.true();

      world.archive = [];
      await world.meter.refresh(WEEK, NOW, LOGINS);
      should(spentOn(world).partial).be.false();
    });

    it('should read the archived ferrets of this week, newest archived first, and count them', async () => {
      const world = new World();
      world.archive = ['gone-1', 'gone-2'];
      for (const id of world.archive) {
        world.histories.set(id, ['liftoff']);
        world.holds(id, cells({ [cell('2026-10-30T03:00:00Z')]: figure(5) }));
      }
      await world.meter.refresh(WEEK, NOW, LOGINS);
      // The first pass asked for them: they are partial until read whole, then counted.
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(world.asked.flat()).containEql('gone-1');
      should(spentOn(world).usdMicros).equal(10);
    });

    it('should ask Ferrets only for the ferrets archived since the week began', async () => {
      const world = new World();
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(world.archiveSince).eql([NOW - 7 * 24 * 3_600_000 - (NOW % 900_000)]);
    });

    it('should not let archived ferrets on other logins use up the reads of one look', async () => {
      const world = new World();
      const others = Array.from({ length: 300 }, (_unused, index) => `other-${String(index)}`);
      world.archive = [...others, 'mine'];
      for (const id of others) world.histories.set(id, ['home']);
      world.histories.set('mine', ['liftoff']);
      world.holds('mine', cells({ [cell('2026-10-30T03:00:00Z')]: figure(5) }));
      await world.meter.refresh(WEEK, NOW, LOGINS);
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(world.asked.flat()).containEql('mine');
      should(spentOn(world)).eql({ usdMicros: 5, unpriced: 0, requests: 1, partial: false });
    });

    it('should ask the reader about a bounded number of archived ferrets at a time, and finish them on the next looks', async () => {
      const world = new World();
      world.archive = Array.from({ length: 70 }, (_unused, index) => `gone-${String(index)}`);
      for (const id of world.archive) {
        world.histories.set(id, ['liftoff']);
        world.holds(id, cells({ [cell('2026-10-30T03:00:00Z')]: figure(1) }));
      }
      await world.meter.refresh(WEEK, NOW, LOGINS);
      should(world.asked.flat()).have.length(64);
      should(spentOn(world).partial).be.true();

      await world.meter.refresh(WEEK, NOW, LOGINS);
      await world.meter.refresh(WEEK, NOW, LOGINS);
      should(spentOn(world)).eql({ usdMicros: 70, unpriced: 0, requests: 70, partial: false });
    });

    it('should not read an archived ferret that never ran on a budgeted login', async () => {
      const world = new World();
      world.archive = ['elsewhere'];
      world.histories.set('elsewhere', ['home']);
      await world.meter.refresh(WEEK, NOW, LOGINS);
      await world.meter.refresh(WEEK, NOW, LOGINS);

      should(world.asked.flat()).not.containEql('elsewhere');
      should(spentOn(world).partial).be.false();
    });
  });

  it('should count only cells inside the span, the first bucket of the period included and its end excluded', async () => {
    const world = new World();
    world.add('f1');
    world.holds(
      'f1',
      cells({
        [`${String(DAY.start - WINDOW_BUCKET_MS)}|liftoff|m`]: figure(1),
        [`${String(DAY.start)}|liftoff|m`]: figure(2),
        [`${String(DAY.end - WINDOW_BUCKET_MS)}|liftoff|m`]: figure(4),
        [`${String(DAY.end)}|liftoff|m`]: figure(8),
      }),
    );
    await world.meter.refresh(WEEK, NOW, LOGINS);

    should(spentOn(world).usdMicros).equal(6);
  });
});
