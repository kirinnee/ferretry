import { describe, expect, test } from 'bun:test';
import {
  SPEAK_FRAME_BYTES,
  StreamProtocolError,
  decodeSpeakFrame,
  encodeSpeakFrame,
  fitSpeakText,
} from '../../../contract/index.ts';

const bytesOf = (text: string): number => new TextEncoder().encode(text).byteLength;

describe('the speak frame', () => {
  test('is exactly 1,024 bytes of JSON whatever it says, and reads back as the plain record it is', () => {
    const short = encodeSpeakFrame({ t: 'speak', id: 0, text: 'Hi.' });
    const long = encodeSpeakFrame({ t: 'speak', id: 7, text: 'Ünïcode ✓ and 日本語 and "quotes"' });
    expect(bytesOf(short)).toBe(SPEAK_FRAME_BYTES);
    expect(bytesOf(long)).toBe(SPEAK_FRAME_BYTES);
    expect(JSON.parse(short)).toEqual({ t: 'speak', id: 0, text: 'Hi.' });
    expect(decodeSpeakFrame(long)).toEqual({ t: 'speak', id: 7, text: 'Ünïcode ✓ and 日本語 and "quotes"' });
  });

  test('a line that does not fit, a wrong size, bad JSON and another shape are protocol errors', () => {
    expect(() => encodeSpeakFrame({ t: 'speak', id: 0, text: 'x'.repeat(2_000) })).toThrow(StreamProtocolError);
    expect(() => decodeSpeakFrame('{"t":"speak","id":0,"text":"hi"}')).toThrow(StreamProtocolError);
    expect(() => decodeSpeakFrame('x'.repeat(SPEAK_FRAME_BYTES))).toThrow(StreamProtocolError);
    const other = JSON.stringify({ t: 'shout', id: 0, text: 'hi' });
    expect(() => decodeSpeakFrame(other.padEnd(SPEAK_FRAME_BYTES))).toThrow(StreamProtocolError);
  });

  test('fitSpeakText leaves a short line whole and cuts a long one into pieces that each fit, at spaces', () => {
    expect(fitSpeakText('  Let me   check\nthe test. ')).toEqual(['Let me check the test.']);
    const sentence = 'word '.repeat(600).trim();
    const pieces = fitSpeakText(sentence);
    expect(pieces.length).toBeGreaterThan(2);
    for (const piece of pieces)
      expect(() => encodeSpeakFrame({ t: 'speak', id: 2_147_483_647, text: piece })).not.toThrow();
    expect(pieces.join(' ')).toBe(sentence);
    // Three-byte characters fit by bytes, not by characters.
    const wide = fitSpeakText('日本語'.repeat(400));
    expect(wide.length).toBeGreaterThan(1);
    expect(wide.join('')).toBe('日本語'.repeat(400));
    // A surrogate pair is never cut in half.
    const emoji = fitSpeakText('😀'.repeat(300));
    expect(emoji.join('')).toBe('😀'.repeat(300));
    for (const piece of emoji) expect([...piece].every(char => char === '😀')).toBe(true);
    expect(fitSpeakText('   ')).toEqual([]);
  });
});
