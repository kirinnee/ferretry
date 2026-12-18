import { describe, expect, test } from 'bun:test';
import { extractTerms, repairWithTerms } from '../../../daemon/lib/stream/context-terms.ts';

/**
 * Round-6 review of PR 3627 (B1): a repair run is one stretch of speech on ONE line. Every word of it is joined to the one
 * before by spaces or tabs alone, so a newline or a sentence mark can never be swallowed by a repair.
 */
const repairIn = (said: string, messages: readonly string[]): string =>
  repairWithTerms(said, extractTerms(messages)).text;
const KOKORO = ['We use Kokoro here.'];

describe('a repair run stays on one line and inside one sentence', () => {
  test('the positive case: "cocoa row" on one line is Kokoro', () => {
    expect(repairIn('Could you grab the cocoa row now', KOKORO)).toBe('Could you grab the Kokoro now');
  });

  test('a newline between the words is never crossed (the next sentence keeps its verb)', () => {
    const said = 'Could you grab the cocoa\nRow the boat back to shore.';
    expect(repairIn(said, KOKORO)).toBe(said);
  });

  test.each(['\r\n', '\n\n', '\n  ', ' '])('a line break %j between the words is never crossed', gap => {
    const said = `Could you grab the cocoa${gap}row the boat back to shore.`;
    expect(repairIn(said, KOKORO)).toBe(said);
  });

  test('tabs and several spaces still join a run', () => {
    expect(repairIn('grab the cocoa \t row now', KOKORO)).toBe('grab the Kokoro now');
  });

  test.each([
    'Could you grab the cocoa. Row the boat back to shore.',
    'Could you grab the cocoa! Row the boat back to shore.',
    'Could you grab the cocoa? Row the boat back to shore.',
    'Could you grab the cocoa.\nRow the boat back to shore.',
    'Could you grab the cocoa. row the boat back to shore.',
  ])('sentence punctuation ends a run: %j', said => {
    expect(repairIn(said, KOKORO)).toBe(said);
  });

  test('a code cue before a name still needs the same line', () => {
    const said = 'open the class\nCocoa row now';
    expect(repairIn(said, ['We wrote the ReplyOut class.'])).toBe(said);
  });
});
