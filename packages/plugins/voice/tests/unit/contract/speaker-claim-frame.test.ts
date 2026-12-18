import { describe, expect, test } from 'bun:test';
import {
  ClaimFrameSchema,
  SPEAK_FRAME_BYTES,
  SpeakerSnapshotSchema,
  StreamProtocolError,
  decodeClaimFrame,
  decodeSpeakerFrame,
  encodeClaimFrame,
  encodeSpeakFrame,
  encodeSpeakerFrame,
} from '../../../contract/index.ts';

/** "That was me": the claim frame is a text frame of the stream's one fixed size, like the speaker answer. */

const bytes = (text: string): number => new TextEncoder().encode(text).byteLength;

describe('the claim frame', () => {
  test('round trips at the fixed frame size', () => {
    const text = encodeClaimFrame({ t: 'claim', turn: 7 });
    expect(bytes(text)).toBe(SPEAK_FRAME_BYTES);
    expect(decodeClaimFrame(text)).toEqual({ t: 'claim', turn: 7 });
    expect(decodeClaimFrame(encodeClaimFrame({ t: 'claim', turn: 0 }))).toEqual({ t: 'claim', turn: 0 });
  });

  test('another size is a protocol error, in either direction', () => {
    const text = encodeClaimFrame({ t: 'claim', turn: 1 });
    expect(() => decodeClaimFrame(text.slice(0, -1))).toThrow(StreamProtocolError);
    expect(() => decodeClaimFrame(`${text} `)).toThrow(StreamProtocolError);
    expect(() => decodeClaimFrame(JSON.stringify({ t: 'claim', turn: 1 }))).toThrow(StreamProtocolError);
  });

  test('a claim that is not one the stream defines is a protocol error', () => {
    const pad = (json: string): string => json + ' '.repeat(SPEAK_FRAME_BYTES - bytes(json));
    for (const bad of [
      { t: 'claim' },
      { t: 'claim', turn: -1 },
      { t: 'claim', turn: 1.5 },
      { t: 'claim', turn: '1' },
      { t: 'claim', turn: 1, words: 'sneaked in' },
    ])
      expect(() => decodeClaimFrame(pad(JSON.stringify(bad)))).toThrow(StreamProtocolError);
    expect(ClaimFrameSchema.safeParse({ t: 'claim', turn: 3 }).success).toBe(true);
  });

  test('another kind of frame is not a claim, and a claim is not a speaker answer or a line', () => {
    expect(decodeClaimFrame(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'me' }))).toBeUndefined();
    expect(decodeClaimFrame(encodeSpeakFrame({ t: 'speak', id: 0, text: 'hello' }))).toBeUndefined();
    expect(decodeClaimFrame('not json')).toBeUndefined();
    const claim = encodeClaimFrame({ t: 'claim', turn: 2 });
    expect(decodeSpeakerFrame(claim)).toBeUndefined();
  });
});

describe('the claim outcome in the speaker snapshot', () => {
  test('is optional, fixed in shape, and holds no free text', () => {
    expect(SpeakerSnapshotSchema.safeParse({ lock: 'locked' }).success).toBe(true);
    expect(
      SpeakerSnapshotSchema.safeParse({
        lock: 'locked',
        claims: [{ turn: 1, outcome: 'sent', sendId: 'abc:1' }],
      }).success,
    ).toBe(true);
    // Only the newest result rides a snapshot: more would crowd the live words out of a class A slot.
    expect(
      SpeakerSnapshotSchema.safeParse({
        lock: 'locked',
        claims: [
          { turn: 1, outcome: 'sent', sendId: 'abc:1' },
          { turn: 2, outcome: 'dropped', code: 'claim_expired' },
        ],
      }).success,
    ).toBe(false);
    expect(SpeakerSnapshotSchema.safeParse({ lock: 'locked', claims: [] }).success).toBe(false);
    expect(
      SpeakerSnapshotSchema.safeParse({ lock: 'locked', claims: [{ turn: 1, outcome: 'sent', words: 'x' }] }).success,
    ).toBe(false);
  });
});
