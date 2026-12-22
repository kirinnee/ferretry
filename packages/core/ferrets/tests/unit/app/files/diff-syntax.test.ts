import { describe, expect, it } from 'bun:test';
import {
  COLOUR_CHAR_LIMIT,
  COLOUR_ROW_LIMIT,
  highlightDiffRows,
  splitHighlighted,
} from '../../../../app/features/files/diff-syntax.ts';
import { parseUnifiedDiff } from '../../../../app/features/files/files-model.ts';
import { highlightToHtml } from '../../../../app/features/files/seams.tsx';

const rows = (diff: string, lang: string | undefined) => {
  const { lines } = parseUnifiedDiff(diff);
  return { lines, markup: highlightDiffRows(lines, lang, highlightToHtml) };
};

describe('splitHighlighted', () => {
  it('closes every span at the end of its line and reopens it on the next', () => {
    expect(splitHighlighted('a<span class="c">b\nc</span>d')).toEqual([
      'a<span class="c">b</span>',
      '<span class="c">c</span>d',
    ]);
  });
  it('keeps nested spans balanced on every line', () => {
    const [first, second] = splitHighlighted('<span class="x"><span class="y">1\n2</span></span>');
    expect(first).toBe('<span class="x"><span class="y">1</span></span>');
    expect(second).toBe('<span class="x"><span class="y">2</span></span>');
  });
});

describe('highlightDiffRows', () => {
  it('colours a comment that runs across the lines of a hunk on every line of it', () => {
    const { lines, markup } = rows(['@@ -1,3 +1,3 @@', ' /* one', '-two', '+2', ' three */'].join('\n'), 'typescript');
    const at = (kind: string, text: string) =>
      markup[lines.findIndex(line => line.kind === kind && line.text === text)];
    expect(at('ctx', ' /* one'.slice(1))).toContain('hljs-comment');
    expect(at('del', 'two')).toContain('hljs-comment');
    expect(at('add', '2')).toContain('hljs-comment');
    expect(at('ctx', 'three */')).toContain('hljs-comment');
  });

  it('reads a context line from the new side, a removed line from the old side', () => {
    const { lines, markup } = rows(
      ['@@ -1,2 +1,2 @@', '-/* old', '+const a = 1;', ' done();'].join('\n'),
      'typescript',
    );
    // On the old side the comment opened by the removed line runs on into the context line; on the new side it does not.
    expect(markup[lines.findIndex(line => line.kind === 'ctx')]).not.toContain('hljs-comment');
    expect(markup[lines.findIndex(line => line.kind === 'del')]).toContain('hljs-comment');
  });

  it('leaves headers, notices and every row plain without a language', () => {
    const { markup } = rows(['@@ -1 +1 @@', '-a', '+b'].join('\n'), undefined);
    expect(markup.every(entry => entry === null)).toBe(true);
    const typed = rows(['@@ -1 +1 @@', '-const a = 1;', '+const a = 2;'].join('\n'), 'typescript');
    expect(typed.markup[0]).toBeNull();
    expect(typed.markup[1]).not.toBeNull();
  });

  it('leaves a diff of more rows than the limit plain, and colours one at the limit', () => {
    const diff = (rowCount: number) =>
      ['@@ -1 +1 @@', ...Array.from({ length: rowCount - 1 }, (_, at) => `+const a${at} = 1;`)].join('\n');
    expect(rows(diff(COLOUR_ROW_LIMIT), 'typescript').markup.at(-1)).not.toBeNull();
    expect(rows(diff(COLOUR_ROW_LIMIT + 1), 'typescript').markup.every(entry => entry === null)).toBe(true);
  });

  it('leaves a short diff of very long lines (a minified file) plain', () => {
    const diff = (length: number) => ['@@ -1 +1 @@', `+const a = '${'x'.repeat(length)}';`].join('\n');
    expect(rows(diff(100), 'typescript').markup.at(-1)).not.toBeNull();
    expect(rows(diff(COLOUR_CHAR_LIMIT), 'typescript').markup.every(entry => entry === null)).toBe(true);
  });
});
