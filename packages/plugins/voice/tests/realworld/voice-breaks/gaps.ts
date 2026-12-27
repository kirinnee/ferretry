/**
 * The pure arithmetic of the voice-breaks rig: gaps counted at what the page's player SCHEDULES to be heard, the seeded jitter model,
 * and the output-clock look. No engine, no browser, no clock: `bun gaps.ts --self-check` proves it in a second.
 */
import { strict as assert } from 'node:assert';

/** A player had nothing to play for more than this long, while the reply was not over, is a gap (the order's rule). */
export const GAP_MS = 30;

/** One `AudioBufferSourceNode.start` of the page: when it was called, when it is to be HEARD, and how long it sounds. */
export interface Start {
  readonly at: number;
  readonly heardAt: number;
  readonly seconds: number;
}

export interface Gap {
  /** Epoch ms at which the sound ran out. */
  readonly from: number;
  readonly ms: number;
}

export interface GapReport {
  readonly units: number;
  /** First heard moment to the end of the last sound, ms. */
  readonly spanMs: number;
  readonly gaps: readonly Gap[];
  readonly count: number;
  readonly perMinute: number;
  readonly longestMs: number;
  readonly totalMs: number;
  readonly firstHeardAt: number | undefined;
  readonly lastEndAt: number | undefined;
}

/** Gaps between consecutive sounds, in the order the page called `start` (one buffer per 200 ms unit, as the player does it). */
export function gapsOf(starts: readonly Start[]): GapReport {
  const ordered = [...starts].sort((a, b) => a.at - b.at);
  const gaps: Gap[] = [];
  let end: number | undefined;
  for (const start of ordered) {
    if (end !== undefined && start.heardAt - end > GAP_MS) gaps.push({ from: end, ms: start.heardAt - end });
    end = Math.max(end ?? 0, start.heardAt + start.seconds * 1000);
  }
  const first = ordered[0]?.heardAt;
  const spanMs = first === undefined || end === undefined ? 0 : end - first;
  const totalMs = gaps.reduce((sum, gap) => sum + gap.ms, 0);
  return {
    units: ordered.length,
    spanMs,
    gaps,
    count: gaps.length,
    perMinute: spanMs > 0 ? (gaps.length / spanMs) * 60_000 : 0,
    longestMs: gaps.reduce((most, gap) => Math.max(most, gap.ms), 0),
    totalMs,
    firstHeardAt: first,
    lastEndAt: end,
  };
}

/**
 * The output clock against the wall clock: the audio context's `currentTime` runs on RENDERED sound, so every interval in which it advanced less than
 * the wall clock did is time the output did not run. Summed over the span the reply was sounding; an interval counts from `minMs` of lag.
 */
export function clockStalls(
  samples: readonly { readonly w: number; readonly c: number }[],
  from: number,
  to: number,
  minMs = 20,
): { readonly count: number; readonly totalMs: number; readonly longestMs: number } {
  let count = 0;
  let totalMs = 0;
  let longestMs = 0;
  for (let i = 1; i < samples.length; i += 1) {
    const a = samples[i - 1];
    const b = samples[i];
    if (a === undefined || b === undefined || a.w < from || b.w > to) continue;
    const lag = b.w - a.w - (b.c - a.c) * 1000;
    if (lag < minMs) continue;
    count += 1;
    totalMs += lag;
    longestMs = Math.max(longestMs, lag);
  }
  return { count, totalMs, longestMs };
}

/** A small seeded generator (mulberry32), so a jitter run can be repeated. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * THE JITTER MODEL: each downlink unit is held `spread × u³` ms (u uniform in 0..1: most units a few ms, now and then nearly the whole spread; the mean is a
 * quarter of it). The order is KEPT, as a relay's stream is: a unit that is held late holds every unit behind it (`startBridge` releases in order).
 */
export function jitterOf(spreadMs: number, random: () => number): () => number {
  return () => spreadMs * random() ** 3;
}

export function selfCheck(): void {
  const u = (at: number, heardAt: number): Start => ({ at, heardAt, seconds: 0.2 });
  // Gapless: each starts where the last ended (a gap of exactly 30 ms is not one; 31 ms is).
  assert.equal(gapsOf([u(0, 1000), u(1, 1200), u(2, 1400)]).count, 0);
  assert.equal(gapsOf([u(0, 1000), u(1, 1230)]).count, 0);
  const g = gapsOf([u(0, 1000), u(1, 1231), u(2, 1431), u(3, 2431)]);
  assert.deepEqual(
    g.gaps.map(gap => gap.ms),
    [31, 800],
  );
  assert.equal(g.longestMs, 800);
  assert.equal(g.totalMs, 831);
  assert.equal(g.spanMs, 1631);
  assert.ok(Math.abs(g.perMinute - (2 / 1631) * 60_000) < 1e-9);
  assert.equal(gapsOf([]).count, 0);
  // Called out of order: the order of `start` calls decides, not the heard time.
  assert.equal(gapsOf([u(1, 1200), u(0, 1000)]).count, 0);
  // The output clock: 100 ms of wall time in which the context advanced 40 ms is a 60 ms stall; below `minMs` is noise.
  const s = [
    { w: 0, c: 0 },
    { w: 20, c: 0.02 },
    { w: 120, c: 0.06 },
    { w: 140, c: 0.075 },
  ];
  assert.deepEqual(clockStalls(s, 0, 1000), { count: 1, totalMs: 60, longestMs: 60 });
  // Seeded jitter repeats and stays inside the spread.
  const a = jitterOf(100, seeded(7));
  const b = jitterOf(100, seeded(7));
  for (let i = 0; i < 100; i += 1) {
    const x = a();
    assert.equal(x, b());
    assert.ok(x >= 0 && x <= 100);
  }
  console.log('voice-breaks self-check: ok');
}

if (import.meta.main && process.argv.includes('--self-check')) selfCheck();
