import { describe, expect, it } from 'bun:test';
import { type DesignPicture, letterForLetter, type PagePart, pageParts } from '../../../contract/index.ts';

const BED: DesignPicture = { path: 'pictures/bed.png', sha: 'a'.repeat(64), bytes: 10, type: 'png' };
const parts = (text: string): readonly PagePart[] => pageParts(text, {}, [BED]);
const kinds = (text: string): readonly string[] => parts(text).map(part => part.kind);
const FENCE = '```';
const drawing = `${FENCE}state\ndry -> wet\nwet -> dry\n${FENCE}`;

describe('the parts of a page of a design', () => {
  it('are its text, its drawings and its pictures, in their order', () => {
    const page = `# Rain\n\nBefore.\n\n${drawing}\n\n![A dry bed](pictures/bed.png)\n\nAfter.`;
    const all = parts(page);
    expect(all.map(part => part.kind)).toEqual(['text', 'drawing', 'picture', 'text']);
    expect(all[1]).toEqual({
      kind: 'drawing',
      block: drawing,
      plain: drawing,
      lines: 2,
      // What the page shows of it as text, its word included.
      source: letterForLetter(drawing),
    });
    expect(all[2]).toEqual({ kind: 'picture', words: 'A dry bed', picture: BED, line: 10 });
    expect(all[0]).toMatchObject({ plain: '# Rain\n\nBefore.\n' });
    expect(all[3]).toMatchObject({ plain: '\nAfter.' });
  });

  it('hold a page with neither whole in one part, as it always went to the page', () => {
    const page = '# Rain\n\n1. one\n2. two\n\n| a | b |\n| - | - |\n| c | d |\n\n~~~ts\ncode\n~~~';
    expect(parts(page)).toEqual([{ kind: 'text', written: letterForLetter(page), plain: page }]);
    expect(parts('')).toEqual([]);
  });

  it('lose no line: what is not drawn is in the text beside it', () => {
    const page = `one\n${drawing}\ntwo\n${FENCE}filetree\nshed/\n  hose.txt\n${FENCE}\nthree`;
    const all = parts(page);
    expect(all.map(part => part.kind)).toEqual(['text', 'drawing', 'text', 'drawing', 'text']);
    expect(
      all.map(part => (part.kind === 'text' ? part.written : part.kind === 'drawing' ? part.source : '')).join('\n'),
    ).toBe(letterForLetter(page));
  });

  it('are a formula between two lines of dollar signs too, with its source, and no other dollar sign', () => {
    const formula = '$$\n\\frac{1}{3}\n$$';
    expect(parts(`Before.\n\n${formula}\n\nAfter.`)).toMatchObject([
      { kind: 'text' },
      { kind: 'drawing', block: formula, plain: formula, lines: 1, source: letterForLetter(formula) },
      { kind: 'text' },
    ]);
    for (const text of [
      'It is $a + b$ here.',
      `words\n${formula}`,
      '$$\n\n$$',
      '$$\na\n\nb\n$$',
      '$$\n$$',
      '$$\na',
      `<!--\n\n${formula}\n\n-->`,
      `${FENCE}\n\n${formula}\n\n${FENCE}`,
    ])
      expect(kinds(text), text).toEqual(['text']);
  });

  it('of a text with no pictures of its own are its ferret’s files too: a line of its own with such an address, and no other', () => {
    const own = (text: string): readonly PagePart[] => pageParts(text, {}, undefined);
    const page = 'Before.\n\n![A dry bed](media:bed.png)\n\nAfter.\n\n![](@shots/wet.png)';
    expect(own(page)).toMatchObject([
      { kind: 'text', plain: 'Before.\n' },
      { kind: 'file', words: 'A dry bed', address: 'media:bed.png', block: '![A dry bed](media:bed.png)' },
      { kind: 'text', plain: '\nAfter.\n' },
      { kind: 'file', words: '', address: '@shots/wet.png', block: '![](@shots/wet.png)' },
    ]);
    for (const line of [
      '![a](https://garden.example/i.png)',
      '![a](pictures/bed.png)',
      '![a](media:)',
      'See ![a](media:bed.png)',
      '![a](media:bed.png "more")',
      'words\n![a](media:bed.png)',
      '<!--\n\n![a](media:bed.png)\n\n-->',
      `${FENCE}\n\n![a](media:bed.png)\n\n${FENCE}`,
    ])
      expect(own(line), line).toEqual([{ kind: 'text', written: letterForLetter(line), plain: line }]);
    // A sign nobody sees stands by its number, in the line that is drawn too.
    expect(own('![a\u200bb](media:bed.png)')[0]).toMatchObject({ kind: 'file', block: '![a<U+200B>b](media:bed.png)' });
    // A page of a design has pictures of its version, and only those.
    expect(kinds('![a](media:bed.png)')).toEqual(['text']);
  });

  it('take every part of Durian Markdown for a drawing, with its title too, and no other word', () => {
    const grid = `${FENCE}tierlist title="What to sow first"\nS: Beans\n${FENCE}`;
    expect(parts(grid)).toMatchObject([{ kind: 'drawing', block: grid, plain: grid, lines: 1 }]);
    for (const word of ['alignment', 'filetree', 'terminal', 'chart', 'sequence', 'class', 'gallery', 'json explore'])
      expect(kinds(grid.replace('tierlist', word)), word).toEqual(['drawing']);
    for (const word of ['mermaid', 'fy-render', 'tabs', 'tierlists', 'codewalk', 'ts'])
      expect(kinds(grid.replace('tierlist', word))).toEqual(['text']);
  });

  it('take tabs and rows that open for one drawing, from their first line to their last, with all that stands in them', () => {
    const tabs = `:::tabs\n## Dry\nWater it.\n\n${FENCE}ts\n:::\n${FENCE}\n## Wet\nWait.\n:::`;
    const all = parts(`Before.\n\n${tabs}\n\nAfter.`);
    expect(all.map(part => part.kind)).toEqual(['text', 'drawing', 'text']);
    expect(all[1]).toMatchObject({ block: tabs, plain: tabs, lines: 8 });
    expect(all[2]).toMatchObject({ plain: '\nAfter.' });
    expect(kinds(tabs.replace('tabs', 'accordion'))).toEqual(['drawing']);
    // One that nothing closes, one in another, one in a comment, and a box that is not drawn: the words they are.
    for (const page of [tabs.slice(0, -4), `:::tabs\n## A\n${tabs}`, `<!--\n${tabs}\n-->`, tabs.replace('tabs', 'llm')])
      expect(kinds(page)[0], page).toBe('text');
  });

  it('show a sign nobody sees by its number in a drawing too', () => {
    const page = `${FENCE}tierlist\nS: Be\u200bans\n${FENCE}`;
    expect(parts(page)).toMatchObject([{ kind: 'drawing', block: page.replace('\u200b', '<U+200B>'), plain: page }]);
  });

  it('close a drawing for its reader where the page closes it, however far in the mark stands', () => {
    for (const end of [`    ${FENCE}`, `\t${FENCE}`, `${FENCE}\``]) {
      const page = `${FENCE}state\ndry -> wet\n${end}\n\nAfter.`;
      expect(parts(page)).toMatchObject([
        { kind: 'drawing', block: `${FENCE}state\ndry -> wet\n${FENCE}`, plain: page.slice(0, -8), lines: 1 },
        { kind: 'text', plain: '\nAfter.' },
      ]);
    }
  });

  it('give each part its own lines where code set in by four ends at a drawing', () => {
    const page = `words\n\n    code\n${drawing}\nafter`;
    expect(parts(page).map(part => (part.kind === 'text' || part.kind === 'drawing' ? part.plain : ''))).toEqual([
      'words\n\n    code',
      drawing,
      'after',
    ]);
  });

  it('draw no block that another one quotes, that never ends, or that stands in a comment', () => {
    const four = `${FENCE}\``;
    for (const page of [
      `${four}\n${drawing}\n${four}`,
      `~~~\n${drawing}\n~~~`,
      `${FENCE}state\ndry -> wet`,
      `<!--\n\n${drawing}\n\n-->`,
      `words <!-- one --> <!-- two\n${drawing}`,
      `- item\n\n  ${drawing.replaceAll('\n', '\n  ')}`,
      `> ${drawing.replaceAll('\n', '\n> ')}`,
      `${FENCE}ts title\na\n${FENCE}`,
      `${FENCE}State\na\n${FENCE}`,
      drawing.replaceAll('state', 'html'),
    ])
      expect(kinds(page), page).toEqual(['text']);
    expect(kinds(`<!-- done -->\n${drawing}`)).toEqual(['text', 'drawing']);
  });

  it('show no picture that is not surely one of this version on a line of its own', () => {
    for (const page of [
      'words ![A](pictures/bed.png)',
      'words\n![A](pictures/bed.png)',
      '![A](pictures/bed.png)\nwords',
      '- ![A](pictures/bed.png)',
      '![A](pictures/bed.png "a title")',
      '![A](pictures/other.png)',
      '![A](https://example.test/pictures/bed.png)',
      `${FENCE}\n\n![A](pictures/bed.png)\n\n${FENCE}`,
      '<!--\n\n![A](pictures/bed.png)\n\n-->',
      '    ![A](pictures/bed.png)',
    ])
      expect(kinds(page), page).toEqual(['text']);
    expect(kinds('![A](pictures/bed.png)\n\n![](./pictures/bed.png)')).toEqual(['picture', 'picture']);
  });
});
