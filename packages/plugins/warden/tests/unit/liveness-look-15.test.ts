import { describe, it } from 'bun:test';
import should from 'should';
import {
  type LivenessSample,
  type LivenessTarget,
  type LivenessTrack,
  reflexAssess,
  reflexSettingsFor,
  reflexStep,
  startTrack,
  WardenLivenessMonitor,
} from '../../daemon/lib/index.ts';
import {
  WARDEN_IDLE_LOOK_SECONDS,
  WARDEN_LIVENESS_JUDGING_SECONDS,
  WARDEN_LIVENESS_TICK_SECONDS,
  WARDEN_LOOP_DETECTOR_TICK_SECONDS,
} from '../../daemon/features/shared.ts';

/**
 * THE LOOK IS EVERY 15 s, THE WAITS ARE NOT: every window the monitor judges was counted in looks of 30 s, and a plain change
 * of the look to 15 s would have halved each of them. Each window keeps its length in SECONDS: a command seen within 60 s is
 * running, a frozen verdict spans 30 s of looks, a ferret is unwatched after 90 s of blind looks, the monitor itself stalls at
 * five minutes, and a look is late from a gap of 60 s. These rows run the monitor at its real values (look 15, unit 30).
 */
const NOW = Date.parse('2026-12-25T12:00:00.000Z');
const LOOK = 15;
const UNIT = 30;
const LOOK_MS = LOOK * 1000;
const at = (seconds: number): string => new Date(NOW + seconds * 1000).toISOString();

const SETTINGS = { nudgeAfterSeconds: 300, frozenAfterSeconds: 900, tickSeconds: LOOK, judgingSeconds: UNIT };

const target = (overrides: Partial<LivenessTarget> = {}): LivenessTarget => ({
  id: 's1',
  status: 'running',
  turn: 1,
  mode: 'auto',
  waiting: false,
  ...overrides,
});

