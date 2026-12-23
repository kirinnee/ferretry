import { describe, expect, it } from 'bun:test';
import { firstStuckShare, probeWheel, type WheelIo, waitForMove } from '../../support/wheel-probe.ts';

/** A pretend page: its position moves `answersAfterMs` after a wheel (never, when null), on a pretend clock the pauses advance. */
const pretendPage = (answersAfterMs: number | null) => {
  let clock = 0;
  let wheeledAt: number | null = null;
  let position = 0;
  const pauses: number[] = [];
  const io: WheelIo = {
    wheel: async () => {
      wheeledAt ??= clock;
    },
    position: async () => {
      if (answersAfterMs !== null && wheeledAt !== null && clock - wheeledAt >= answersAfterMs) position = 120;
      return position;
    },
    pause: async ms => {
      pauses.push(ms);
      clock += ms;
    },
    now: () => clock,
  };
  return { io, pauses };
};

describe('probeWheel: a slow page is not a stuck page', () => {
  it('moves at once: the wheel is answered in the first look', async () => {
    const page = pretendPage(0);
    const result = await probeWheel(page.io, 0, 3_000);
    expect(result.at).toBe(120);
    expect(result.tookMs).toBe(40);
    expect(page.pauses).toEqual([40]);
  });

  it('moves after 500 ms: not stuck, and the time it took is reported', async () => {
    const page = pretendPage(500);
    const result = await probeWheel(page.io, 0, 3_000);
    expect(result.at).toBe(120);
    expect(result.tookMs).toBe(520);
  });

  it('moves after 2.5 s on a loaded machine: still inside the 3 s patience', async () => {
    const page = pretendPage(2_500);
    const result = await probeWheel(page.io, 0, 3_000);
    expect(result.tookMs).toBe(2_520);
  });

  it('never moves: stuck, only after waiting the whole patience (for the wheel down and for the wheel up)', async () => {
    const page = pretendPage(null);
    const result = await probeWheel(page.io, 0, 300);
    expect(result.at).toBe(0);
    expect(result.tookMs).toBeNull();
    expect(page.pauses.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThanOrEqual(600);
  });
});

describe('waitForMove: looks every 40 ms and gives up at the limit', () => {
  it('returns the new position as soon as the page has moved', async () => {
    const page = pretendPage(100);
    expect(await waitForMove(page.io, 0, 1_000)).toBe(0);
    await page.io.wheel(120);
    const moved = await waitForMove(page.io, 0, 1_000);
    expect(moved).toBe(120);
  });

  it('gives back where it started when nothing moves within the limit, after looking limit / 40 times', async () => {
    const page = pretendPage(null);
    expect(await waitForMove(page.io, 0, 400)).toBe(0);
    expect(page.pauses).toHaveLength(10);
  });
});

describe('firstStuckShare: the first stuck point is the answer, and no point after it is tried', () => {
  it('stops at the first stuck share', async () => {
    const tried: number[] = [];
    const found = await firstStuckShare([0.15, 0.3, 0.5, 0.7], async share => {
      tried.push(share);
      return share >= 0.3;
    });
    expect(found).toBe(0.3);
    expect(tried).toEqual([0.15, 0.3]);
  });

  it('says null when no point is stuck, after trying all of them', async () => {
    const tried: number[] = [];
    expect(
      await firstStuckShare([0.15, 0.3], async share => {
        tried.push(share);
        return false;
      }),
    ).toBeNull();
    expect(tried).toEqual([0.15, 0.3]);
  });
});
