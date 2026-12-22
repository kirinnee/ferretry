import { describe, expect, test } from 'bun:test';
import { FingerTracker } from '../../agent/phones/gesture.ts';

const finger = () => {
  let now = 0;
  const tracker = new FingerTracker(() => now);
  return {
    tracker,
    at: (ms: number) => {
      now = ms;
    },
  };
};

describe('one finger from down to up', () => {
  test('a quick press with little movement is a tap at the down point', () => {
    const { tracker, at } = finger();
    tracker.touch('down', 0, 500, 900);
    at(80);
    tracker.touch('move', 0, 506, 903);
    at(120);
    expect(tracker.touch('up', 0, 506, 903)).toEqual({ kind: 'tap', x: 500, y: 900 });
  });

  test('a press held half a second is a long press for the time it was held', () => {
    const { tracker, at } = finger();
    tracker.touch('down', 0, 10, 20);
    at(1_400);
    expect(tracker.touch('up', 0, 12, 21)).toEqual({ kind: 'long', x: 10, y: 20, ms: 1_400 });
  });

  test('a long hold is held to what a driver accepts', () => {
    const { tracker, at } = finger();
    tracker.touch('down', 0, 10, 20);
    at(9_000);
    expect(tracker.touch('up', 0, 10, 20)).toEqual({ kind: 'long', x: 10, y: 20, ms: 5_000 });
  });

  test('a finger that travelled is a swipe from the down point to the lift point over the real time', () => {
    const { tracker, at } = finger();
    tracker.touch('down', 0, 540, 1800);
    at(150);
    tracker.touch('move', 0, 540, 1200);
    at(300);
    expect(tracker.touch('up', 0, 540, 600)).toEqual({ kind: 'swipe', from: [540, 1800], to: [540, 600], ms: 300 });
  });

  test('a finger that wandered out and came back is not a tap', () => {
    const { tracker, at } = finger();
    tracker.touch('down', 0, 100, 100);
    tracker.touch('move', 0, 400, 100);
    at(100);
    tracker.touch('move', 0, 101, 100);
    expect(tracker.touch('up', 0, 101, 100)?.kind).toBe('swipe');
  });

  test('other pointers are ignored, a lift with no down is nothing, and a stale down is forgotten', () => {
    const { tracker, at } = finger();
    expect(tracker.touch('down', 1, 1, 1)).toBeUndefined();
    expect(tracker.touch('up', 1, 1, 1)).toBeUndefined();
    expect(tracker.touch('up', 0, 1, 1)).toBeUndefined();
    tracker.touch('down', 0, 5, 5);
    at(60_000);
    expect(tracker.touch('up', 0, 400, 400)).toBeUndefined();
  });
});
