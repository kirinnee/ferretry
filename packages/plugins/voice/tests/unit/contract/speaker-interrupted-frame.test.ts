import { describe, expect, test } from 'bun:test';
import {
  InterruptedFrameSchema,
  SPEAK_FRAME_BYTES,
  SpeakerSnapshotSchema,
  StreamProtocolError,
  decodeClaimFrame,
  decodeInterruptedFrame,
  encodeClaimFrame,
  encodeInterruptedFrame,
} from '../../../contract/index.ts';

/** "The page interrupted the work": a text frame of the stream's one fixed size, and the snapshot key that answers it. */

const bytes = (text: string): number => new TextEncoder().encode(text).byteLength;
const pad = (json: string): string => json + ' '.repeat(SPEAK_FRAME_BYTES - bytes(json));

describe('the interrupted frame', () => {
  test('round trips at the fixed frame size', () => {
    const text = encodeInterruptedFrame({ t: 'interrupted', turn: 7 });
    expect(bytes(text)).toBe(SPEAK_FRAME_BYTES);
    expect(decodeInterruptedFrame(text)).toEqual({ t: 'interrupted', turn: 7 });
    expect(decodeInterruptedFrame(encodeInterruptedFrame({ t: 'interrupted', turn: 0 }))).toEqual({
      t: 'interrupted',
      turn: 0,
    });
  });

  test('another size is a protocol error, in either direction', () => {
    const text = encodeInterruptedFrame({ t: 'interrupted', turn: 1 });
    expect(() => decodeInterruptedFrame(text.slice(0, -1))).toThrow(StreamProtocolError);
    expect(() => decodeInterruptedFrame(`${text} `)).toThrow(StreamProtocolError);
  });

  test('one the stream does not define is a protocol error', () => {
    for (const bad of [
      { t: 'interrupted' },
      { t: 'interrupted', turn: -1 },
      { t: 'interrupted', turn: 1.5 },
      { t: 'interrupted', turn: 1, words: 'sneaked in' },
    ])
      expect(() => decodeInterruptedFrame(pad(JSON.stringify(bad)))).toThrow(StreamProtocolError);
    expect(InterruptedFrameSchema.safeParse({ t: 'interrupted', turn: 3 }).success).toBe(true);
  });

  test('another kind of frame is not one, and it is not a claim', () => {
    expect(decodeInterruptedFrame(encodeClaimFrame({ t: 'claim', turn: 2 }))).toBeUndefined();
    expect(decodeClaimFrame(encodeInterruptedFrame({ t: 'interrupted', turn: 2 }))).toBeUndefined();
    expect(decodeInterruptedFrame('not json')).toBeUndefined();
  });
});

describe('the snapshot key that answers it', () => {
  test('stoppedNow is one optional turn number', () => {
    expect(SpeakerSnapshotSchema.safeParse({ lock: 'locked', stoppedNow: 4 }).success).toBe(true);
    expect(SpeakerSnapshotSchema.safeParse({ lock: 'locked' }).success).toBe(true);
    expect(SpeakerSnapshotSchema.safeParse({ lock: 'locked', stoppedNow: -1 }).success).toBe(false);
    expect(SpeakerSnapshotSchema.safeParse({ lock: 'locked', stoppedNow: 'now' }).success).toBe(false);
  });
});