function subject(options: {
  readonly targets?: () => readonly LivenessTarget[];
  readonly sample?: (target: LivenessTarget) => LivenessSample;
  readonly idleLookSeconds?: number;
}) {
  let now = NOW;
  const looked: string[] = [];
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => options.targets?.() ?? [target()],
      sample: async item => {
        looked.push(item.id);
        return options.sample?.(item) ?? { paneHash: 'same', transcriptHash: 'same' };
      },
      nowMs: () => now,
    },
    LOOK,
    UNIT,
    options.idleLookSeconds ?? LOOK,
  );
  return {
    monitor,
    looked,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('the values', () => {
  it('look every 15 s, judge in 30 s units, the loop detector on its own 30 s clock', () => {
    should([
      WARDEN_LIVENESS_TICK_SECONDS,
      WARDEN_LIVENESS_JUDGING_SECONDS,
      WARDEN_IDLE_LOOK_SECONDS,
      WARDEN_LOOP_DETECTOR_TICK_SECONDS,
    ]).eql([15, 30, 30, 30]);
  });
});

describe('a command that runs', () => {
  const quiet = (seconds: number, overrides: Partial<LivenessTrack> = {}): LivenessTrack => ({
    ...startTrack(1, NOW - seconds * 1000),
    ...overrides,
  });

  it('counts as running for 60 s after it was last seen, not 30: a silent build whose processes cannot be read for 45 s is not quiet', () => {
    const unread45 = quiet(2000, { ledger: { lastSubprocessAt: at(-45) }, nudgedAt: at(-900) });
    const unread61 = quiet(2000, { ledger: { lastSubprocessAt: at(-61) }, nudgedAt: at(-900) });
    should(reflexAssess(unread45, NOW, SETTINGS, true)).match({ verdict: 'alive', strongQuietSeconds: 0 });
    should(reflexAssess(unread61, NOW, SETTINGS, true).verdict).equal('frozen');
  });

  it('is the same 60 s at a look of 30 s (nothing moved for the old look)', () => {
    const old = { ...SETTINGS, tickSeconds: 30 };
    const { judgingSeconds: _unit, ...unitless } = old;
    should(
      reflexAssess(quiet(2000, { ledger: { lastSubprocessAt: at(-45) }, nudgedAt: at(-900) }), NOW, unitless, true)
        .verdict,
    ).equal('alive');
  });
});

describe('a frozen verdict', () => {
  const quiet = (seconds: number, overrides: Partial<LivenessTrack> = {}): LivenessTrack => ({
    ...startTrack(1, NOW - seconds * 1000),
    ...overrides,
  });
  const options = { nudgeAllowed: true, suspended: false };

  it('needs three looks 15 s apart (30 s from the first to the last), as two looks 30 s apart did', () => {
    const first = reflexStep(quiet(900, { nudgedAt: at(-600) }), NOW, SETTINGS, options);
    const second = reflexStep(first.track, NOW + LOOK_MS, SETTINGS, options);
    const third = reflexStep(second.track, NOW + 2 * LOOK_MS, SETTINGS, options);
    const fourth = reflexStep(third.track, NOW + 3 * LOOK_MS, SETTINGS, options);
    should([first.frozen, second.frozen, third.frozen, fourth.frozen]).eql([false, false, true, false]);
    should(third.track.frozenAt).equal(at(30));
  });

  it('is believed from two looks at the old look of 30 s (the unit is the look when none is given)', () => {
    const old = { nudgeAfterSeconds: 300, frozenAfterSeconds: 900, tickSeconds: 30 };
    const first = reflexStep(quiet(900, { nudgedAt: at(-600) }), NOW, old, options);
    const second = reflexStep(first.track, NOW + 30_000, old, options);
    should([first.frozen, second.frozen]).eql([false, true]);
  });

  it('never comes sooner than one unit (30 s, not 15) after the nudge when a ferret names equal times', () => {
    should(reflexSettingsFor({ nudgeAfterSeconds: 600, killAfterSeconds: 300 }, LOOK, UNIT)).match({
      frozenAfterSeconds: 630,
      tickSeconds: 15,
      judgingSeconds: 30,
    });
    should(reflexSettingsFor({}, 30)).eql({ nudgeAfterSeconds: 300, frozenAfterSeconds: 900, tickSeconds: 30 });
  });
});

describe('the monitor at its real values', () => {
  it('nudges at 300 s and reports frozen at 930 s, the same instants as at a look of 30 s', async () => {
    const { monitor, advance } = subject({});
    monitor.arm();
    const events: string[] = [];
    for (let look = 0; look <= 84; look += 1) {
      for (const event of await monitor.tick({ nudgeAllowed: true })) events.push(`${look * LOOK}:${event.kind}`);
      advance(LOOK_MS);
    }
    should(events).eql(['300:nudge', '930:frozen']);
  });

  it('counts a ferret unwatched after 6 blind looks (90 s), not 3', async () => {
    let readable = true;
    const { monitor, advance } = subject({ sample: () => (readable ? { paneHash: 'x' } : {}) });
    monitor.arm();
    for (let look = 0; look < 8; look += 1) {
      await monitor.tick({ nudgeAllowed: true });
      advance(LOOK_MS);
    }
    readable = false;
    const after: boolean[] = [];
    for (let look = 0; look < 6; look += 1) {
      await monitor.tick({ nudgeAllowed: true });
      after.push(monitor.watching('s1'));
      advance(LOOK_MS);
    }
    should(after).eql([true, true, true, true, true, false]);
  });

  it('holds the grace after arming for 90 s', async () => {
    const { monitor, advance } = subject({ sample: () => ({}) });
    monitor.arm();
    const seen: boolean[] = [];
    for (let look = 0; look < 8; look += 1) {
      seen.push(monitor.watching('s1'));
      await monitor.tick({ nudgeAllowed: true });
      advance(LOOK_MS);
    }
    should(seen.slice(0, 6)).eql([true, true, true, true, true, true]);
  });

  it('is stalled after five minutes without a look that saw anything, not 2.5', async () => {
    const fleet = Array.from({ length: 3 }, (_, index) => target({ id: `s${index}` }));
    const { monitor, advance } = subject({ targets: () => fleet });
    monitor.arm();
    await monitor.tick({ nudgeAllowed: true });
    advance(150_000);
    const at150 = monitor.stalled();
    advance(149_000);
    const at299 = monitor.stalled();
    advance(2_000);
    should([at150, at299, monitor.stalled()]).eql([false, false, true]);
  });

  it('does not call a look late at a gap of 45 s (a round of many ferrets that took 30 s), and does at 60 s', async () => {
    const nudgeAt = async (gapSeconds: number): Promise<number> => {
      const { monitor, advance } = subject({});
      monitor.arm();
      let elapsed = 0;
      const gaps = [LOOK, LOOK, LOOK, gapSeconds, ...Array.from({ length: 80 }, () => LOOK)];
      await monitor.tick({ nudgeAllowed: true });
      for (const gap of gaps) {
        advance(gap * 1000);
        elapsed += gap;
        if ((await monitor.tick({ nudgeAllowed: true })).some(event => event.kind === 'nudge')) return elapsed;
      }
      return -1;
    };
    // The silence runs from the first look: a gap under 60 s leaves it alone (the nudge is at the first look at or after 300 s).
    should(await nudgeAt(45)).equal(300);
    should(await nudgeAt(59)).equal(314);
    // A gap of 60 s is a late look: every silence starts again at it (105 s), the nudge comes 300 s after.
    should(await nudgeAt(60)).equal(405);
  });

  it('looks at a ferret that waits on its owner every look at 15, every second look at 30 (one value)', async () => {
    const idle = target({ id: 'idle', turnState: 'your-turn' });
    const busy = target({ id: 'busy' });
    const looksOf = async (idleLookSeconds: number): Promise<string> => {
      const { monitor, looked, advance } = subject({ targets: () => [idle, busy], idleLookSeconds });
      for (let look = 0; look < 4; look += 1) {
        await monitor.tick({ nudgeAllowed: true });
        advance(LOOK_MS);
      }
      return looked.map(id => id[0]).join('');
    };
    should(await looksOf(15)).equal('ibibibib');
    // The first look takes the resting ferret too (it is not seen yet), then every second look.
    should(await looksOf(30)).equal('ibibbib');
  });

  it('looks at a resting ferret it has never seen in the very first look, so a pick-up finds a track to judge on', async () => {
    const idle = target({ id: 'idle', turnState: 'your-turn' });
    const { monitor, looked, advance } = subject({ targets: () => [idle], idleLookSeconds: 30 });
    const counts: number[] = [];
    for (let look = 0; look < 4; look += 1) {
      await monitor.tick({ nudgeAllowed: true });
      counts.push(looked.length);
      advance(LOOK_MS);
    }
    // Looked at in looks 1, 2 and 4: the first because it is not seen yet, the third is the resting ferret's own pause.
    should(counts).eql([1, 2, 2, 3]);
  });
});
