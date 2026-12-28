import { describe, expect, it } from 'bun:test';
import { colourOf, highlightBlock, hunkColour, splitHighlighted } from '../../../src/diff/block-colour.ts';
import { parsePatch } from '../../../src/diff/diff-hunks.ts';
import { DiffLines } from '../../../src/diff/diff-lines.tsx';
import { SplitHunk, UnifiedHunk } from '../../../src/diff/diff-rows.tsx';
import { highlightToHtml } from '../../../src/prose/highlight.ts';
import { interact, mount, must, settleUntil } from '../../../src/testing/index.ts';

const PATCH = [
  '@@ -1,4 +1,5 @@',
  ' const a = 1;',
  '-/* the old',
  '-   note */',
  '+/* the new',
  '+   longer',
  '+   note */',
  ' const b = 2;',
].join('\n');

describe('splitHighlighted', () => {
  it('closes a span that runs over a line break and opens it again on the next line', () => {
    expect(splitHighlighted('<span class="c">one\ntwo\nthree</span> after')).toEqual([
      '<span class="c">one</span>',
      '<span class="c">two</span>',
      '<span class="c">three</span> after',
    ]);
  });

  it('keeps nested spans in order and leaves plain text, entities and blank lines alone', () => {
    expect(splitHighlighted('a &lt; b\n\n<span class="x"><span class="y">p\nq</span></span>')).toEqual([
      'a &lt; b',
      '',
      '<span class="x"><span class="y">p</span></span>',
      '<span class="x"><span class="y">q</span></span>',
    ]);
  });
});

describe('a multi-line comment is coloured on every line it covers', () => {
  it('highlights the lines together, so the middle and last line of a comment are comment-coloured', () => {
    const lines = highlightBlock(['/* a', '   b', '   c */', 'const x = 1;'], 'typescript', highlightToHtml);
    expect(lines).toHaveLength(4);
    for (const index of [0, 1, 2]) expect(lines?.[index]).toContain('hljs-comment');
    expect(lines?.[3]).not.toContain('hljs-comment');
    expect(lines?.[3]).toContain('hljs-keyword');
    // One line at a time (what drew a diff before) loses the comment on the middle line.
    expect(highlightBlock(['   b'], 'typescript', highlightToHtml)?.[0]).not.toContain('hljs-comment');
  });

  it('is plain text, never a guess, for a language it does not know', () => {
    expect(highlightBlock(['/* a', 'b */'], undefined, highlightToHtml)).toBeUndefined();
    expect(highlightBlock([], 'typescript', highlightToHtml)).toBeUndefined();
  });

  it('colours each side of a hunk by itself: the old comment on the old side, the new on the new, context on both', () => {
    const hunk = parsePatch(PATCH).hunks[0];
    if (hunk === undefined) throw new Error('no hunk');
    const colour = hunkColour(hunk, 'typescript', highlightToHtml);
    const [context, oldOne, oldTwo, newOne, newTwo, newThree, last] = hunk.lines;
    if (!context || !oldOne || !oldTwo || !newOne || !newTwo || !newThree || !last) throw new Error('lines');
    expect(colourOf(colour, oldTwo, 'left')).toContain('hljs-comment');
    expect(colourOf(colour, newTwo, 'right')).toContain('hljs-comment');
    expect(colourOf(colour, newThree, 'right')).toContain('hljs-comment');
    // A line after the comment ended is code again, on both sides.
    expect(colourOf(colour, last, 'left')).not.toContain('hljs-comment');
    expect(colourOf(colour, last, 'right')).not.toContain('hljs-comment');
    // A removed line is only on the old side, an added one only on the new.
    expect(colourOf(colour, oldOne, 'right')).toBeUndefined();
    expect(colourOf(colour, newOne, 'left')).toBeUndefined();
    expect(colourOf(colour, newTwo, 'unified')).toContain('hljs-comment');
    expect(colourOf(colour, oldTwo, 'unified')).toContain('hljs-comment');
  });
});

