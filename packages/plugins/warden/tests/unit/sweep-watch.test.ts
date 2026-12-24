import { describe, it } from 'bun:test';
import should from 'should';
import type { MachineRaise } from '../../daemon/lib/machine-notices.ts';
import {
  SWEEP_NOTICE_TIMEOUT_MS,
  SWEEP_QUIET_MS,
  SWEEP_STUCK_REF,
  SweepPulse,
  SweepWatch,
} from '../../daemon/lib/sweep-watch.ts';

const MIN = 60_000;
// 2026-12-21 14:00 Pacific (22:00 UTC), PST.
const WALL = Date.parse('2026-12-21T22:00:00.000Z');

function world() {
  const clock = { mono: 1_000, wall: WALL };
  const pulse = new SweepPulse(() => clock.mono);
  const writes: string[] = [];
  const episodes: string[] = [];
  const raised: MachineRaise[] = [];
  const fail = {
    raise: false,
    resolve: false,
    hang: false,
    hangResolve: false,
    delayRaise: false,
    raiseThenThrow: false,
  };
  const lateResolves: (() => void)[] = [];
  const lateRaises: (() => void)[] = [];
  /** The notices as Asks would hold them: one per episode ever raised (a second raise of an episode changes nothing), closed by a resolve. */
  const board = { open: false, asks: new Map<string, 'open' | 'closed'>() };
  const timers: { at: number; action: () => void; live: boolean }[] = [];
  const state = { armed: true };
  const journal: string[] = [];
  const watch = new SweepWatch({
    pulse,
    notices: {
      raiseOnce: async (ref, request, episode) => {
        if (fail.hang) return await new Promise<never>(() => undefined);
        if (fail.delayRaise)
          await new Promise<void>(resolve => {
            lateRaises.push(resolve);
          });
        if (fail.raise) throw new Error('the agenda refused');
        writes.push(`raise ${ref}`);
        episodes.push(episode);
        // Asks: the second raise of an episode is answered with the ask it already holds, open or closed.
        if (!board.asks.has(episode)) {
          board.asks.set(episode, 'open');
          board.open = true;
          raised.push(request);
        }
        if (fail.raiseThenThrow) throw new Error('the answer was lost');
      },
      resolveEpisodes: async ref => {
        if (fail.hangResolve)
          await new Promise<void>(resolve => {
            lateResolves.push(resolve);
          });
        if (fail.resolve) throw new Error('the agenda refused');
        writes.push(`resolve ${ref}`);
        for (const key of board.asks.keys()) board.asks.set(key, 'closed');
        board.open = false;
      },
    },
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
  const advance = (ms: number): void => {
    clock.mono += ms;
    clock.wall += ms;
  };
  const fire = (): void => {
    for (const timer of timers) if (timer.live && timer.at <= clock.mono) timer.action();
  };
  return {
    pulse,
    watch,
    writes,
    episodes,
    raised,
    fail,
    state,
    journal,
    advance,
    fire,
    clock,
    lateResolves,
    lateRaises,
    board,
  };
}

describe('the sweep pulse', () => {
  it('should read no quiet time while no sweep runs, and the time since the last completed step while one does', () => {
    const w = world();
    should(w.pulse.quietMs()).be.undefined();
    w.pulse.begin();
    w.advance(3 * MIN);
    should(w.pulse.quietMs()).equal(3 * MIN);
    w.pulse.step();
    should(w.pulse.quietMs()).equal(0);
  });

  it('should count a step when its call settles, never when it starts, and keep the call’s own answer', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(4 * MIN);
    let release: (() => void) | undefined;
    const slow = w.pulse.completing(
      async (a: number) =>
        await new Promise<number>(resolve => {
          release = () => resolve(a + 1);
        }),
    );
    const pending = slow(1);
    should(w.pulse.quietMs()).equal(4 * MIN);
    release?.();
    should(await pending).equal(2);
    should(w.pulse.quietMs()).equal(0);
  });

  it('should count a failed step as a step too, and rethrow', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(MIN);
    await should(
      w.pulse.completing(async () => {
        throw new Error('no');
      })(),
    ).rejectedWith('no');
    should(w.pulse.quietMs()).equal(0);
  });

  it('should be quiet on purpose through an announced wait, and count the quiet again after it', () => {
    const w = world();
    w.pulse.begin();
    w.pulse.wait(10 * MIN);
    w.advance(9 * MIN);
    should(w.pulse.quietMs()).equal(0);
    w.advance(3 * MIN);
    should(w.pulse.quietMs()).equal(2 * MIN);
  });

  it('should report a step of every function of the object it wraps, nested ones included, without changing what they answer', async () => {
    const w = world();
    w.pulse.begin();
    const inner = { n: 3, read: async () => 'inner', list: [1, 2] };
    const wrapped = w.pulse.stepping({
      plain: () => 'sync',
      deep: inner,
      later: async function (this: { tag: string }) {
        return this.tag;
      },
      tag: 'self',
      when: new Date(0),
    });
    w.advance(2 * MIN);
    should(wrapped.plain()).equal('sync');
    should(w.pulse.quietMs()).equal(2 * MIN);
    should(await wrapped.deep.read()).equal('inner');
    should(w.pulse.quietMs()).equal(0);
    should(wrapped.deep.n).equal(3);
    should(wrapped.deep.list).eql([1, 2]);
    should(wrapped.when).equal(wrapped.when);
    w.advance(MIN);
    should(await (wrapped.later as () => Promise<string>)()).be.a.String();
    should(w.pulse.quietMs()).equal(0);
  });

  it('should count only a sweep that ended without failing as finished', () => {
    const w = world();
    w.pulse.begin();
    w.pulse.end(false);
    should(w.pulse.finished()).equal(0);
    w.pulse.begin();
    w.pulse.end(true);
    should(w.pulse.finished()).equal(1);
  });
});

