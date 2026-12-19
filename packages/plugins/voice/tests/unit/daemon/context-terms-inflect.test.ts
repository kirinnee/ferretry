import { describe, expect, test } from 'bun:test';
import { extractTerms, repairWithTerms } from '../../../daemon/lib/stream/context-terms.ts';

/**
 * Round-3 review of PR 3627. Everyday speech is never rewritten, and an inflection of a term is everyday speech:
 * "the boards look good" is not a mishearing of `Board`. A real slip inside a word is still put right.
 */
const repairIn = (said: string, messages: readonly string[]): string =>
  repairWithTerms(said, extractTerms(messages)).text;

const CONTEXT = ['I moved it to the Board and opened a Review; the `render` helper and the Worker are done.'];

describe('a plural or inflection of a term is left alone', () => {
  test.each([
    'the boards look good',
    'the reviews are in',
    'it renders fine',
    'the workers are slow',
    'Cancel the reviews.',
  ])('%p stays as said', said => {
    expect(repairIn(said, CONTEXT)).toBe(said);
  });

  test.each([
    'we are reviewing it',
    'it is rendering now',
    'the reviewed change',
    'a bigger reviewer',
    'the rendered page',
    'the rendering is slow',
    'the boarded plane',
    'the worked example',
    'a reviewers panel',
  ])('-ing, -ed and -er forms: %p stays as said', said => {
    expect(repairIn(said, CONTEXT)).toBe(said);
  });

  test('the term itself, and a term heard as its own plural, stay as they are', () => {
    expect(repairIn('the Board looks good', CONTEXT)).toBe('the Board looks good');
    expect(repairIn('the Workers are slow', ['Ask the Worker about it.'])).toBe('the Workers are slow');
    expect(repairIn('the worker is slow', ['Ask the Workers about it.'])).toBe('the worker is slow');
    expect(repairIn('the queries ran', ['I wrote a Query helper.'])).toBe('the queries ran');
  });
});

describe('a real misheard name is still put right', () => {
  test('a one-letter slip inside the word', () => {
    expect(repairIn('open the snapshat file', ['I changed the Snapshot module.'])).toBe('open the Snapshot file');
    expect(repairIn('ask kokaro about it', ['We talked to Kokoro today.'])).toBe('ask Kokoro about it');
    expect(repairIn('the parakeat is slow', ['We fixed the Parakeet today.'])).toBe('the Parakeet is slow');
  });

  test('a slip at the start and a sound-alike spelling', () => {
    expect(repairIn('we asked cansell', ['We asked Kansell today.'])).toBe('we asked Kansell');
    expect(repairIn('say cocoro again', ['We talked to Kokoro today.'])).toBe('say Kokoro again');
  });
});
