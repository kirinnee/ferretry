import { describe, expect, test } from 'bun:test';
import {
  NOTE_HEARD_WORDS,
  NOTE_UNHEARD_WORDS,
  SPEAK_FRAME_BYTES,
  StreamProtocolError,
  decodeLineFrame,
  encodeHushFrame,
  noteText,
  speechCutOfWords,
} from '../../../contract/index.ts';

const words = (count: number, word = 'w'): string[] => Array.from({ length: count }, (_, at) => `${word}${at}`);

describe("the position of the device's own voice, in words (V4)", () => {
  test('a hush frame carries a text cut and decodes to it', () => {
    const frame = encodeHushFrame({ heard: 'One two', notHeard: 'three.' });
    expect(frame).toHaveLength(SPEAK_FRAME_BYTES);
    expect(decodeLineFrame(frame)).toEqual({ t: 'hush', cut: { heard: 'One two', notHeard: 'three.' } });
  });

  test('a cut of both kinds at once, or with an extra field, is not a frame the stream defines', () => {
    const both = JSON.stringify({ t: 'hush', cut: { id: 0, samples: 0, heard: 'a', notHeard: 'b' } });
    expect(() => decodeLineFrame(both.padEnd(SPEAK_FRAME_BYTES))).toThrow(StreamProtocolError);
    const extra = JSON.stringify({ t: 'hush', cut: { heard: 'a', notHeard: 'b', more: 1 } });
    expect(() => decodeLineFrame(extra.padEnd(SPEAK_FRAME_BYTES))).toThrow(StreamProtocolError);
  });

  test('a text cut that cannot fit one frame is refused rather than sent short', () => {
    expect(() => encodeHushFrame({ heard: 'x'.repeat(1_000), notHeard: 'y'.repeat(1_000) })).toThrow(
      StreamProtocolError,
    );
  });

  test('every word heard is no cut: there is nothing to tell', () => {
    expect(speechCutOfWords(words(5), [])).toBeUndefined();
  });

  test('the newest words heard and the first words not heard are kept, one more of each than the note quotes', () => {
    const cut = speechCutOfWords(words(40), words(60, 'n'));
    expect(cut?.heard.split(' ')).toEqual(words(40).slice(-(NOTE_HEARD_WORDS + 1)));
    expect(cut?.notHeard.split(' ')).toEqual(words(60, 'n').slice(0, NOTE_UNHEARD_WORDS + 1));
  });

  test('what the device sends makes the note the machine would make: with the "…" marks when there was more', () => {
    const cut = speechCutOfWords(words(40), words(60, 'n'));
    const heard = cut?.heard.split(' ') ?? [];
    const notHeard = cut?.notHeard.split(' ') ?? [];
    expect(noteText(heard, notHeard)).toBe(noteText(words(40), words(60, 'n')));
    expect(noteText(heard, notHeard)).toContain('"… ');
    expect(noteText(heard, notHeard)).toContain(' …"');
  });

  test('the longest cut of the longest words still fits a frame, with multi-byte words too', () => {
    for (const word of ['x'.repeat(200), '语'.repeat(200), '😀'.repeat(100), '"'.repeat(100)]) {
      const cut = speechCutOfWords(
        Array.from({ length: 50 }, () => word),
        Array.from({ length: 50 }, () => word),
      );
      expect(cut).toBeDefined();
      const frame = encodeHushFrame(cut);
      expect(new TextEncoder().encode(frame)).toHaveLength(SPEAK_FRAME_BYTES);
      // Something of each side survives, so the ferret is told where it was cut and what to carry on from.
      expect(cut?.notHeard.length).toBeGreaterThan(0);
    }
  });
});