describe('the sweep watch', () => {
  it('should say nothing while a sweep keeps making progress, or while none runs', async () => {
    const w = world();
    await w.watch.look();
    w.pulse.begin();
    for (let i = 0; i < 6; i += 1) {
      w.advance(SWEEP_QUIET_MS - MIN);
      w.pulse.step();
      await w.watch.look();
    }
    should(w.writes).eql([]);
  });

  it('should raise ONE notice at five quiet minutes, with the time it began in Pacific, and never again while it stands', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(SWEEP_QUIET_MS - 1);
    await w.watch.look();
    should(w.writes).eql([]);
    w.advance(1);
    await w.watch.look();
    await w.watch.look();
    w.advance(10 * MIN);
    await w.watch.look();
    should(w.writes).eql([`raise ${SWEEP_STUCK_REF}`]);
    should(w.raised[0]?.subject).match(/Warden has made no progress for 5 min, since .*2:00 PM PST\./u);
    should(w.raised[0]?.why).equal(
      "Warden's check has made no progress for 5 min. Restart Ferretry if it stays stuck.",
    );
    should(w.raised[0]?.context).match(/reported, not restarted/u);
    should(w.raised[0]?.notice).be.true();
  });

  it('should not count an announced wait as quiet', async () => {
    const w = world();
    w.pulse.begin();
    w.pulse.wait(20 * MIN);
    w.advance(20 * MIN);
    await w.watch.look();
    should(w.writes).eql([]);
    w.advance(SWEEP_QUIET_MS);
    await w.watch.look();
    should(w.writes).have.length(1);
  });

  it('should raise again at the next look when the write failed', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(SWEEP_QUIET_MS);
    w.fail.raise = true;
    await w.watch.look();
    should(w.writes).eql([]);
    should(w.journal).eql(['warden.sweep_stuck_raise_failed']);
    w.fail.raise = false;
    await w.watch.look();
    should(w.writes).eql([`raise ${SWEEP_STUCK_REF}`]);
  });

  it('should not hold a look past its short timeout when the write hangs, and try again at the next look', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(SWEEP_QUIET_MS);
    w.fail.hang = true;
    const look = w.watch.look();
    w.advance(SWEEP_NOTICE_TIMEOUT_MS);
    w.fire();
    await look;
    should(w.journal).eql(['warden.sweep_stuck_raise_failed']);
    w.fail.hang = false;
    await w.watch.look();
    should(w.writes).eql([`raise ${SWEEP_STUCK_REF}`]);
  });

  it('should close the notice only after a sweep COMPLETES, never because progress resumed or a sweep failed', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(SWEEP_QUIET_MS);
    await w.watch.look();
    w.pulse.step();
    await w.watch.look();
    w.pulse.end(false);
    await w.watch.look();
    should(w.writes).eql([`raise ${SWEEP_STUCK_REF}`]);
    w.pulse.begin();
    w.pulse.end(true);
    await w.watch.look();
    should(w.writes).eql([`raise ${SWEEP_STUCK_REF}`, `resolve ${SWEEP_STUCK_REF}`]);
    should(w.journal.at(-1)).equal('warden.sweep_stuck_closed');
  });

  it('should keep the notice and try to close it again at the next look when the close failed', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(SWEEP_QUIET_MS);
    await w.watch.look();
    w.pulse.end(true);
    w.fail.resolve = true;
    await w.watch.look();
    should(w.journal.at(-1)).equal('warden.sweep_stuck_close_failed');
    w.fail.resolve = false;
    await w.watch.look();
    should(w.writes).eql([`raise ${SWEEP_STUCK_REF}`, `resolve ${SWEEP_STUCK_REF}`]);
  });

  it('should raise a new notice when the sweep hangs again after the first one closed', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(SWEEP_QUIET_MS);
    await w.watch.look();
    w.pulse.end(true);
    await w.watch.look();
    w.pulse.begin();
    w.advance(SWEEP_QUIET_MS);
    await w.watch.look();
    should(w.writes).eql([`raise ${SWEEP_STUCK_REF}`, `resolve ${SWEEP_STUCK_REF}`, `raise ${SWEEP_STUCK_REF}`]);
  });

  it('should resolve a notice the last daemon run left, at the first sweep that completes, when this one never raised any', async () => {
    const w = world();
    await w.watch.look();
    should(w.writes).eql([]);
    w.pulse.begin();
    w.pulse.step();
    w.pulse.end(true);
    await w.watch.look();
    await w.watch.look();
    should(w.writes).eql([`resolve ${SWEEP_STUCK_REF}`]);
  });

  it('should treat a raise that failed as maybe raised: raise again while quiet, and resolve it at the next good sweep', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(SWEEP_QUIET_MS);
    w.fail.raise = true;
    await w.watch.look();
    await w.watch.look();
    should(w.journal).eql(['warden.sweep_stuck_raise_failed', 'warden.sweep_stuck_raise_failed']);
    // The raise may have landed before it threw (the agenda raised it, its record then failed): a good sweep must close it.
    w.pulse.end(true);
    await w.watch.look();
    should(w.writes).eql([`resolve ${SWEEP_STUCK_REF}`]);
  });

  it('should treat a raise that came too late as maybe raised: raised again while quiet, resolved at the next good sweep', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(SWEEP_QUIET_MS);
    w.fail.hang = true;
    const look = w.watch.look();
    w.advance(SWEEP_NOTICE_TIMEOUT_MS);
    w.fire();
    await look;
    w.fail.hang = false;
    await w.watch.look();
    await w.watch.look();
    should(w.writes).eql([`raise ${SWEEP_STUCK_REF}`]);
    w.pulse.end(true);
    await w.watch.look();
    should(w.writes.at(-1)).equal(`resolve ${SWEEP_STUCK_REF}`);
  });

  /** One healthy sweep: it completes, and the watch looks. */
  const healthySweep = async (w: ReturnType<typeof world>): Promise<void> => {
    w.pulse.begin();
    w.pulse.step();
    w.pulse.end(true);
    await w.watch.look();
  };

  it('should close a notice whose raise committed AFTER a healthy sweep resolved its key, at the next healthy sweep', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(SWEEP_QUIET_MS);
    // The raise is slow: its look gives up at the timeout; the raise itself is still in the air.
    w.fail.delayRaise = true;
    const look = w.watch.look();
    w.advance(SWEEP_NOTICE_TIMEOUT_MS);
    w.fire();
    await look;
    should(w.journal).eql(['warden.sweep_stuck_raise_failed']);
    // A healthy sweep completes and resolves the key (nothing is open yet).
    w.fail.delayRaise = false;
    w.pulse.end(true);
    await w.watch.look();
    should(w.writes).eql([`resolve ${SWEEP_STUCK_REF}`]);
    // Now the delayed raise commits: the notice is open for a sweep that is healthy.
    for (const release of w.lateRaises) release();
    await new Promise(resolve => setTimeout(resolve, 0));
    should(w.board.open).be.true();
    // The agenda, not the watch, says what is open: the NEXT healthy sweep resolves the key again, whatever the order things committed in.
    await healthySweep(w);
    should(w.board.open).be.false();
    await healthySweep(w);
    await healthySweep(w);
    should(w.board.open).be.false();
  });

  it('should close a notice that landed but whose raise reported a failure, at the next healthy sweep', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(SWEEP_QUIET_MS);
    w.fail.raiseThenThrow = true;
    await w.watch.look();
    should(w.board.open).be.true();
    should(w.journal).eql(['warden.sweep_stuck_raise_failed']);
    await healthySweep(w);
    should(w.board.open).be.false();
  });

  it('should open ONE notice for a hang whatever order a retry, a dismissal and a late resolve came in (the same episode)', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(SWEEP_QUIET_MS);
    // Asks commits the first raise, but the answer is lost: the watch thinks it failed.
    w.fail.raiseThenThrow = true;
    await w.watch.look();
    // The owner dismisses it (or a timed-out resolve closes it) before the retry.
    for (const key of w.board.asks.keys()) w.board.asks.set(key, 'closed');
    w.board.open = false;
    w.fail.raiseThenThrow = false;
    await w.watch.look();
    await w.watch.look();
    should([...w.board.asks.keys()]).have.length(1);
    should(w.board.open).be.false();
    should(new Set(w.episodes).size).equal(1);
  });

  it('should name a NEW hang a new episode: the notice of the hang before it, dismissed, never blocks it', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(SWEEP_QUIET_MS);
    await w.watch.look();
    w.pulse.end(true);
    await w.watch.look();
    should(w.board.open).be.false();
    w.pulse.begin();
    w.advance(SWEEP_QUIET_MS);
    await w.watch.look();
    should(w.board.open).be.true();
    should([...w.board.asks.keys()]).have.length(2);
  });

  it('should name a hang apart from an earlier daemon run’s hang with the same count of completed sweeps', async () => {
    const first = world();
    first.pulse.begin();
    first.advance(SWEEP_QUIET_MS);
    await first.watch.look();
    const second = world();
    second.clock.wall += 7 * MIN;
    const later = new SweepWatch({
      pulse: second.pulse,
      notices: {
        raiseOnce: async (_ref, _request, episode) => void second.episodes.push(episode),
        resolveEpisodes: async () => undefined,
      },
      armed: () => true,
      nowMs: () => second.clock.wall,
      after: () => () => undefined,
      journal: () => undefined,
    });
    second.pulse.begin();
    second.advance(SWEEP_QUIET_MS);
    await later.look();
    should(second.episodes).have.length(1);
    should(second.episodes[0]).not.equal(first.episodes[0]);
  });

  it('should resolve the key once per completed sweep, not once per look, and write nothing while no sweep completed', async () => {
    const w = world();
    await healthySweep(w);
    await w.watch.look();
    await w.watch.look();
    should(w.writes).eql([`resolve ${SWEEP_STUCK_REF}`]);
    await healthySweep(w);
    should(w.writes).eql([`resolve ${SWEEP_STUCK_REF}`, `resolve ${SWEEP_STUCK_REF}`]);
  });

  it('should keep no marker of its own: every healthy sweep resolves, whatever this watch did or did not raise', async () => {
    const w = world();
    w.board.open = true;
    for (let sweep = 0; sweep < 3; sweep += 1) await healthySweep(w);
    should(w.board.open).be.false();
    should(w.writes.filter(line => line.startsWith('resolve'))).have.length(3);
    should(w.writes.filter(line => line.startsWith('raise'))).have.length(0);
  });

  it('should write nothing once disarming has started: not the notice, not its close', async () => {
    const w = world();
    w.pulse.begin();
    w.advance(SWEEP_QUIET_MS);
    w.state.armed = false;
    await w.watch.look();
    should(w.writes).eql([]);
    w.state.armed = true;
    await w.watch.look();
    w.pulse.end(true);
    w.state.armed = false;
    await w.watch.look();
    should(w.writes).eql([`raise ${SWEEP_STUCK_REF}`]);
  });
});
