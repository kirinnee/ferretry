import { describe, expect, test } from 'bun:test';
import { createEarcons, createReadyLimit, type EarconContext } from '../../../app/lib/voice-mode/earcon.ts';
import { MIN_SPEECH_MS } from '../../../daemon/lib/engine/spans.ts';

/** V-4: two short, quiet sounds. Fired once per turn, never while muted, never when switched off. */

const fakeContext = () => {
  const ticks: { hz: number; at: number; peak: number; seconds: number }[] = [];
  let now = 5;
  const context: EarconContext = {
    get currentTime() {
      return now;
    },
    state: 'running',
    destination: {},
    resume: async () => undefined,
    createOscillator: () => {
      const tick = { hz: 0, at: 0, peak: 0, seconds: 0 };
      return {
        type: 'sine',
        frequency: {
          set value(hz: number) {
            tick.hz = hz;
          },
        },
        connect: () => undefined,
        start: (at: number) => {
          tick.at = at;
        },
        stop: (at: number) => {
          tick.seconds = at - tick.at;
          ticks.push(tick);
        },
      };
    },
    createGain: () => ({
      gain: {
        setValueAtTime: () => undefined,
        linearRampToValueAtTime: (value: number) => {
          lastPeak = Math.max(lastPeak, value);
        },
        exponentialRampToValueAtTime: () => undefined,
      },
      connect: () => undefined,
    }),
  };
  let lastPeak = 0;
  return { context, ticks, peak: () => lastPeak, advance: (s: number) => (now += s) };
};

const rig = (over: { enabled?: boolean; muted?: boolean } = {}) => {
  const fake = fakeContext();
  const flags = { enabled: over.enabled ?? true, muted: over.muted ?? false };
  const earcons = createEarcons({
    context: () => fake.context,
    enabled: () => flags.enabled,
    muted: () => flags.muted,
    mayTickReady: () => true,
  });
  return { ...fake, flags, earcons };
};

describe('earcons', () => {
  test('a tick when the turn first turns working, once per turn, again for the next turn', () => {
    const r = rig();
    r.earcons.turnState(3, 'hearing');
    expect(r.ticks).toHaveLength(0);
    r.earcons.turnState(3, 'working');
    r.earcons.turnState(3, 'working');
    expect(r.ticks).toHaveLength(1);
    r.earcons.turnState(3, 'listening');
    r.earcons.turnState(3, 'working'); // same turn again: still one
    expect(r.ticks).toHaveLength(1);
    r.earcons.turnState(4, 'working');
    expect(r.ticks).toHaveLength(2);
  });

  test('the tick is 120 ms, soft (about -18 dBFS) and starts now', () => {
    const r = rig();
    r.earcons.turnState(1, 'working');
    const [tick] = r.ticks;
    expect(tick?.seconds).toBeCloseTo(0.12, 5);
    expect(tick?.at).toBeGreaterThanOrEqual(5);
    expect(r.peak()).toBeGreaterThan(0.1);
    expect(r.peak()).toBeLessThanOrEqual(0.13); // 0.125 = -18 dBFS
  });

  test('the first spoken line sounds once per turn, in a different pitch', () => {
    const r = rig();
    r.earcons.turnState(2, 'working');
    r.earcons.firstLine();
    r.earcons.firstLine();
    expect(r.ticks).toHaveLength(2);
    expect(r.ticks[1]?.hz).not.toBe(r.ticks[0]?.hz);
    r.earcons.turnState(3, 'working');
    r.earcons.firstLine();
    expect(r.ticks).toHaveLength(4);
  });

  test('nothing sounds while muted, and a muted turn does not owe a sound later', () => {
    const r = rig({ muted: true });
    r.earcons.turnState(1, 'working');
    r.earcons.firstLine();
    expect(r.ticks).toHaveLength(0);
    r.flags.muted = false;
    r.earcons.turnState(1, 'working');
    expect(r.ticks).toHaveLength(0); // that turn's moment has passed
    r.earcons.turnState(2, 'working');
    expect(r.ticks).toHaveLength(1);
  });

  test('the person can be heard: one tick, only once real sound leaves the page AND the machine listens, once per stream', () => {
    const r = rig();
    r.earcons.micHearing('starting');
    r.earcons.turnState(0, 'loading');
    r.earcons.turnState(0, 'listening');
    expect(r.ticks).toHaveLength(0); // the machine is ready, the microphone is not
    r.earcons.micHearing('open');
    expect(r.ticks).toHaveLength(1);
    r.earcons.micHearing('muted');
    r.earcons.micHearing('open');
    r.earcons.turnState(1, 'hearing');
    expect(r.ticks).toHaveLength(1);

    const loading = rig();
    loading.earcons.turnState(0, 'loading');
    loading.earcons.micHearing('open');
    expect(loading.ticks).toHaveLength(0); // the microphone is open, the machine still loads
    loading.earcons.turnState(0, 'listening');
    expect(loading.ticks).toHaveLength(1);

    const off = rig({ enabled: false });
    off.earcons.turnState(0, 'listening');
    off.earcons.micHearing('open');
    expect(off.ticks).toHaveLength(0);
  });

  test('a tick left out by the limit is spent; the limit is per call, 10 s from the last one that sounded', () => {
    let at = 0;
    const may = createReadyLimit(() => at);
    expect(may('call-1')).toBe(true);
    at = 9_999;
    expect(may('call-1')).toBe(false);
    at = 10_000; // the one left out did not start the 10 s again
    expect(may('call-1')).toBe(true);
    expect(may('call-2')).toBe(true);
  });

  test('a tick is shorter than the least speech the detector reports, so it is never a turn', () => {
    const r = rig();
    r.earcons.turnState(0, 'listening');
    r.earcons.micHearing('open');
    expect((r.ticks[0]?.seconds ?? 1) * 1000).toBeLessThan(MIN_SPEECH_MS);
  });

  test('the switch: off is silent, and it is read each time', () => {
    const r = rig({ enabled: false });
    r.earcons.turnState(1, 'working');
    r.earcons.firstLine();
    expect(r.ticks).toHaveLength(0);
    r.flags.enabled = true;
    r.earcons.turnState(2, 'working');
    expect(r.ticks).toHaveLength(1);
  });

  test('no audio context (denied, or never unlocked) is a quiet no-op, and a throwing one never escapes', () => {
    const none = createEarcons({
      context: () => null,
      enabled: () => true,
      muted: () => false,
      mayTickReady: () => true,
    });
    expect(() => none.turnState(1, 'working')).not.toThrow();
    const broken = createEarcons({
      context: () => {
        throw new Error('no audio');
      },
      enabled: () => true,
      muted: () => false,
      mayTickReady: () => true,
    });
    expect(() => broken.firstLine()).not.toThrow();
  });
});
