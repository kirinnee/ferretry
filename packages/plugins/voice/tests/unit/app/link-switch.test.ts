import { describe, expect, test } from 'bun:test';
import { type LinkMode, publishLinkMode } from '@ferretry/plugin-connections/contract';
import {
  BACKLOG_FOR_MS,
  BACKLOG_UNITS,
  backlogWatch,
  CLASS_SWITCH_MS,
  createLinkSwitch,
  currentPlace,
  placeOf,
  REOPEN_AFTER_MS,
  testClassOf,
} from '../../../app/lib/voice-mode/link-switch.ts';

const FREE = { turnInFlight: false, backlogged: false } as const;

describe('the slow-link mode', () => {
  test('saver mode is the phone whatever the link class reads; otherwise the class decides', () => {
    let mode: LinkMode = 'saver';
    const withdraw = publishLinkMode({ linkMode: () => mode, subscribe: () => () => undefined });
    try {
      expect(currentPlace()).toBe('phone');
      mode = 'normal';
      expect(['clean', 'a', 'phone']).toContain(currentPlace());
    } finally {
      withdraw();
    }
  });

  test('the backlog watch forgets what it saw on reset, and a phone-bound loop cannot step down further', () => {
    const watch = backlogWatch();
    const behind = { sent: BACKLOG_UNITS + 10, scanned: 0, idle: true } as const;
    watch.observe({ nowMs: 0, ...behind });
    watch.reset();
    expect(watch.observe({ nowMs: BACKLOG_FOR_MS, ...behind })).toBe(false);
    const s = createLinkSwitch('phone');
    expect(s.boundary(CLASS_SWITCH_MS, { turnInFlight: false, backlogged: true, reading: 'a' })).toEqual({
      kind: 'stay',
    });
  });
});

describe('which stream place a link class buys', () => {
  test('clean is the clean unit sizes, A the A sizes, B has no machine stream', () => {
    expect(placeOf('clean')).toBe('clean');
    expect(placeOf('A')).toBe('a');
    expect(placeOf('B')).toBe('phone');
  });

  test('a stream with no phone behind it (Talk to test) takes the smallest unit on B', () => {
    expect(testClassOf('clean')).toBe('clean');
    expect(testClassOf('A')).toBe('a');
    expect(testClassOf('B')).toBe('a');
  });
});

describe('the class changes only on the timer boundary, and quickly down but slowly up', () => {
  test('a worse link moves the stream down at the very next boundary', () => {
    const s = createLinkSwitch('clean');
    expect(s.boundary(0, { reading: 'a', ...FREE })).toEqual({ kind: 'switch', to: 'a' });
    expect(s.place()).toBe('a');
    expect(s.boundary(CLASS_SWITCH_MS, { reading: 'phone', ...FREE })).toEqual({ kind: 'phone' });
    expect(s.place()).toBe('phone');
  });

  test('a better link must hold for 60 s of boundaries before the stream goes up, and a dip resets the wait', () => {
    const s = createLinkSwitch('a');
    let now = -CLASS_SWITCH_MS; // the first boundary sees the better link at 0
    const tick = (reading: 'clean' | 'a') => {
      now += CLASS_SWITCH_MS;
      return s.boundary(now, { reading, ...FREE });
    };
    const results = [];
    for (let each = 0; each <= REOPEN_AFTER_MS / CLASS_SWITCH_MS; each += 1) results.push(tick('clean'));
    expect(results.slice(0, -1).every(result => result.kind === 'stay')).toBe(true);
    expect(results.at(-1)).toEqual({ kind: 'switch', to: 'clean' });
    // And a dip in the middle of a wait starts it over.
    const t = createLinkSwitch('a');
    expect(t.boundary(0, { reading: 'clean', ...FREE }).kind).toBe('stay');
    expect(t.boundary(30_000, { reading: 'a', ...FREE }).kind).toBe('stay');
    expect(t.boundary(40_000, { reading: 'clean', ...FREE }).kind).toBe('stay');
    expect(t.boundary(40_000 + REOPEN_AFTER_MS - 1, { reading: 'clean', ...FREE }).kind).toBe('stay');
    expect(t.boundary(40_000 + REOPEN_AFTER_MS, { reading: 'clean', ...FREE })).toEqual({
      kind: 'switch',
      to: 'clean',
    });
  });

  test('B to A after 60 s reopens the machine stream', () => {
    const s = createLinkSwitch('phone');
    expect(s.boundary(0, { reading: 'a', ...FREE }).kind).toBe('stay');
    expect(s.boundary(REOPEN_AFTER_MS, { reading: 'a', ...FREE })).toEqual({ kind: 'reopen', to: 'a' });
  });

  test('a turn in flight settles first: nothing changes at that boundary, the next one asks again', () => {
    const s = createLinkSwitch('clean');
    expect(s.boundary(0, { reading: 'a', turnInFlight: true, backlogged: false })).toEqual({ kind: 'stay' });
    expect(s.place()).toBe('clean');
    expect(s.boundary(CLASS_SWITCH_MS, { reading: 'a', ...FREE })).toEqual({ kind: 'switch', to: 'a' });
  });

  test('the backlog steps the class down one: clean to A, A to the phone, whatever the reading says', () => {
    const s = createLinkSwitch('clean');
    expect(s.boundary(0, { reading: 'clean', turnInFlight: false, backlogged: true })).toEqual({
      kind: 'switch',
      to: 'a',
    });
    expect(s.boundary(10_000, { reading: 'clean', turnInFlight: false, backlogged: true })).toEqual({ kind: 'phone' });
  });

  test('a link that reads the same as the stream changes nothing', () => {
    const s = createLinkSwitch('a');
    for (let each = 0; each < 10; each += 1)
      expect(s.boundary(each * CLASS_SWITCH_MS, { reading: 'a', ...FREE })).toEqual({ kind: 'stay' });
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
