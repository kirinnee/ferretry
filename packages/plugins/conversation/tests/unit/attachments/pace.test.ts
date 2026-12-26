import { describe, expect, test } from 'bun:test';
import { RELAY_DAY_CEILING_BYTES, RELAY_DAY_RESERVE_BYTES, UPLOAD_PIECE_BYTES } from '../../../contract/index.ts';
import { RelayPace, startOfDay } from '../../../daemon/attachments/large/pace.ts';
import { carrierOf } from '../../../daemon/attachments/large/routes.ts';
import { roomRefusal, sizeWords } from '../../../daemon/attachments/large/room.ts';

const NOON = Date.UTC(2026, 11, 26, 12, 0, 0);

describe('the pace of files over the relay', () => {
  test('two pieces go at once, then the bucket is empty and says when to come back', () => {
    const clock = { now: NOON };
    const pace = new RelayPace(() => clock.now);
    expect(pace.admit(UPLOAD_PIECE_BYTES).kind).toBe('go');
    const second = pace.admit(UPLOAD_PIECE_BYTES);
    expect(second.kind).toBe('go');
    expect(second).toMatchObject({ waitMs: expect.any(Number) });
    const third = pace.admit(UPLOAD_PIECE_BYTES);
    expect(third.kind).toBe('slow');
    if (third.kind === 'slow') expect(third.retryAfterMs).toBeGreaterThan(200);
    clock.now += 300;
    expect(pace.admit(UPLOAD_PIECE_BYTES).kind).toBe('go');
  });

  test('over a long time the pace is at most 4 MB of file a second, whatever is asked', () => {
    const clock = { now: NOON };
    const pace = new RelayPace(() => clock.now);
    let moved = 0;
    for (let tick = 0; tick < 60_000; tick += 10) {
      clock.now = NOON + tick;
      while (pace.admit(UPLOAD_PIECE_BYTES).kind === 'go') moved += UPLOAD_PIECE_BYTES;
    }
    expect(moved / 60).toBeLessThanOrEqual(4_000_000 + (2 * UPLOAD_PIECE_BYTES) / 60 + 1);
    expect(moved / 60).toBeGreaterThan(3_500_000);
  });

  test('the day pauses files before the ceiling and goes on at the next UTC midnight', () => {
    const clock = { now: NOON };
    const pace = new RelayPace(() => clock.now, 1e12);
    const allowed = RELAY_DAY_CEILING_BYTES - RELAY_DAY_RESERVE_BYTES;
    let sent = 0;
    let verdict = pace.admit(UPLOAD_PIECE_BYTES);
    while (verdict.kind !== 'paused' && sent < allowed * 2) {
      clock.now += 1000;
      sent += UPLOAD_PIECE_BYTES * (4 / 3);
      verdict = pace.admit(UPLOAD_PIECE_BYTES);
    }
    expect(verdict.kind).toBe('paused');
    expect(pace.sentToday()).toBeLessThanOrEqual(allowed);
    expect(allowed).toBeLessThanOrEqual(RELAY_DAY_CEILING_BYTES - 5 * 1024 ** 3);
    if (verdict.kind === 'paused') expect(verdict.resumeAtMs).toBe(startOfDay(clock.now) + 86_400_000);
    clock.now = startOfDay(clock.now) + 86_400_000 + 1;
    expect(pace.admit(UPLOAD_PIECE_BYTES).kind).toBe('go');
    expect(pace.sentToday()).toBeLessThan(2 * UPLOAD_PIECE_BYTES);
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
