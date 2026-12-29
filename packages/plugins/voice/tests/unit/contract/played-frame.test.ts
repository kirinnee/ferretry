import { describe, expect, test } from 'bun:test';
import { SPEAK_FRAME_BYTES, StreamProtocolError, decodeLineFrame, encodePlayedFrame } from '../../../contract/index.ts';

const counts = { gaps: 3, longestGapMs: 410, gapMs: 900, pauses: 2, pauseMs: 2_600, unseen: 0 };

describe('the played frame: what the person heard, in numbers', () => {
  test('is the same fixed size as every other text frame, and reads back whole', () => {
    const text = encodePlayedFrame(counts);
    expect(new TextEncoder().encode(text).byteLength).toBe(SPEAK_FRAME_BYTES);
    expect(decodeLineFrame(text)).toEqual({ t: 'played', ...counts });
  });

  test('carries no word: an extra key is refused, so no text can ride in it', () => {
    const text = JSON.stringify({ t: 'played', ...counts, text: 'hello' });
    const padded = text + ' '.repeat(SPEAK_FRAME_BYTES - new TextEncoder().encode(text).byteLength);
    expect(() => decodeLineFrame(padded)).toThrow(StreamProtocolError);
  });

  test('a negative or fractional number is refused', () => {
    expect(() => encodePlayedFrame({ ...counts, gaps: -1 })).toThrow();
    expect(() => encodePlayedFrame({ ...counts, gapMs: 1.5 })).toThrow();
  });
});
