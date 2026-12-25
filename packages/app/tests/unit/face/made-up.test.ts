import { describe, expect, test } from 'bun:test';
import { faceWorldProblem } from '../../../src/fy-render/bounds.ts';
import { MADE_UP_COUNTS, MADE_UP_LAPTOP, MADE_UP_PHONE, madeUpWorld } from '../../../src/face/kit/made-up.ts';

/** The made-up crowd of a face's preview, tests and runs: always a world a face may be given. */

const SECONDS = [0, 1, 3, 4, 7, 8, 59, 60, 1_000, 123_456];

describe('made-up ferrets', () => {
  test('are always a world level 1 accepts', () => {
    for (const count of MADE_UP_COUNTS) {
      for (const seconds of SECONDS) expect(faceWorldProblem(madeUpWorld(count, seconds))).toBeUndefined();
    }
  });

  test('come in 0, 3, 12 and 40', () => {
    expect(MADE_UP_COUNTS.map(count => madeUpWorld(count, 0).ferrets.length)).toEqual([0, 3, 12, 40]);
  });

  test('always have one that needs the person, whatever the second', () => {
    for (const count of [3, 12, 40]) {
      for (const seconds of SECONDS) {
        const world = madeUpWorld(count, seconds);
        expect(world.ferrets.filter(ferret => ferret.state === 'needs-you').length).toBe(1);
        expect(world.needsYou).toBeGreaterThan(0);
      }
    }
    expect(madeUpWorld(0, 5).needsYou).toBe(0);
  });

  test('change state every few seconds, and not within one step', () => {
    const states = (seconds: number): string =>
      madeUpWorld(12, seconds)
        .ferrets.map(ferret => ferret.state)
        .join();
    expect(states(0)).toBe(states(3));
    expect(states(0)).not.toBe(states(4));
  });

  test('have helpers, and one whose name is typed', () => {
    const world = madeUpWorld(12, 0);
    expect(world.ferrets.some(ferret => ferret.helperOf !== undefined)).toBe(true);
    expect(world.ferrets.find(ferret => ferret.id === 7)?.name).toBe('Ferret 7');
    expect(madeUpWorld(3, 0).ferrets.some(ferret => ferret.name.startsWith('Ferret '))).toBe(false);
  });

  test('are the same for the same second, and fit a phone or a laptop', () => {
    expect(madeUpWorld(40, 99)).toEqual(madeUpWorld(40, 99));
    expect(madeUpWorld(12, 0, MADE_UP_PHONE).phone).toBe(true);
    expect(madeUpWorld(12, 0, MADE_UP_LAPTOP).width).toBe(1280);
  });

  test('open only a ferret that is there', () => {
    expect(madeUpWorld(3, 0, { ...MADE_UP_PHONE, open: 2 }).open).toBe(2);
    expect(madeUpWorld(3, 0, { ...MADE_UP_PHONE, open: 9 }).open).toBeUndefined();
  });
});
