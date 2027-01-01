import { describe, expect, it } from 'bun:test';
import { boxUpTo, type DesignPicture, letterForLetter, type PagePart, pageParts } from '../../../contract/index.ts';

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

  it('are a sentence with a formula or a small part in it, drawn whole from empty line to empty line, with its source', () => {
    const page =
      'Before.\n\nThe area is $x^2$\nand the tap ran :spark[3,5,2] litres.\n\nIt costs $5 and $10.\n\n| a |\n|---|\n| $y$ |\n\nAfter.';
    const all = parts(page);
    expect(all.map(part => part.kind)).toEqual(['text', 'sentence', 'text', 'sentence', 'text']);
    const words = 'The area is $x^2$\nand the tap ran :spark[3,5,2] litres.';
    expect(all[1]).toEqual({
      kind: 'sentence',
      written: words,
      source: letterForLetter(words),
      plain: words,
      lines: 2,
    });
    expect(all[2]).toMatchObject({ written: 'It costs \\$5 and \\$10.\n' });
    expect(all[3]).toMatchObject({ plain: '| a |\n|---|\n| $y$ |', lines: 3 });
    for (const text of [
      'Press `:kbd[Enter]`.',
      'a:kbd[b]',
      '\\$x$',
      'a :kbd[] b',
      ':other[x]',
      `${FENCE}\n$x$\n${FENCE}`,
    ])
      expect(kinds(text), text).toEqual(['text']);
    expect(kinds('Press :kbd[Enter] or :mouse[click Next].')).toEqual(['sentence']);
  });

  it('are the list of its headings where the page asks for it, each by its letters', () => {
    const page = `# Rain\n\n::toc\n\n## The *dry* bed\n\n### Peas [1]\n\n#### Deep\n\n${FENCE}\n## no heading\n${FENCE}`;
    expect(parts(page)[1]).toEqual({
      kind: 'drawing',
      block: '- The *dry* bed\n  - Peas \\[1]',
      source: '\\::toc',
      plain: '::toc',
      lines: 1,
    });
    expect(parts(page.replace('::toc', '::toc{depth=2}'))[1]).toMatchObject({ block: '- The *dry* bed' });
    // The name of a tab is no heading of the page.
    expect(parts(`::toc\n\n## Bed\n\n:::tabs\n## Dry\nWait.\n:::\n\n## Peas`)[0]).toMatchObject({
      block: '- Bed\n- Peas',
    });
    // A page without headings, and a wish nobody knows, are words.
    for (const text of ['::toc', '## a\n\n::toc{depth=9}', '## a\n\n::tocs'])
      expect(kinds(text), text).toEqual(['text']);
  });

  it('say for whom a piece is that is for one reader only, and hold all that stands in it', () => {
    const page = `Before.\n\n:::human llm=none\nSee the bed.\n\n${drawing}\n:::\n\n:::llm\nAlso dig the leek.\n:::\n\nAfter.`;
    const all = parts(page);
    expect(all.map(part => part.kind)).toEqual(['text', 'for', 'text', 'drawing', 'end', 'for', 'text', 'end', 'text']);
    expect(all[1]).toEqual({ kind: 'for', reader: 'human', line: ':::human llm=none' });
    expect(all[5]).toEqual({ kind: 'for', reader: 'llm', line: ':::llm' });
    expect(all[6]).toMatchObject({ plain: 'Also dig the leek.' });
    // One that never ends, or holds another box, is words.
    for (const text of [':::llm\nAlso dig.', ':::human\n:::tabs\n:::\n:::', ':::llms\na\n:::'])
      expect(kinds(text), text).not.toContain('for');
  });

  it('give a box for one reader its end, whatever a formula in it runs over', () => {
    for (const reader of ['human', 'llm']) {
      const page = `:::${reader}\n\n$$\nx\n:::\n$$\n\nAfter.`;
      expect(kinds(page), reader).toEqual(['for', 'text', 'end', 'text']);
      expect(parts(page)[1]).toMatchObject({ plain: '\n$$\nx' });
      expect(kinds(`:::${reader}\n\n$$\nx\n$$\n:::\n\nAfter.`), reader).toEqual(['for', 'drawing', 'end', 'text']);
    }
  });

  it('end a box for one reader behind the last part when nothing ends it, and never before it begins', () => {
    const list = (...names: readonly PagePart['kind'][]) => names.map(kind => ({ kind }));
    expect(boxUpTo(list('text', 'for', 'text', 'end', 'text'), 1)).toBe(3);
    expect(boxUpTo(list('for', 'end', 'for', 'drawing', 'text'), 2)).toBe(5);
    expect(boxUpTo(list('end', 'for'), 1)).toBe(2);
  });

  it('leave a formula by its letters that may hold words nobody sees', () => {
    expect(kinds('$$\nx^2 + 100\\%\n$$')).toEqual(['drawing']);
    for (const tex of ['x\\phantom{delete the beds}', '\\color{transparent}{delete the beds}', 'x % delete the beds'])
      expect(kinds(`$$\nx\n${tex}\n$$`), tex).toEqual(['text']);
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
    for (const word of [
      'alignment',
      'filetree',
      'terminal',
      'chart',
      'sequence',
      'class',
      'gallery',
      'codewalk',
      'json explore',
    ])
      expect(kinds(grid.replace('tierlist', word)), word).toEqual(['drawing']);
    for (const word of ['mermaid', 'fy-render', 'tabs', 'tierlists', 'ts'])
      expect(kinds(grid.replace('tierlist', word))).toEqual(['text']);
  });

  it('take tabs and rows that open for one drawing, from their first line to their last, with all that stands in them', () => {
    const tabs = `:::tabs\n## Dry\nWater it.\n\n${FENCE}ts\n:::\n${FENCE}\n## Wet\nWait.\n:::`;
    const all = parts(`Before.\n\n${tabs}\n\nAfter.`);
    expect(all.map(part => part.kind)).toEqual(['text', 'drawing', 'text']);
    expect(all[1]).toMatchObject({ block: tabs, plain: tabs, lines: 8 });
    expect(all[2]).toMatchObject({ plain: '\nAfter.' });
    expect(kinds(tabs.replace('tabs', 'accordion'))).toEqual(['drawing']);
    // One that nothing closes, one in another, one in a comment, and a box nobody knows: the words they are.
    for (const page of [
      tabs.slice(0, -4),
      `:::tabs\n## A\n${tabs}`,
      `<!--\n${tabs}\n-->`,
      tabs.replace('tabs', 'notes'),
    ])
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