describe('the drawn rows', () => {
  const hunk = parsePatch(PATCH).hunks[0];
  const rows = (container: HTMLElement) => [...container.querySelectorAll('[data-diff-line]')];

  it('unified: the second and third line of a comment are drawn as comment', async () => {
    if (hunk === undefined) throw new Error('no hunk');
    const mounted = await mount(<UnifiedHunk hunk={hunk} lang="typescript" path="src/a.ts" />);
    const drawn = rows(mounted.container);
    expect(drawn).toHaveLength(7);
    // "   note */" (old, removed) and "   longer" / "   note */" (new, added).
    for (const index of [2, 4, 5]) expect(drawn[index]?.innerHTML).toContain('hljs-comment');
    expect(drawn[6]?.innerHTML).not.toContain('hljs-comment');
    await mounted.unmount();
  });

  it('split: the old side and the new side each carry their own comment', async () => {
    if (hunk === undefined) throw new Error('no hunk');
    const mounted = await mount(<SplitHunk hunk={hunk} lang="typescript" path="src/a.ts" />);
    const comment = rows(mounted.container).filter(row => row.innerHTML.includes('hljs-comment'));
    // old: two lines; new: three lines.
    expect(comment.filter(row => row.getAttribute('data-diff-side') === 'left')).toHaveLength(2);
    expect(comment.filter(row => row.getAttribute('data-diff-side') === 'right')).toHaveLength(3);
    await mounted.unmount();
  });

  it('a line that holds a hidden control character is still drawn with a visible chip', async () => {
    const tricky = parsePatch(['@@ -1,2 +1,2 @@', ' /* a', '+x‮ y */'].join('\n')).hunks[0];
    if (tricky === undefined) throw new Error('no hunk');
    const mounted = await mount(<UnifiedHunk hunk={tricky} lang="typescript" path="src/a.ts" />);
    expect(mounted.container.querySelector('[data-diff-control="U+202E"]')).not.toBeNull();
    expect(mounted.container.innerHTML).not.toContain('‮');
    await mounted.unmount();
  });
});

describe('"Show more" keeps what is already coloured', () => {
  /** One added hunk: a comment of `count` lines, `width` characters each, then code. */
  const longComment = (count: number, width: number): { readonly path: string; readonly patch: string } => {
    const body = Array.from({ length: count }, (_, index) => `+ line ${String(index)} ${'x'.repeat(width)}`);
    const patch = [`@@ -0,0 +1,${String(count + 2)} @@`, '+/*', ...body, '+*/'].join('\n');
    return { path: 'src/a.ts', patch };
  };
  const drawn = async ({ path, patch }: { readonly path: string; readonly patch: string }) => {
    const lang = path.endsWith('.kt') ? 'kotlin' : 'typescript';
    const { hunks } = parsePatch(patch);
    const mounted = await mount(<DiffLines hunks={hunks} lang={lang} path={path} split={false} wrap />);
    const second = () => mounted.container.querySelectorAll('[data-diff-line]')[2]?.innerHTML ?? '';
    return { mounted, second };
  };
  const more = async (mounted: { container: HTMLElement }) => {
    const button = must(
      [...mounted.container.querySelectorAll('button')].find(b => b.textContent === 'Show more'),
      'Show more',
    );
    await interact(() => button.click());
  };

  it('a file whose language comes late (Kotlin) takes its colours when they are here', async () => {
    const { mounted, second } = await drawn({ ...longComment(3, 4), path: 'src/A.kt' });
    expect(second()).toContain('line 1');
    await settleUntil(() => second().includes('hljs-comment'), 'the colours of the file', interact);
    await mounted.unmount();
  });

  it('a comment that fits is coloured on the same lines before and after', async () => {
    const { mounted, second } = await drawn(longComment(300, 40));
    const before = second();
    expect(before).toContain('hljs-comment');
    await more(mounted);
    expect(mounted.container.querySelectorAll('[data-diff-line]').length).toBeGreaterThan(200);
    expect(second()).toBe(before);
    await mounted.unmount();
  });

  it('a comment too long for the highlighter to take whole looks the same before and after, not coloured then bare', async () => {
    const { mounted, second } = await drawn(longComment(302, 240));
    const before = second();
    await more(mounted);
    expect(second()).toBe(before);
    await mounted.unmount();
  });
});
