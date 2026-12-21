import { describe, it } from 'bun:test';
import should from 'should';
import type { MachineRaise } from '../../daemon/lib/machine-notices.ts';
import {
  SWEEP_DAEMON_LATE_MS,
  SWEEP_FAILING_REF,
  SWEEP_SILENT_REF,
  SweepSilence,
} from '../../daemon/lib/sweep-silence.ts';
import { SWEEP_NOTICE_TIMEOUT_MS, SweepPulse } from '../../daemon/lib/sweep-watch.ts';

const MIN = 60_000;
// 2026-12-21 14:00 Pacific (22:00 UTC), PST.
const WALL = Date.parse('2026-12-21T22:00:00.000Z');

function world(options: { cadence?: number; configured?: () => Promise<number>; armedAtStart?: boolean } = {}) {
  const clock = { mono: 1_000, wall: WALL };
  const pulse = new SweepPulse(() => clock.mono);
  const writes: string[] = [];
  const raised: MachineRaise[] = [];
  const fail = { raise: false, resolve: false, hang: false };
  // A write the test holds in flight, and the notices standing in the agenda once writes land.
  const hold: { raise?: Promise<void>; resolve?: Promise<void> } = {};
  const open = new Set<string>();
  const timers: { at: number; action: () => void; live: boolean }[] = [];
  const state = { armed: true, blocked: 0, delay: false };
  const journal: string[] = [];
  const watch = new SweepSilence({
    pulse,
    notices: {
      raiseOrUpdate: async (ref, request) => {
        if (fail.hang) return await new Promise<never>(() => undefined);
        if (fail.raise) throw new Error('the agenda refused');
        await hold.raise;
        writes.push(`raise ${ref}`);
        open.add(ref);
        raised.push(request);
      },
      resolve: async ref => {
        await hold.resolve;
        if (fail.resolve) throw new Error('the agenda refused');
        writes.push(`resolve ${ref}`);
        open.delete(ref);
      },
    },
    configuredCadenceMs: options.configured ?? (async () => MIN),
    blockedMs: () => state.blocked,
    holdIsDelay: () => state.delay,
    armed: () => state.armed,
    nowMs: () => clock.wall,
    after: (ms, action) => {
      const timer = { at: clock.mono + ms, action, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    journal: type => void journal.push(type),
  });
  if (options.armedAtStart !== false) {
    pulse.armed();
    if (options.cadence !== undefined) pulse.armedWith(options.cadence);
  }
  const advance = (ms: number): void => {
    clock.mono += ms;
    clock.wall += ms;
  };
  const sweep = (succeeded = true): void => {
    pulse.begin();
    pulse.end(succeeded);
  };
  const fire = (): void => {
    for (const timer of timers) if (timer.live && timer.at <= clock.mono) timer.action();
  };
  return { pulse, watch, writes, raised, fail, hold, open, state, journal, advance, sweep, fire };
}

/** Looks every 15 s for `ms`, with a sweep every `every` ms when asked. */
async function pass(w: ReturnType<typeof world>, ms: number, every?: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += 15_000) {
    w.advance(15_000);
    if (every !== undefined && (elapsed + 15_000) % every === 0) w.sweep();
    await w.watch.look();
  }
}

describe('the sweep pulse beats', () => {
  it('should read nothing before the loop is armed, and count the idle time from the arm', () => {
    const w = world({ armedAtStart: false });
    should(w.pulse.isArmed()).be.false();
    should(w.pulse.idleMs()).be.undefined();
    should(w.pulse.cadenceMs()).be.undefined();
    w.advance(MIN);
    w.pulse.armed();
    w.advance(30_000);
    w.pulse.armed();
    should(w.pulse.isArmed()).be.true();
    should(w.pulse.idleMs()).equal(30_000);
  });

  it('should count idle time from the last end, and none while a sweep runs', () => {
    const w = world({ cadence: MIN });
    w.advance(MIN);
    w.sweep();
    w.advance(10_000);
    should(w.pulse.idleMs()).equal(10_000);
    w.pulse.begin();
    should(w.pulse.idleMs()).be.undefined();
    should(w.pulse.cadenceMs()).equal(MIN);
  });

  it('should count failures in a row from the first, and a good sweep clears them', () => {
    const w = world();
    should(w.pulse.failedInARow()).equal(0);
    should(w.pulse.failingForMs()).equal(0);
    w.sweep(false);
    w.advance(MIN);
    w.sweep(false);
    w.advance(MIN);
    should(w.pulse.failedInARow()).equal(2);
    should(w.pulse.failingForMs()).equal(2 * MIN);
    w.sweep(true);
    should(w.pulse.failedInARow()).equal(0);
    should(w.pulse.failingForMs()).equal(0);
  });
});

describe('a silent sweep', () => {
  for (const interval of [1, 15]) {
    it(`should say nothing while a sweep ends on time at a ${interval} min interval`, async () => {
      const w = world({ cadence: interval * MIN });
      await pass(w, 60 * MIN, interval * MIN);
      // Only the boot close of what a last run may have left: nothing is raised.
      should(w.writes.filter(write => write.startsWith('raise'))).eql([]);
    });
  }

  it('should raise ONE notice once nothing ended within the interval and two minutes, counted from the arm, and never again', async () => {
    const w = world({ cadence: MIN });
    await pass(w, 3 * MIN);
    should(w.writes).eql([]);
    await pass(w, 30_000);
    should(w.writes).eql([`raise ${SWEEP_SILENT_REF}`]);
    should(w.raised[0]?.notice).be.true();
    should(w.raised[0]?.subject).match(
      /No Warden sweep has finished for 3 min since 14:00 PST; restart the daemon if it stays\./u,
    );
    await pass(w, 10 * MIN);
    should(w.writes).eql([`raise ${SWEEP_SILENT_REF}`]);
    should(w.journal).containEql('warden.sweep_silent_raised');
  });

  it('should read the interval from the settings when the timer never armed, and the slowest when they cannot be read', async () => {
    const settings = world({ configured: async () => 5 * MIN });
    await pass(settings, 7 * MIN);
    should(settings.writes).eql([]);
    await pass(settings, 30_000);
    should(settings.writes).eql([`raise ${SWEEP_SILENT_REF}`]);

    const unreadable = world({
      configured: async () => {
        throw new Error('no settings');
      },
    });
    await pass(unreadable, 17 * MIN);
    should(unreadable.writes).eql([]);
    await pass(unreadable, 30_000);
    should(unreadable.writes).eql([`raise ${SWEEP_SILENT_REF}`]);
  });

  it('should say nothing before the loop is armed, nor while a sweep runs (the stuck watch owns that)', async () => {
    const early = world({ armedAtStart: false });
    await pass(early, 30 * MIN);
    should(early.writes).eql([]);
    const running = world({ cadence: MIN });
    running.pulse.begin();
    await pass(running, 30 * MIN);
    should(running.writes).eql([]);
  });

  it('should close only after a sweep completed OK, and not on one that failed', async () => {
    const w = world({ cadence: MIN });
    await pass(w, 4 * MIN);
    should(w.writes).eql([`raise ${SWEEP_SILENT_REF}`]);
    w.sweep(false);
    await w.watch.look();
    should(w.writes).eql([`raise ${SWEEP_SILENT_REF}`]);
    w.sweep(true);
    await w.watch.look();
    should(w.writes).eql([`raise ${SWEEP_SILENT_REF}`, `resolve ${SWEEP_SILENT_REF}`, `resolve ${SWEEP_FAILING_REF}`]);
    should(w.journal).containEql('warden.sweep_silent_closed');
    await w.watch.look();
    should(w.writes).have.length(3);
  });

  it('should resolve what the last run may have left at the first good sweep (boot is maybe raised), and retry a failed resolve', async () => {
    const w = world({ cadence: MIN });
    w.sweep(true);
    w.fail.resolve = true;
    await w.watch.look();
    should(w.writes).eql([]);
    should(w.journal).containEql('warden.sweep_silent_close_failed');
    w.fail.resolve = false;
    await w.watch.look();
    should(w.writes).eql([`resolve ${SWEEP_SILENT_REF}`, `resolve ${SWEEP_FAILING_REF}`]);
  });

  it('should raise again at the next look when the write failed or was late', async () => {
    const w = world({ cadence: MIN });
    w.fail.raise = true;
    await pass(w, 4 * MIN);
    should(w.writes).eql([]);
    should(w.journal).containEql('warden.sweep_silent_raise_failed');
    w.fail.raise = false;
    await pass(w, 15_000);
    should(w.writes).eql([`raise ${SWEEP_SILENT_REF}`]);

    const slow = world({ cadence: MIN });
    slow.fail.hang = true;
    slow.advance(4 * MIN);
    const looking = slow.watch.look();
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    slow.advance(SWEEP_NOTICE_TIMEOUT_MS);
    slow.fire();
    await looking;
    should(slow.writes).eql([]);
    slow.fail.hang = false;
    await slow.watch.look();
    should(slow.writes).eql([`raise ${SWEEP_SILENT_REF}`]);
  });

  it('should write nothing once disarmed, not even a close', async () => {
    const w = world({ cadence: MIN });
    w.advance(4 * MIN);
    w.state.armed = false;
    await w.watch.look();
    should(w.writes).eql([]);
    w.state.armed = true;
    w.sweep(true);
    w.state.armed = false;
    await w.watch.look();
    should(w.writes).eql([]);
  });

  it('should refuse a write when disarming starts between the look and the write', async () => {
    let asked = 0;
    const flip = world({ cadence: MIN });
    flip.advance(4 * MIN);
    // armed() answers yes to the look and no to the write
    const original = flip.state;
    Object.defineProperty(original, 'armed', {
      get: () => {
        asked += 1;
        return asked === 1;
      },
    });
    await flip.watch.look();
    should(flip.writes).eql([]);
  });
});

describe('failing sweeps', () => {
  it('should say nothing for two failures, ONE notice for the third, and never again while it stands', async () => {
    const w = world({ cadence: MIN });
    w.sweep(false);
    w.sweep(false);
    await w.watch.look();
    should(w.writes).eql([]);
    w.sweep(false);
    await w.watch.look();
    should(w.writes).eql([`raise ${SWEEP_FAILING_REF}`]);
    should(w.raised[0]?.subject).match(
      /The last 3 Warden sweeps all failed, since 14:00 PST; restart the daemon if it stays\./u,
    );
    w.sweep(false);
    await w.watch.look();
    await w.watch.look();
    should(w.writes).eql([`raise ${SWEEP_FAILING_REF}`]);
  });

  it('should close on a good sweep', async () => {
    const w = world({ cadence: MIN });
    for (let run = 0; run < 3; run += 1) w.sweep(false);
    await w.watch.look();
    w.sweep(true);
    await w.watch.look();
    should(w.writes).eql([`raise ${SWEEP_FAILING_REF}`, `resolve ${SWEEP_SILENT_REF}`, `resolve ${SWEEP_FAILING_REF}`]);
    should(w.journal).containEql('warden.sweep_failing_closed');
  });

  it('should carry no pane text, path or secret in what it says', async () => {
    const w = world({ cadence: MIN });
    for (let run = 0; run < 3; run += 1) w.sweep(false);
    await w.watch.look();
    const said = JSON.stringify(w.raised);
    should(said).not.match(/[/\\]|token|secret|password/iu);
  });
});

describe('a daemon that is late, not Warden', () => {
  it('should raise nothing while the machine hold reads delay, and say so in the status', async () => {
    const w = world({ cadence: MIN });
    w.state.delay = true;
    await pass(w, 5 * MIN);
    should(w.writes).eql([]);
    const read = await w.watch.read();
    should(read.state).equal('overloaded');
    should(read.sentence).match(/late because the daemon is overloaded/u);
  });

  it('should raise nothing when the loop was blocked 30 s since the last look, nor at the one look after it', async () => {
    const late = world({ cadence: MIN });
    await pass(late, 3 * MIN);
    late.state.blocked += SWEEP_DAEMON_LATE_MS;
    await pass(late, 30_000);
    should(late.writes).eql([]);
    await pass(late, 15_000);
    should(late.writes).eql([`raise ${SWEEP_SILENT_REF}`]);
  });

  it('should not be late for a loop blocked less than 30 s', async () => {
    const w = world({ cadence: MIN });
    await pass(w, 3 * MIN);
    w.state.blocked += SWEEP_DAEMON_LATE_MS - 1;
    await pass(w, 30_000);
    should(w.writes).eql([`raise ${SWEEP_SILENT_REF}`]);
  });
});

describe('what the status says', () => {
  it('should say nothing before the loop is armed, and ok for a sweep on time', async () => {
    const early = world({ armedAtStart: false });
    should(await early.watch.read()).eql({ armed: false, state: 'ok' });
    const w = world({ cadence: MIN });
    w.sweep();
    should(await w.watch.read()).eql({ armed: true, state: 'ok' });
  });

  it('should say quiet for a running sweep with no progress for five minutes (the stuck watch’s case)', async () => {
    const w = world({ cadence: MIN });
    w.pulse.begin();
    w.advance(6 * MIN);
    const read = await w.watch.read();
    should(read.state).equal('quiet');
    should(read.sentence).match(/no progress for 6 min since 14:00 PST/u);
    should(read.since).equal(new Date(WALL).toISOString());
  });

  it('should say silent, then failing, each with its since', async () => {
    const silent = world({ cadence: MIN });
    silent.advance(5 * MIN);
    const read = await silent.watch.read();
    should(read.state).equal('silent');
    should(read.since).equal(new Date(WALL).toISOString());

    const failing = world({ cadence: MIN });
    for (let run = 0; run < 3; run += 1) failing.sweep(false);
    failing.advance(30_000);
    const failed = await failing.watch.read();
    should(failed.state).equal('failing');
    should(failed.sentence).match(/last 3 Warden sweeps all failed/u);
    should(failed.since).equal(new Date(WALL).toISOString());
  });
});

/** A promise the test settles by hand. */
function gate(): { promise: Promise<void>; release: () => void } {
  let release!: () => void;
  const promise = new Promise<void>(resolve => {
    release = resolve;
  });
  return { promise, release };
}
const turns = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

describe('a raise that lands late', () => {
  it('should leave no notice standing when a good sweep closed before the held write was released', async () => {
    const w = world({ cadence: MIN });
    const held = gate();
    w.hold.raise = held.promise;
    w.advance(4 * MIN);
    const looking = w.watch.look();
    await turns();
    w.advance(SWEEP_NOTICE_TIMEOUT_MS);
    w.fire();
    await looking;
    should(w.journal).containEql('warden.sweep_silent_raise_failed');
    // A good sweep completes and the next look closes (what may have landed).
    w.hold.raise = undefined;
    w.sweep(true);
    await w.watch.look();
    // The held write lands now, after the close.
    held.release();
    await turns();
    await w.watch.look();
    await w.watch.look();
    should([...w.open]).eql([]);
  });

  it('should clean up a held write that lands after the feature disarmed, though nothing else is written then', async () => {
    const w = world({ cadence: MIN });
    const held = gate();
    w.hold.raise = held.promise;
    w.advance(4 * MIN);
    const looking = w.watch.look();
    await turns();
    w.advance(SWEEP_NOTICE_TIMEOUT_MS);
    w.fire();
    await looking;
    w.state.armed = false;
    w.hold.raise = undefined;
    held.release();
    await turns();
    should([...w.open]).eql([]);
  });

  it('should not count a write that landed in time but after a disarm as standing', async () => {
    const w = world({ cadence: MIN });
    const held = gate();
    w.hold.raise = held.promise;
    w.advance(4 * MIN);
    const looking = w.watch.look();
    await turns();
    w.state.armed = false;
    held.release();
    await looking;
    should([...w.open]).eql([]);
    should(w.journal).not.containEql('warden.sweep_silent_raised');
  });

  it('should keep a landed notice that no sweep outdated, and say nothing more', async () => {
    const w = world({ cadence: MIN });
    const held = gate();
    w.hold.raise = held.promise;
    w.advance(4 * MIN);
    const looking = w.watch.look();
    await turns();
    held.release();
    await looking;
    should([...w.open]).eql([SWEEP_SILENT_REF]);
  });

  it('should leave a newer raise alone when an older write lands after a good sweep', async () => {
    const w = world({ cadence: MIN });
    const held = gate();
    w.hold.raise = held.promise;
    w.advance(4 * MIN);
    const looking = w.watch.look();
    await turns();
    w.advance(SWEEP_NOTICE_TIMEOUT_MS);
    w.fire();
    await looking;
    w.hold.raise = undefined;
    // Silent again at the next look: a newer raise supersedes the held one.
    await w.watch.look();
    should([...w.open]).eql([SWEEP_SILENT_REF]);
    w.sweep(true);
    held.release();
    await turns();
    // The newer raise owns the notice; the good sweep still closes it at the next look.
    await w.watch.look();
    should([...w.open]).eql([]);
  });
});

describe('a daemon that turns late during an awaited close', () => {
  it('should not raise when the loop was blocked 30 s while the boot close was in flight', async () => {
    const w2 = world({ cadence: MIN });
    // A good sweep ended, then four quiet minutes: the look closes the boot leftover first, then judges.
    w2.sweep(true);
    w2.advance(4 * MIN);
    const held = gate();
    w2.hold.resolve = held.promise;
    const looking = w2.watch.look();
    await turns();
    w2.state.blocked += SWEEP_DAEMON_LATE_MS;
    held.release();
    await looking;
    should(w2.writes.filter(write => write.startsWith('raise'))).eql([]);
    should((await w2.watch.read()).state).equal('overloaded');
  });

  it('should not raise when the hold turned to delay while the close was in flight', async () => {
    const w = world({ cadence: MIN });
    w.sweep(true);
    w.advance(4 * MIN);
    const held = gate();
    w.hold.resolve = held.promise;
    const looking = w.watch.look();
    await turns();
    w.state.delay = true;
    held.release();
    await looking;
    should(w.writes.filter(write => write.startsWith('raise'))).eql([]);
  });
});
