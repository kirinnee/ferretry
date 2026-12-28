/** D — a changed line of the source that the rendered diff does not show as a change must be SAID (one rule for all: every changed line of the Code diff lies in a row that shows a change). */
import { describe, expect, it } from 'bun:test';
import { diffDocuments } from 'durian-diff/diff';
import { diffOptions } from '../../../../app/hypermedia/md-diff-options.ts';
import { unseenLines, unseenSentence } from '../../../../app/hypermedia/md-diff-unseen.ts';

const unseen = (before: string, after: string) => unseenLines(diffDocuments(before, after, diffOptions()));

describe('unseenLines', () => {
  it('says nothing when words changed and are marked', () => {
    expect(unseen('One two three.\n\nSecond block.\n', 'One two four.\n\nSecond block.\n')).toEqual([]);
  });

  it('says nothing for a block added or removed', () => {
    expect(unseen('One.\n', 'One.\n\nTwo.\n')).toEqual([]);
    expect(unseen('One.\n\nTwo.\n', 'One.\n')).toEqual([]);
  });

  it('names the address changed behind the same words', () => {
    const lines = unseen('[Install](https://a.example)\n', '[Install](https://b.example)\n');
    expect(lines.length).toBeGreaterThan(0);
    expect(unseenSentence(lines)).toContain('Open Code.');
  });

  it('names a changed comment', () => {
    expect(unseen('Text.\n\n<!-- one -->\n', 'Text.\n\n<!-- two -->\n').length).toBeGreaterThan(0);
  });

  it('names a changed link definition at the end', () => {
    expect(
      unseen('See [a][1].\n\n[1]: https://a.example\n', 'See [a][1].\n\n[1]: https://b.example\n').length,
    ).toBeGreaterThan(0);
  });

  it('does not count a blank line', () => {
    expect(unseen('One.\n\nTwo.\n', 'One.\n\n\n\nTwo.\n')).toEqual([]);
  });

  it('says how many are more than the five it names', () => {
    const text = (suffix: string) =>
      Array.from({ length: 8 }, (_, i) => `[a${String(i)}](https://x.example/${suffix}${String(i)})`).join('\n\n');
    const lines = unseen(text('a'), text('b'));
    expect(lines.length).toBe(8);
    expect(unseenSentence(lines)).toContain('and more');
  });
});
