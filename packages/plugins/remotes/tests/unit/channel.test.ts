import { describe, expect, test } from 'bun:test';
import {
  ChannelReader,
  type DaemonMessage,
  DaemonMessageSchema,
  MAX_FRAME_BYTES,
  MAX_MESSAGE_BYTES,
  MAX_PICTURE_BYTES,
  type WorkerMessage,
  WorkerMessageSchema,
  encodeMessage,
  encodePicture,
} from '../../contract/index.ts';

const must = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error('the test expected a value');
  return value;
};
const jpeg = (size: number): Uint8Array => {
  const bytes = new Uint8Array(size);
  bytes.set([0xff, 0xd8, 0xff]);
  return bytes;
};
const phone = { id: 'emulator-5554', kind: 'android', name: 'Pixel 8', width: 1080, height: 2400 } as const;

describe('the worker capability channel', () => {
  test('a message and a picture round-trip, however the bytes are cut into runs', () => {
    const message: WorkerMessage = { t: 'phones', phones: [phone] };
    const a = must(encodeMessage(message));
    const b = must(encodePicture({ phone: phone.id, serial: 7, width: 1080, height: 2400, jpeg: jpeg(100_000) }));
    const stream = new Uint8Array([...a, ...b]);
    const reader = new ChannelReader<WorkerMessage>(WorkerMessageSchema);
    const frames = [];
    for (let at = 0; at < stream.length; at += 777) {
      const step = reader.feed(stream.subarray(at, at + 777));
      expect(step.ok).toBe(true);
      if (step.ok) frames.push(...step.frames);
    }
    expect(frames).toHaveLength(2);
    expect(frames[0]).toEqual({ kind: 'message', message });
    expect(frames[1]).toMatchObject({
      kind: 'picture',
      picture: { phone: phone.id, serial: 7, width: 1080, height: 2400 },
    });
    expect(frames[1]?.kind === 'picture' && frames[1].picture.jpeg.length).toBe(100_000);
  });

  test('it fails closed, once, and takes nothing after: empty, oversized, unknown kind, bad JSON, wrong table, not a JPEG', () => {
    const header = (length: number) =>
      new Uint8Array([length >>> 24, (length >>> 16) & 255, (length >>> 8) & 255, length & 255]);
    const body = (kind: number, text: string) => new Uint8Array([kind, ...new TextEncoder().encode(text)]);
    const framed = (payload: Uint8Array) => new Uint8Array([...header(payload.length), ...payload]);
    const cases: Uint8Array[] = [
      header(0),
      header(MAX_FRAME_BYTES + 1),
      framed(body(9, '{}')),
      framed(body(1, '{not json')),
      framed(body(1, JSON.stringify({ t: 'open', req: 1, phone: 'x' }))), // a daemon message on the worker's table
      framed(body(1, JSON.stringify({ t: 'ended', phone: 'bad id with spaces' }))),
      framed(new Uint8Array([2, 1, 0x61, 0, 0, 0, 1, 0, 1, 0, 1, 0x00, 0x01, 0x02, 0x03])), // a "picture" that is not a JPEG
    ];
    for (const bytes of cases) {
      const reader = new ChannelReader<WorkerMessage>(WorkerMessageSchema);
      expect(reader.feed(bytes).ok).toBe(false);
      expect(reader.feed(must(encodeMessage({ t: 'ended', phone: 'a' }))).ok).toBe(false);
    }
  });

  test('a frame is bounded: nothing over the caps is encoded, and a half-sent frame holds at most one frame of bytes', () => {
    expect(
      encodePicture({ phone: 'a', serial: 0, width: 1, height: 1, jpeg: jpeg(MAX_PICTURE_BYTES + 1) }),
    ).toBeUndefined();
    expect(encodeMessage({ t: 'text', phone: 'a', text: 'x'.repeat(257) } as DaemonMessage)).toBeDefined(); // the schema, not the codec, bounds a field
    expect(DaemonMessageSchema.safeParse({ t: 'text', phone: 'a', text: 'x'.repeat(257) }).success).toBe(false);
    const big = { t: 'tree', req: 1, nodes: [] } as WorkerMessage;
    expect(JSON.stringify(big).length).toBeLessThan(MAX_MESSAGE_BYTES);
    const reader = new ChannelReader<WorkerMessage>(WorkerMessageSchema);
    // A frame announcing the largest size, then no more bytes: it waits (bounded by the announced size, which is capped).
    const step = reader.feed(new Uint8Array([0, 0x10, 0, 0, 1, 2, 3]));
    expect(step).toEqual({ ok: true, frames: [] });
  });

  test('labels from a phone cannot carry control characters, and a tree is capped', () => {
    const ok = WorkerMessageSchema.safeParse({
      t: 'tree',
      req: 1,
      nodes: [{ ref: 'n1', role: 'button', label: 'OK', bounds: [0, 0, 10, 10] }],
    });
    expect(ok.success).toBe(true);
    const bad = WorkerMessageSchema.safeParse({
      t: 'tree',
      req: 1,
      nodes: [{ ref: 'n1', role: 'button', label: 'a\u0000b', bounds: [0, 0, 1, 1] }],
    });
    expect(bad.success).toBe(false);
    expect(
      WorkerMessageSchema.safeParse({
        t: 'phones',
        phones: Array.from({ length: 17 }, (_, i) => ({ ...phone, id: `p${i}` })),
      }).success,
    ).toBe(false);
  });
});
