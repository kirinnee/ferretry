import { describe, expect, test } from 'bun:test';
import { type LinkMode, publishLinkMode } from '@ferretry/plugin-connections/contract';
import {
  BACKLOG_FOR_MS,
  BACKLOG_UNITS,
  backlogWatch,
  CLASS_SWITCH_MS,
  createLinkSwitch,
  currentPlace,
  openingPlace,
  placeOf,
  STEP_DOWN_AFTER_MS,
  testClassOf,
} from '../../../app/lib/voice-mode/link-switch.ts';

const FREE = { ready: true, busy: false, backlogged: false } as const;

describe('the slow-link mode', () => {
  test('saver mode stays on the machine in class A whatever the link class reads (never the phone); otherwise the class decides', () => {
    let mode: LinkMode = 'saver';
    const withdraw = publishLinkMode({ linkMode: () => mode, subscribe: () => () => undefined });
    try {
      expect(currentPlace()).toBe('a');
      mode = 'normal';
      expect(['clean', 'a']).toContain(currentPlace());
    } finally {
      withdraw();
    }
  });

  test('the backlog watch forgets what it saw on reset, and a stream already in class A cannot step down further', () => {
    const watch = backlogWatch();
    const behind = { sent: BACKLOG_UNITS + 10, scanned: 0, idle: true } as const;
    watch.observe({ nowMs: 0, ...behind });
    watch.reset();
    expect(watch.observe({ nowMs: BACKLOG_FOR_MS, ...behind })).toBe(false);
    const s = createLinkSwitch('a');
    expect(s.boundary(CLASS_SWITCH_MS, { ...FREE, backlogged: true, reading: 'a' })).toEqual({
      kind: 'stay',
    });
  });
});

describe('which stream place a link class buys', () => {
  test('clean is the clean unit sizes; A and B are the A sizes (B is never a hand-off to the phone)', () => {
    expect(placeOf('clean')).toBe('clean');
    expect(placeOf('A')).toBe('a');
    expect(placeOf('B')).toBe('a');
  });

  test('every stream (voice mode, Talk to test) takes the smallest unit on B', () => {
    expect(testClassOf('clean')).toBe('clean');
    expect(testClassOf('A')).toBe('a');
    expect(testClassOf('B')).toBe('a');
  });
});

