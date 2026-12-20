import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { must } from '../support/must.ts';
import { PICTURE_CHUNK_HEADER_BYTES, PICTURE_RECORD_BYTES, encodePictureChunks } from '../../contract/index.ts';
import { MIN_PICTURE_INTERVAL_MS, NewestPicture, type PictureSink } from '../../daemon/lib/frame-policy.ts';

const picture = (mark: number, size = 100_000) => {
  const jpeg = new Uint8Array(size);
  jpeg.set([0xff, 0xd8, 0xff, mark]);
  return { width: 1080, height: 2400, jpeg };
};
const serialOf = (chunk: Uint8Array) => new DataView(chunk.buffer, chunk.byteOffset).getUint32(1, false);
/** The marks of the pictures that STARTED in these chunks (an offset-0 chunk carries the first bytes). */
const marks = (chunks: readonly Uint8Array[]) =>
  new Set(
    chunks
      .filter(chunk => new DataView(chunk.buffer, chunk.byteOffset).getUint32(13, false) === 0)
      .map(chunk => chunk[PICTURE_CHUNK_HEADER_BYTES + 3]),
  );

class Sink implements PictureSink {
  readonly sent: Uint8Array[] = [];
  held = 0;
  /** After this many accepted chunks the transport "drops" the rest. */
  budget = Number.POSITIVE_INFINITY;
  send(chunk: Uint8Array): number | undefined {
    if (this.budget <= 0) return 0;
    this.budget -= 1;
    this.sent.push(chunk);
    return chunk.length;
  }
  buffered = () => this.held;
}

describe('the newest picture wins', () => {
  test('a picture is cut into chunks of one record and an offset-0 chunk starts it', () => {
    const chunks = encodePictureChunks(3, 10, 20, picture(1).jpeg);
    expect(chunks.length).toBe(3);
    expect(chunks.every(chunk => chunk.length <= PICTURE_RECORD_BYTES)).toBe(true);
    expect(new DataView(must(chunks[0]).buffer).getUint32(13, false)).toBe(0);
    expect(encodePictureChunks(0, 1, 1, new Uint8Array(0))).toEqual([]);
  });

  test('while the pace holds a picture back, newer ones replace it: one waiting, the rest counted dropped', async () => {
    const clock = fixedClock();
    const sink = new Sink();
    const feed = new NewestPicture(sink, clock);
    feed.offer(picture(1));
    await clock.advance(0);
    const first = sink.sent.length;
    expect(first).toBeGreaterThan(0);
    for (const mark of [2, 3, 4, 5]) feed.offer(picture(mark));
    expect(feed.waiting).toBe(1);
    expect(feed.dropped).toBe(3);
    await clock.advance(MIN_PICTURE_INTERVAL_MS);
    const sentNow = sink.sent.slice(first);
    expect(marks(sentNow)).toEqual(new Set([5]));
    expect(feed.waiting).toBe(0);
  });

  test('a stream with bytes already buffered gets nothing more, and the newest waits for room', async () => {
    const clock = fixedClock();
    const sink = new Sink();
    sink.held = 1;
    const feed = new NewestPicture(sink, clock);
    feed.offer(picture(1));
    feed.offer(picture(2));
    await clock.advance(500);
    expect(sink.sent).toEqual([]);
    expect(feed.waiting).toBe(1);
    sink.held = 0;
    await clock.advance(20);
    expect(marks(sink.sent)).toEqual(new Set([2]));
  });

  test('a picture the transport dropped part-way is sent again whole under a new serial, unless a newer one took its place', async () => {
    const clock = fixedClock();
    const sink = new Sink();
    const feed = new NewestPicture(sink, clock);
    sink.budget = 1;
    feed.offer(picture(1));
    await clock.advance(0);
    expect(sink.sent.length).toBe(1);
    sink.budget = Number.POSITIVE_INFINITY;
    await clock.advance(20);
    const resent = sink.sent.slice(1);
    expect(resent.length).toBe(3);
    expect(serialOf(must(resent[0]))).toBe(1);
    expect(serialOf(must(sink.sent[0]))).toBe(0);

    sink.budget = 1;
    feed.offer(picture(2));
    await clock.advance(100);
    sink.budget = Number.POSITIVE_INFINITY;
    feed.offer(picture(3));
    await clock.advance(100);
    expect(marks(sink.sent.slice(-3))).toEqual(new Set([3]));
  });

  test('closing drops what is held and stops every timer', async () => {
    const clock = fixedClock();
    const sink = new Sink();
    sink.held = 1;
    const feed = new NewestPicture(sink, clock);
    feed.offer(picture(1));
    feed.close();
    expect(feed.waiting).toBe(0);
    expect(clock.pending()).toBe(0);
    feed.offer(picture(2));
    expect(feed.waiting).toBe(0);
  });

  test('a picture that can never be chunked is dropped once, not retried for ever, and the next picture is still sent', async () => {
    const clock = fixedClock();
    const sink = new Sink();
    const feed = new NewestPicture(sink, clock);
    feed.offer({ width: 1080, height: 2400, jpeg: new Uint8Array(0) });
    await clock.advance(0);
    expect(sink.sent).toEqual([]);
    expect(feed.waiting).toBe(0);
    expect(clock.pending()).toBe(0);
    feed.offer(picture(9));
    await clock.advance(MIN_PICTURE_INTERVAL_MS);
    expect(marks(sink.sent)).toEqual(new Set([9]));
  });
});
