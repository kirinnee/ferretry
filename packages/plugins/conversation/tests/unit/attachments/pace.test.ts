import { describe, expect, test } from 'bun:test';
import { RELAY_DAY_CEILING_BYTES, RELAY_DAY_RESERVE_BYTES, UPLOAD_PIECE_BYTES } from '../../../contract/index.ts';
import { type DayMarkStore, MARK_STEP_BYTES, RelayPace, startOfDay } from '../../../daemon/attachments/large/pace.ts';
import { carrierOf, countAndHold } from '../../../daemon/attachments/large/routes.ts';
import { roomRefusal, sizeWords } from '../../../daemon/attachments/large/room.ts';

const NOON = Date.UTC(2026, 11, 26, 12, 0, 0);
const GB = 1_000_000_000;

/** A mark kept in memory, standing for the state file; `unreadable` and `failing` stand for a damaged and a full disk. */
const marks = (start?: { day: number; mark: number }) => {
  const box = { value: start, unreadable: false, failing: false, writes: 0 };
  const store: DayMarkStore = {
    read: async () => (box.unreadable ? 'unreadable' : box.value),
    write: async value => {
      if (box.failing) throw new Error('disk full');
      box.writes += 1;
      box.value = value;
    },
  };
  return { box, store };
};

describe('the pace of files over the relay', () => {
  test('two pieces go at once, then the bucket is empty and says when to come back', async () => {
    const clock = { now: NOON };
    const pace = new RelayPace(() => clock.now);
    expect((await pace.gate(UPLOAD_PIECE_BYTES)).kind).toBe('go');
    expect((await pace.gate(UPLOAD_PIECE_BYTES)).kind).toBe('go');
    const third = await pace.gate(UPLOAD_PIECE_BYTES);
    expect(third.kind).toBe('slow');
    if (third.kind === 'slow') expect(third.retryAfterMs).toBeGreaterThan(50);
    clock.now += 300;
    expect((await pace.gate(UPLOAD_PIECE_BYTES)).kind).toBe('go');
  });

  test('a 30 MiB file is read in 4 MiB reads through the real gate: no read is slow for ever, and the pace holds', async () => {
    const clock = { now: NOON };
    const pace = new RelayPace(() => clock.now);
    const read = 4 * 1024 * 1024;
    let moved = 0;
    let slowInARow = 0;
    let mostInARow = 0;
    for (let guard = 0; moved < 30 * 1024 * 1024 && guard < 1000; guard += 1) {
      const answer = await pace.gate(read);
      if (answer.kind === 'slow') {
        slowInARow += 1;
        mostInARow = Math.max(mostInARow, slowInARow);
        clock.now += answer.retryAfterMs;
        continue;
      }
      expect(answer.kind).toBe('go');
      slowInARow = 0;
      moved += read;
    }
    expect(moved).toBeGreaterThanOrEqual(30 * 1024 * 1024);
    expect(mostInARow).toBeLessThanOrEqual(2);
    const seconds = (clock.now - NOON) / 1000;
    // 4 MB a second, less what the bucket held at the start: about seven seconds, never an instant and never for ever.
    expect(seconds).toBeGreaterThan(5.5);
    expect(seconds).toBeLessThan(9);
  });

  test('a one-request upload or download over the relay is counted and its answer held (at most 5 s); a free connection is neither', async () => {
    const clock = { now: NOON };
    const pace = new RelayPace(() => clock.now);
    const slept: number[] = [];
    const hold = countAndHold(
      { countRequest: async (bytes: number) => await pace.take(bytes) } as never,
      async ms => void slept.push(ms),
    );
    await hold('free', 3 * 1024 * 1024);
    expect(await pace.sentToday()).toBe(0);
    expect(slept).toEqual([]);
    for (let request = 0; request < 6; request += 1) await hold('relay', 4 * 1024 * 1024);
    expect(await pace.sentToday()).toBeGreaterThan(6 * 4 * 1024 * 1024);
    expect(slept.length).toBeGreaterThan(0);
    expect(Math.max(...slept)).toBeLessThanOrEqual(5_000);
  });

  test('a piece that is here is always taken: the bucket goes below zero and the wait grows', async () => {
    const pace = new RelayPace(() => NOON);
    const waits: number[] = [];
    for (let piece = 0; piece < 6; piece += 1) waits.push((await pace.take(UPLOAD_PIECE_BYTES)).waitMs);
    expect(waits.every((wait, at) => at === 0 || wait > (waits[at - 1] as number))).toBe(true);
    expect(waits[5]).toBeGreaterThan(1000);
    expect(await pace.sentToday()).toBe(Math.ceil(UPLOAD_PIECE_BYTES * (4 / 3)) * 6);
  });

  test('over a long time the pace is at most 4 MB of file a second, whatever is asked', async () => {
    const clock = { now: NOON };
    const pace = new RelayPace(() => clock.now);
    let moved = 0;
    for (let tick = 0; tick < 60_000; tick += 10) {
      clock.now = NOON + tick;
      while ((await pace.gate(UPLOAD_PIECE_BYTES)).kind === 'go') moved += UPLOAD_PIECE_BYTES;
    }
    // The bucket's two pieces at the start, and one read that took it below zero: nothing more than that above the pace.
    expect(moved / 60).toBeLessThanOrEqual(4_000_000 + (3 * UPLOAD_PIECE_BYTES) / 60 + 1);
    expect(moved / 60).toBeGreaterThan(3_500_000);
  });

  test('the day pauses files before the ceiling and goes on at the next UTC midnight; a piece that is here is still taken', async () => {
    const clock = { now: NOON };
    const pace = new RelayPace(() => clock.now, undefined, 1e12);
    const allowed = RELAY_DAY_CEILING_BYTES - RELAY_DAY_RESERVE_BYTES;
    let verdict = await pace.gate(UPLOAD_PIECE_BYTES);
    for (let step = 0; verdict.kind !== 'paused' && step < 20_000; step += 1) {
      clock.now += 1000;
      verdict = await pace.gate(UPLOAD_PIECE_BYTES);
    }
    expect(verdict.kind).toBe('paused');
    expect(await pace.sentToday()).toBeLessThanOrEqual(allowed);
    expect(allowed).toBeLessThanOrEqual(RELAY_DAY_CEILING_BYTES - 5 * 1024 ** 3);
    if (verdict.kind === 'paused') expect(verdict.resumeAtMs).toBe(startOfDay(clock.now) + 86_400_000);
    const taken = await pace.take(UPLOAD_PIECE_BYTES);
    expect(taken.paused?.resumeAtMs).toBe(startOfDay(clock.now) + 86_400_000);
    clock.now = startOfDay(clock.now) + 86_400_000 + 1;
    expect((await pace.gate(UPLOAD_PIECE_BYTES)).kind).toBe('go');
    expect(await pace.sentToday()).toBeLessThan(2 * UPLOAD_PIECE_BYTES);
  });

  test('a restart does not forget the day: 10 GB, a restart, 10 GB closes files, not the chats', async () => {
    const clock = { now: NOON };
    const { box, store } = marks();
    const before = new RelayPace(() => clock.now, store, 1e12);
    await before.take(10 * GB);
    const counted = await before.sentToday();
    const after = new RelayPace(() => clock.now, store, 1e12);
    expect(await after.sentToday()).toBeGreaterThanOrEqual(counted);
    expect((await after.gate(10 * GB)).kind).toBe('paused');
    expect(box.writes).toBe(1);
  });

  test('the mark is written seldom and stands ahead of the count', async () => {
    const clock = { now: NOON };
    const { box, store } = marks();
    const pace = new RelayPace(() => clock.now, store, 1e12);
    for (let piece = 0; piece < 100; piece += 1) await pace.take(UPLOAD_PIECE_BYTES);
    expect(box.writes).toBe(1);
    expect(box.value?.mark).toBeGreaterThanOrEqual((await pace.sentToday()) + MARK_STEP_BYTES / 4);
    // Another day's mark is not this day's count.
    const yesterday = marks({ day: startOfDay(NOON) - 86_400_000, mark: 14 * GB });
    expect(await new RelayPace(() => clock.now, yesterday.store).sentToday()).toBe(0);
  });

  test('a mark that cannot be read, or written, counts the day as nearly full and says so', async () => {
    const unreadable = marks();
    unreadable.box.unreadable = true;
    const blind = new RelayPace(() => NOON, unreadable.store, 1e12);
    const refused = await blind.gate(UPLOAD_PIECE_BYTES);
    expect(refused).toMatchObject({ kind: 'paused', unknown: true });
    const failing = marks();
    failing.box.failing = true;
    const pace = new RelayPace(() => NOON, failing.store, 1e12);
    const taken = await pace.take(UPLOAD_PIECE_BYTES);
    expect(taken.paused?.unknown).toBe(true);
    // The next day starts clean.
    expect((await new RelayPace(() => NOON + 86_400_000, failing.store).gate(UPLOAD_PIECE_BYTES)).kind).toBe('go');
  });
});