describe('a call opens in one class and stays: it steps down once, after a sustained failure, and never back up', () => {
  /** Boundaries every 10 s from `from`, each reading `reading`; the first non-stay decision (or the last `stay`). */
  const run = (
    s: ReturnType<typeof createLinkSwitch>,
    from: number,
    count: number,
    input: Parameters<typeof s.boundary>[1],
  ) => {
    for (let each = 0; each < count; each += 1) {
      const decision = s.boundary(from + each * CLASS_SWITCH_MS, input);
      if (decision.kind === 'switch') return { decision, at: from + each * CLASS_SWITCH_MS };
    }
    return { decision: { kind: 'stay' } as const, at: undefined };
  };

  test('a worse reading does not move the stream at the very next boundary: it must hold for a minute without a break', () => {
    const s = createLinkSwitch('clean');
    // The timer ticks every 10 s: six failing samples (0 to 50 s) are not yet a minute; the seventh (60 s) is.
    expect(run(s, 0, 6, { reading: 'a', ...FREE }).decision.kind).toBe('stay');
    expect(s.place()).toBe('clean');
    expect(s.boundary(STEP_DOWN_AFTER_MS, { reading: 'a', ...FREE })).toEqual({ kind: 'switch', to: 'a' });
    expect(s.place()).toBe('a');
  });

  test('a detector flap never moves it: one boundary that reads well starts the wait over', () => {
    const s = createLinkSwitch('clean');
    // Bad for 50 s, one good boundary, bad for 50 s again, and so on for an hour: never a switch.
    for (let round = 0; round < 60; round += 1) {
      expect(run(s, round * 60_000, 5, { reading: 'a', ...FREE }).decision.kind).toBe('stay');
      expect(s.boundary(round * 60_000 + 50_000, { reading: 'clean', ...FREE })).toEqual({ kind: 'stay' });
    }
    expect(s.place()).toBe('clean');
  });

  test('the backlog alone, once, never moves it; a backlog that holds past the wait does, and then only to A', () => {
    const s = createLinkSwitch('clean');
    expect(s.boundary(0, { reading: 'clean', ...FREE, backlogged: true })).toEqual({ kind: 'stay' });
    expect(s.boundary(10_000, { reading: 'clean', ...FREE })).toEqual({ kind: 'stay' });
    const sustained = run(s, 20_000, 8, { reading: 'clean', ...FREE, backlogged: true });
    expect(sustained.decision).toEqual({ kind: 'switch', to: 'a' });
    expect(sustained.at).toBe(20_000 + STEP_DOWN_AFTER_MS);
  });

  test('two bad samples a minute apart across a busy stretch are not a sustained failure (review 4015, round 1)', () => {
    const s = createLinkSwitch('clean');
    expect(run(s, 0, 3, { reading: 'a', ...FREE }).decision.kind).toBe('stay');
    // A turn, a reading or a live line is active at a boundary: nothing can be judged, so the wait starts over.
    expect(s.boundary(30_000, { reading: 'a', ...FREE, busy: true })).toEqual({ kind: 'stay' });
    expect(run(s, 40_000, 6, { reading: 'a', ...FREE }).decision.kind).toBe('stay');
    expect(s.place()).toBe('clean');
    // It then takes a whole minute of failing boundaries counted from the one after the busy one.
    expect(s.boundary(40_000 + STEP_DOWN_AFTER_MS, { reading: 'a', ...FREE })).toEqual({ kind: 'switch', to: 'a' });
  });

  test('a boundary the timer missed breaks the wait: two bad samples a minute apart with none between are not unbroken (review 4015, round 2)', () => {
    const s = createLinkSwitch('clean', STEP_DOWN_AFTER_MS, CLASS_SWITCH_MS);
    expect(s.boundary(0, { reading: 'a', ...FREE })).toEqual({ kind: 'stay' });
    // The page was frozen for a minute: the next sample is the first of a new wait, not the sixtieth second of the old one.
    expect(s.boundary(STEP_DOWN_AFTER_MS, { reading: 'a', ...FREE })).toEqual({ kind: 'stay' });
    expect(s.place()).toBe('clean');
    expect(run(s, STEP_DOWN_AFTER_MS + CLASS_SWITCH_MS, 5, { reading: 'a', ...FREE }).decision.kind).toBe('stay');
    expect(s.boundary(2 * STEP_DOWN_AFTER_MS, { reading: 'a', ...FREE })).toEqual({ kind: 'switch', to: 'a' });
  });

  test('the wait counts only from the first boundary of a ready stream (review 4015, round 1)', () => {
    const s = createLinkSwitch('clean');
    // The stream is still opening for the first 50 s: those boundaries start nothing.
    expect(run(s, 0, 5, { reading: 'a', ...FREE, ready: false }).decision.kind).toBe('stay');
    expect(run(s, 50_000, 6, { reading: 'a', ...FREE }).decision.kind).toBe('stay');
    expect(s.boundary(50_000 + STEP_DOWN_AFTER_MS, { reading: 'a', ...FREE })).toEqual({ kind: 'switch', to: 'a' });
  });

  test('it never steps back up, however long and however well the link reads afterwards', () => {
    const s = createLinkSwitch('a');
    expect(run(s, 0, 360, { reading: 'clean', ...FREE })).toEqual({ decision: { kind: 'stay' }, at: undefined });
    const down = createLinkSwitch('clean');
    expect(run(down, 0, 8, { reading: 'a', ...FREE }).decision).toEqual({ kind: 'switch', to: 'a' });
    expect(run(down, 100_000, 360, { reading: 'clean', ...FREE })).toEqual({
      decision: { kind: 'stay' },
      at: undefined,
    });
    expect(down.place()).toBe('a');
  });

  test('a link that reads the same as the stream changes nothing', () => {
    const s = createLinkSwitch('a');
    for (let each = 0; each < 10; each += 1)
      expect(s.boundary(each * CLASS_SWITCH_MS, { reading: 'a', ...FREE })).toEqual({ kind: 'stay' });
  });

  test("the call opens clean, a detector-chosen slow-link mode included: it is no choice of the person's (review 4015, round 1)", () => {
    let mode: LinkMode = 'normal';
    const withdraw = publishLinkMode({ linkMode: () => mode, subscribe: () => () => undefined });
    try {
      expect(openingPlace()).toBe('clean');
      mode = 'saver';
      expect(openingPlace()).toBe('clean');
      // The same reading still counts as a failed sample once the stream is up.
      expect(currentPlace()).toBe('a');
    } finally {
      withdraw();
    }
  });
});

describe('the backlog trigger: more than ~2 s of audio sent and not yet looked at, for ~5 s, while the machine is idle', () => {
  test('fires only after the gap has held for the whole wait', () => {
    const watch = backlogWatch();
    const behind = { sent: BACKLOG_UNITS + 10, scanned: 0, idle: true };
    expect(watch.observe({ nowMs: 0, ...behind })).toBe(false);
    expect(watch.observe({ nowMs: BACKLOG_FOR_MS - 1, ...behind })).toBe(false);
    expect(watch.observe({ nowMs: BACKLOG_FOR_MS, ...behind })).toBe(true);
  });

  test('catching up resets it', () => {
    const watch = backlogWatch();
    watch.observe({ nowMs: 0, sent: 200, scanned: 0, idle: true });
    expect(watch.observe({ nowMs: 3_000, sent: 260, scanned: 250, idle: true })).toBe(false);
    expect(watch.observe({ nowMs: 4_000, sent: 400, scanned: 0, idle: true })).toBe(false);
    expect(watch.observe({ nowMs: 4_000 + BACKLOG_FOR_MS, sent: 400, scanned: 0, idle: true })).toBe(true);
  });

  test('a machine that sends no scanned (older) or is busy with a turn is never judged behind', () => {
    const watch = backlogWatch();
    expect(watch.observe({ nowMs: 0, sent: 500, scanned: undefined, idle: true })).toBe(false);
    expect(watch.observe({ nowMs: 99_999, sent: 500, scanned: undefined, idle: true })).toBe(false);
    expect(watch.observe({ nowMs: 100_000, sent: 500, scanned: 0, idle: false })).toBe(false);
  });

  test('about two seconds of audio is 50 units', () => {
    expect(BACKLOG_UNITS).toBe(50);
  });
});
