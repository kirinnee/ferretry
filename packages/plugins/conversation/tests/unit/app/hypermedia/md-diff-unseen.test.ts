/** D — a changed line of the source that the rendered diff does not show as a change must be SAID (one rule for all: every changed line of the Code diff lies in a row that EXPLAINS it; a mark covers only what it explains). */
import { describe, expect, it } from 'bun:test';
import { diffDocuments } from 'durian-diff/diff';
import { diffOptions } from '../../../../app/hypermedia/md-diff-options.ts';
import { hiddenOf, unseenLines, unseenSentence } from '../../../../app/hypermedia/md-diff-unseen.ts';

const unseen = (before: string, after: string) => unseenLines(diffDocuments(before, after, diffOptions('t')));

const table = (rows: readonly string[]): string => ['| Name | Get |', '| --- | --- |', ...rows].join('\n') + '\n';

describe('unseenLines', () => {
  it('says nothing when words changed and are marked', () => {
    expect(unseen('One two three.\n\nSecond block.\n', 'One two four.\n\nSecond block.\n')).toEqual([]);
  });

  it('says nothing for a block added or removed', () => {
    expect(unseen('One.\n', 'One.\n\nTwo.\n')).toEqual([]);
    expect(unseen('One.\n\nTwo.\n', 'One.\n')).toEqual([]);
  });

  it('says nothing for one word changed beside an unchanged link', () => {
    expect(
      unseen(
        'Get [the installer](https://good.example/i) version 1.2\n',
        'Get [the installer](https://good.example/i) version 1.3\n',
      ),
    ).toEqual([]);
  });

  it('names the address changed behind the same words', () => {
    const lines = unseen('[Install](https://a.example)\n', '[Install](https://b.example)\n');
    expect(lines.length).toBeGreaterThan(0);
    expect(unseenSentence(lines)).toContain('Open Code.');
  });

  it('names an address changed beside a mark in the SAME paragraph', () => {
    const lines = unseen(
      'Get [the installer](https://good.example/i) version 1.2\n',
      'Get [the installer](https://bad.example/i) version 1.3\n',
    );
    expect(lines.length).toBeGreaterThan(0);
  });

  it('names a picture address, a link title and a comment changed beside a mark', () => {
    expect(
      unseen('Text one ![a](https://a.example/p.png)\n', 'Text two ![a](https://b.example/p.png)\n').length,
    ).toBeGreaterThan(0);
    expect(
      unseen('Text one [x](https://a.example "old")\n', 'Text two [x](https://a.example "new")\n').length,
    ).toBeGreaterThan(0);
    expect(unseen('Text one <!-- a -->\n', 'Text two <!-- b -->\n').length).toBeGreaterThan(0);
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
    // Each of the eight paragraphs changed one line: a line out, a line in.
    expect(lines.length).toBe(16);
    expect(unseenSentence(lines)).toContain('and more');
  });

  it('names a reference link whose definition is another, beside a marked word', () => {
    const definitions = '\n[good]: https://good.example/i\n[bad]: https://bad.example/i\n';
    expect(
      unseen(`Get [the installer][good] 1.2\n${definitions}`, `Get [the installer][bad] 1.3\n${definitions}`).length,
    ).toBeGreaterThan(0);
  });

  it('names an address with a bracket in it, beside a marked word', () => {
    expect(
      unseen('Get [it](https://x.example/a_(b)/good) 1.2\n', 'Get [it](https://x.example/a_(b)/bad) 1.3\n').length,
    ).toBeGreaterThan(0);
    expect(
      unseen('Get [it](https://x.example/a\\)good) 1.2\n', 'Get [it](https://x.example/a\\)bad) 1.3\n').length,
    ).toBeGreaterThan(0);
    expect(
      unseen('Get [it](<https://x.example/good>) 1.2\n', 'Get [it](<https://x.example/bad>) 1.3\n').length,
    ).toBeGreaterThan(0);
  });

  describe('a table, row by row', () => {
    const rows = (nine: string, two: string) => [
      `| one | [Download](https://x.example/1) |`,
      `| two | [Download](${two}) |`,
      ...['three', 'four', 'five', 'six', 'seven', 'eight'].map(
        name => `| ${name} | [Download](https://x.example/${name}) |`,
      ),
      `| ${nine} | [Download](https://x.example/9) |`,
    ];

    it('says nothing for a row whose word changed', () => {
      expect(
        unseen(table(rows('nine', 'https://x.example/2')), table(rows('nine more', 'https://x.example/2'))),
      ).toEqual([]);
    });

    it('names the row whose address changed although another row is marked', () => {
      const lines = unseen(
        table(rows('nine', 'https://x.example/2')),
        table(rows('nine more', 'https://bad.example/2')),
      );
      expect(lines.length).toBeGreaterThan(0);
      // The row of "two" is the second body row, the fourth line of the table: it is the one named, not the row of "nine more".
      expect(lines.some(line => line.line === 4)).toBe(true);
      expect(lines.some(line => line.line === 11)).toBe(false);
    });
  });
});

describe('hiddenOf', () => {
  it('holds the addresses, titles, definitions and comments, not the words', () => {
    expect(hiddenOf('[a](https://x.example "t") and <!-- c -->')).toBe(
      hiddenOf('[b](https://x.example "t") and <!-- c -->'),
    );
    expect(hiddenOf('[a](https://x.example)')).not.toBe(hiddenOf('[a](https://y.example)'));
  });

  it('compares a block over the limit by its whole source', () => {
    const big = `${'x '.repeat(60_000)}[a](https://x.example)`;
    expect(hiddenOf(big)).toBe(big);
  });

  it('does not scan a million unclosed comments by a pattern that never ends', () => {
    const hostile = '<!--'.repeat(20_000);
    const started = performance.now();
    hiddenOf(hostile);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
