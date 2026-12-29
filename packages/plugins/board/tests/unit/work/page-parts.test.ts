import { describe, expect, it } from 'bun:test';
import { type DesignPicture, letterForLetter, type PagePart, pageParts } from '../../../contract/index.ts';

const BED: DesignPicture = { path: 'pictures/bed.png', sha: 'a'.repeat(64), bytes: 10, type: 'png' };
const parts = (text: string): readonly PagePart[] => pageParts(text, {}, [BED]);
const kinds = (text: string): readonly string[] => parts(text).map(part => part.kind);
const FENCE = '```';
const drawing = `${FENCE}mermaid\nflowchart TD\n  a --> b\n${FENCE}`;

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
    const page = `one\n${drawing}\ntwo\n${FENCE}fy-render\ntype: svg\n---\n<svg/>\n${FENCE}\nthree`;
    const all = parts(page);
    expect(all.map(part => part.kind)).toEqual(['text', 'drawing', 'text', 'drawing', 'text']);
    expect(
      all.map(part => (part.kind === 'picture' ? '' : part.kind === 'text' ? part.written : part.source)).join('\n'),
    ).toBe(letterForLetter(page));
  });

  it('take a grid of words with its title for a drawing, and nothing else that has words behind its name', () => {
    const grid = `${FENCE}tierlist title="What to sow first"\nS: Beans\n${FENCE}`;
    expect(parts(grid)).toMatchObject([{ kind: 'drawing', block: grid, plain: grid, lines: 1 }]);
    expect(kinds(grid.replace('tierlist', 'alignment'))).toEqual(['drawing']);
    for (const word of ['mermaid', 'fy-render', 'tabs', 'tierlists', 'terminal'])
      expect(kinds(grid.replace('tierlist', word))).toEqual(['text']);
  });

  it('close a drawing for its reader where the page closes it, however far in the mark stands', () => {
    for (const end of [`    ${FENCE}`, `\t${FENCE}`, `${FENCE}\``]) {
      const page = `${FENCE}mermaid\nflowchart TD\n${end}\n\nAfter.`;
      expect(parts(page)).toMatchObject([
        { kind: 'drawing', block: `${FENCE}mermaid\nflowchart TD\n${FENCE}`, plain: page.slice(0, -8), lines: 1 },
        { kind: 'text', plain: '\nAfter.' },
      ]);
    }
  });

  it('give each part its own lines where code set in by four ends at a drawing', () => {
    const page = `words\n\n    code\n${drawing}\nafter`;
    expect(parts(page).map(part => (part.kind === 'picture' ? '' : part.plain))).toEqual([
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
      `${FENCE}mermaid\nflowchart TD`,
      `<!--\n\n${drawing}\n\n-->`,
      `words <!-- one --> <!-- two\n${drawing}`,
      `- item\n\n  ${drawing.replaceAll('\n', '\n  ')}`,
      `> ${drawing.replaceAll('\n', '\n> ')}`,
      `${FENCE}mermaid title\na\n${FENCE}`,
      `${FENCE}Mermaid\na\n${FENCE}`,
      drawing.replaceAll('mermaid', 'html'),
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
