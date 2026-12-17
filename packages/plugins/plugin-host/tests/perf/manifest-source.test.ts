import { describe, expect, test } from 'bun:test';
import { MAX_MANIFEST_CHARS, readManifest } from '../../daemon/lib/manifest-source.ts';

/**
 * The manifest is read on the daemon's main loop, in the folder scan, for a file up to the folder's 1 MiB limit that a hostile
 * or careless author wrote. Whatever shape it has, reading it must cost a few milliseconds, never a pause anyone can feel.
 */
const SDK = "import { definePlugin } from '@ferretry/kernel/manifest';\n";
const wrap = (value: string): string => `${SDK}export default definePlugin({ id: 'x', note: ${value} });\n`;
/** What the folder allows a file to be, and what the reader reads. */
const FOLDER_LIMIT = 1024 * 1024;
const LIMIT = MAX_MANIFEST_CHARS;
/** Median of a few runs: the box is shared, and one slow slice is the machine's, not the reader's. */
const timed = (text: string): number => {
  const runs: number[] = [];
  for (let run = 0; run < 5; run += 1) {
    const started = performance.now();
    readManifest(text);
    runs.push(performance.now() - started);
  }
  return runs.sort((a, b) => a - b)[2] as number;
};

describe('reading the largest manifest the reader accepts is a few milliseconds, whatever its shape', () => {
  test.each([
    ['one string full of escapes', wrap(`'${'\\x41'.repeat(Math.floor((LIMIT - 200) / 4))}'`)],
    ['one string full of unicode escapes', wrap(`'${'\\u{1F600}'.repeat(Math.floor((LIMIT - 200) / 9))}'`)],
    ['a long plain string', wrap(`'${'a'.repeat(LIMIT - 200)}'`)],
    ['a long comment', `${SDK}// ${'c'.repeat(LIMIT - 200)}\nexport default definePlugin({ id: 'x' });\n`],
    ['a long block comment', `${SDK}/* ${'c'.repeat(LIMIT - 200)} */\nexport default definePlugin({ id: 'x' });\n`],
    ['a very long list of numbers', wrap(`[${'12345,'.repeat(Math.floor(LIMIT / 6) - 40)}]`)],
    ['a very long list of words', wrap(`[${'true,'.repeat(Math.floor(LIMIT / 5) - 40)}]`)],
    ['a very long list of short strings', wrap(`[${"'a',".repeat(Math.floor((LIMIT - 200) / 4) - 40)}]`)],
    ['deep nesting', wrap(`${'['.repeat(40)}${']'.repeat(40)}`)],
    ['whitespace', `${SDK}${' \n'.repeat(LIMIT / 2 - 100)}export default definePlugin({ id: 'x' });\n`],
  ])('%s', (_name, text) => {
    expect(text.length).toBeLessThanOrEqual(LIMIT);
    expect(timed(text)).toBeLessThan(10);
  });
});

describe('a manifest of the largest size the FOLDER allows (1 MiB) is refused before it is read', () => {
  test.each([
    ['escapes', wrap(`'${'\\x41'.repeat(Math.floor(FOLDER_LIMIT / 4))}'`)],
    ['a list of numbers', wrap(`[${'12345,'.repeat(Math.floor(FOLDER_LIMIT / 6) - 40)}]`)],
    ['whitespace', `${SDK}${' \n'.repeat(FOLDER_LIMIT / 2 - 100)}export default definePlugin({ id: 'x' });\n`],
  ])('%s', (_name, text) => {
    expect(text.length).toBeGreaterThan(MAX_MANIFEST_CHARS);
    const result = readManifest(text);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain('longer than 64 KiB');
    expect(timed(text)).toBeLessThan(1);
  });
});
