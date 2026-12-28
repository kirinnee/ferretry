import { describe, expect, it } from 'bun:test';
import { filePart, fileParts, PART_CHARS } from '../../../app/features/diff/file-parts.ts';

/** The file's own characters of each part, read off where it begins and ends. */
const own = (file: string, limit: number): string[] => {
  const parts = fileParts(file, Number.POSITIVE_INFINITY, limit);
  return parts.map((part, index) => file.slice(parts[index - 1]?.end ?? 0, part.end));
};

describe('a long file, part by part', () => {
  it('is one part when it is short, and then exactly the file', () => {
    expect(fileParts('one\n\ntwo', 5)).toEqual([{ text: 'one\n\ntwo', end: 8 }]);
    expect(fileParts('', 5)).toEqual([{ text: '', end: 0 }]);
    expect(PART_CHARS).toBeLessThan(70_000); // the small reader takes no more of a comment
  });

  it('ends at an empty line that stands in no code, so no paragraph and no code is cut', () => {
    const file = 'one\ntwo\n\n```js\na\n\nb\n```\n\nthree four five\n';
    expect(fileParts(file, 9, 22).map(part => part.text)).toEqual([
      'one\ntwo\n\n',
      '```js\na\n\nb\n```\n\n',
      'three four five\n',
    ]);
    expect(fileParts(file, 1, 22)).toHaveLength(1);
  });

  it('closes code that is longer than a part and opens it again, whatever its fence', () => {
    const [first, second] = fileParts('~~~~ts\nline 1\nline 2\nline 3\n~~~~\nend', 2, 22);
    expect(first).toEqual({ text: '~~~~ts\nline 1\nline 2\n~~~~', end: 21, fence: '~~~~ts' });
    expect(second?.text).toBe('~~~~ts\nline 3\n~~~~\nend');
    // A shorter mark, or one with words behind it, closes nothing.
    expect(filePart('````\n```\n```` x\n\na\n\nb', 0, undefined, 18).fence).toBe('````');
  });

  /** The first part of `head` and enough lines behind it that one is needed. */
  const first = (head: string): string =>
    filePart(`${head}\n\n${'word\n\n'.repeat(20)}`, 0, undefined, head.length + 20).text;

  it('is not misled by what only looks like code: four spaces, or a mark with another one in its line', () => {
    for (const head of ['Text\n\n    ```\n    shown as it is', '```one``` in a line', 'a\n\n> ```\n> quoted\n> ```']) {
      const text = first(head);
      expect({ head, text }).toEqual({ head, text: expect.stringMatching(/word\n\n$/u) });
    }
  });

  it('knows code that begins right behind the mark of a list, and that it ends with the list', () => {
    for (const head of ['- ```js\n  a\n  ```', '1.  ~~~\n    a\n    ~~~', '- ```\n  a\n\nnot in the list'])
      expect({ head, text: first(head) }).toEqual({ head, text: expect.stringMatching(/word\n\n$/u) });
    // Longer than a part: closed and opened again inside the list.
    const [one, two] = fileParts(`- ~~~\n${'  line\n'.repeat(6)}  ~~~\nend`, 2, 24);
    expect(one?.text).toBe('- ~~~\n  line\n  line\n  ~~~');
    expect(two?.text.startsWith('- ~~~\n  line\n')).toBe(true);
  });

  it('never begins with an indented line while there is another place: it would be drawn as code', () => {
    const file = `Before.\n\n1. One\n\n   more of one\n\n    ${'x'.repeat(20)}\n\nAfter.\n`;
    expect(fileParts(file, 2, 40).map(part => part.text)[1]).toMatch(/^1\. One\n\n {3}more/u);
    // A long list with no empty line goes on with its next point, not in the middle of one.
    const list = '- one\n    more of it\n'.repeat(4);
    expect(fileParts(list, 9, 50).map(part => part.text)).toEqual([
      '- one\n    more of it\n'.repeat(2),
      '- one\n    more of it\n'.repeat(2),
    ]);
    // Nothing but indented lines: it ends at one of them.
    expect(filePart('  a\n'.repeat(9), 0, undefined, 10).text).toBe('  a\n  a');
  });

  it('holds every character in exactly one part, a line without an end and a pair of halves too', () => {
    const files = [
      'x'.repeat(100),
      `a${'\u{1F33B}'.repeat(40)}`,
      Array.from({ length: 30 }, (_, index) => `row ${String(index)}`).join('\n'),
      `\`\`\`\n${'y'.repeat(50)}\n${'z\n\n'.repeat(20)}\`\`\`\n\nend`,
      '\n\n\n\n\n\n\n\n\n\n\n\n',
      'a\r\n\r\nb\r\n\r\nc\r\n\r\nd',
    ];
    for (const file of files)
      for (const limit of [2, 7, 13]) {
        const parts = own(file, limit);
        expect(parts.join('')).toBe(file);
        for (const part of parts) {
          expect(part.length).toBeGreaterThan(0);
          expect(part.length).toBeLessThanOrEqual(limit);
          expect(part.isWellFormed()).toBe(true);
        }
      }
  });
});