describe('which connection it is', () => {
  const carried = (carrier: string) => ({ kind: 'carried', carrier }) as never;
  test('only a connection that says it is not the relay goes without a pace; if in doubt it is the relay', () => {
    expect(carrierOf({ kind: 'local', privileged: false } as never)).toBe('free');
    for (const carrier of ['direct', 'webrtc', 'tunnel']) expect(carrierOf(carried(carrier))).toBe('free');
    expect(carrierOf(carried('relay'))).toBe('relay');
    expect(carrierOf(carried('something-new'))).toBe('relay');
    expect(carrierOf({ kind: 'delegated', by: 'connector', grant: 'g' } as never)).toBe('relay');
    expect(carrierOf({ kind: 'door', door: 'tunnel' } as never)).toBe('free');
    expect(carrierOf({ kind: 'door', door: 'own', plugin: 'x' } as never)).toBe('relay');
  });
});

describe('the room a file needs', () => {
  test('says the one sentence of the owner, with the numbers', () => {
    expect(roomRefusal(12e9, 9e9, 0)).toContain(
      'This file needs 12 GB. Only 9 GB are free, and Ferretry keeps 5 GB free.',
    );
  });
  test('fits when the file and the 5 GB stay free, counting the other uploads', () => {
    expect(roomRefusal(1e9, 6e9, 0)).toBeUndefined();
    expect(roomRefusal(1e9, 6e9, 1)).toBeDefined();
    expect(roomRefusal(1e9, 8e9, 2e9)).toBeUndefined();
    expect(roomRefusal(1e9, 8e9, 2.5e9)).toBeDefined();
  });
  test('a disk that cannot be read turns nothing away', () => {
    expect(roomRefusal(1e12, undefined, 0)).toBeUndefined();
  });
  test('sizes read plainly', () => {
    expect(sizeWords(12e9)).toBe('12 GB');
    expect(sizeWords(9.44e9)).toBe('9.4 GB');
    expect(sizeWords(700e6)).toBe('700 MB');
  });
});
