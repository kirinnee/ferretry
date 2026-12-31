/** D — what Durian's diff viewer is asked for: nothing about its look, and what keeps a stranger's text safe; every view has its own names. */
import { describe, expect, it } from 'bun:test';
import { diffDocuments } from 'durian-markdown/diff';
import {
  diffOptions,
  MAX_DIFF_CHARACTERS,
  namesOf,
  overCharacters,
  viewOptions,
  withDiagramsDrawn,
} from '../../../../app/hypermedia/md-diff-options.ts';

describe('the options of the rendered diff', () => {
  it('fetches nothing and lets no address through but a link, which is ours', async () => {
    const options = viewOptions({ mode: undefined, theme: 'light' }, 'n');
    expect(options.urlPolicy?.('https://example.com/p.png', 'image')).toBeNull();
    expect(options.urlPolicy?.('javascript:alert(1)', 'link')).toBeNull();
    expect(options.urlPolicy?.('https://example.com/', 'link')).toBe('https://example.com/');
    expect(options.slots?.Link).toBeDefined();
    const answer = await options.loadMedia?.({
      url: 'https://example.com/v.mp4',
      kind: 'video',
      part: 'video',
      maxBytes: 1,
    });
    expect(answer).toHaveProperty('refused');
  });

  it('takes no part, no control and no view of the package away, and runs no author code', () => {
    const asked = Object.keys(viewOptions({ mode: 'unified', theme: 'dark' }, 'n')).sort();
    expect(asked).toEqual(['history', 'idPrefix', 'loadMedia', 'mode', 'slots', 'theme', 'urlPolicy']);
  });

  it('leaves the layout to the package until somebody chose one', () => {
    expect(viewOptions({ mode: undefined, theme: 'light' }, 'n')).not.toHaveProperty('mode');
    expect(viewOptions({ mode: 'unified', theme: 'light' }, 'n').mode).toBe('unified');
  });

  it('compares with the untrusted limits and our door at the parse', () => {
    const options = diffOptions('n');
    expect(options.limits).toBe('untrusted');
    expect(options.parse?.urlPolicy?.('https://example.com/p.png', 'image')).toBeNull();
  });

  it('gives two views on one page no id in common', () => {
    const one = JSON.stringify(diffDocuments('# A\n\ntext\n', '# A\n\ntext two\n', diffOptions(namesOf(':r1:'))).docs);
    const two = JSON.stringify(diffDocuments('# A\n\ntext\n', '# A\n\ntext two\n', diffOptions(namesOf(':r2:'))).docs);
    expect(one).toContain('dh-r1-o-');
    expect(one).not.toContain('dh-r2-');
    expect(two).toContain('dh-r2-n-');
    expect(two).not.toContain('dh-r1-');
  });

  it('makes a useId safe for an id', () => {
    expect(namesOf(':r1a:')).toBe('r1a');
    expect(namesOf('«x»')).toBe('x');
  });
});

describe('a changed mermaid diagram', () => {
  const fence = (word: string, body: string): string => `\`\`\`${word}\n${body}\n\`\`\`\n`;
  const compared = (before: string, after: string) =>
    withDiagramsDrawn(diffDocuments(before, after, diffOptions('n'))).rows.map(row => row.op);

  it('is the old one and the new one, and not a diff of its lines', () => {
    expect(compared(fence('mermaid', 'flowchart LR\n  A --> B'), fence('mermaid', 'flowchart LR\n  A --> C'))).toEqual([
      'stacked',
    ]);
  });

  it('leaves the rows of every other code, and of a diagram that is the same, as they are', () => {
    expect(compared(fence('ts', 'const a = 1;\nconst b = 2;'), fence('ts', 'const a = 1;\nconst b = 3;'))).toEqual([
      'changed',
    ]);
    const same = diffDocuments(fence('mermaid', 'flowchart LR'), fence('mermaid', 'flowchart LR'), diffOptions('n'));
    expect(withDiagramsDrawn(same)).toBe(same);
  });
});

describe('the characters the diff viewer may be handed', () => {
  it('says nothing for two sides together at the limit, and says why one character over', () => {
    expect(overCharacters('a'.repeat(MAX_DIFF_CHARACTERS - 10), 'b'.repeat(10))).toBeUndefined();
    expect(overCharacters('a'.repeat(MAX_DIFF_CHARACTERS - 10), 'b'.repeat(11))).toBe('more than 300,000 characters');
    expect(overCharacters(undefined, undefined)).toBeUndefined();
  });

  it('counts a file of one long line, which the line limits never see', () => {
    expect(overCharacters(`x ${'[a](https://example.com/a) '.repeat(12_000)}`, 'x')).toBeDefined();
  });
});
