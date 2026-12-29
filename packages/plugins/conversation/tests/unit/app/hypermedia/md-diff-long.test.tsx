/** D — over the characters limit the package is not called and the caller's own view stands; under it the viewer draws. */
import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import MarkdownDiff from '../../../../app/hypermedia/md-diff.tsx';
import { MAX_DIFF_CHARACTERS } from '../../../../app/hypermedia/md-diff-options.ts';

const draw = (oldText: string, newText: string): string =>
  renderToStaticMarkup(
    <MarkdownDiff
      oldText={oldText}
      newText={newText}
      trust="stranger"
      mode="unified"
      fallback={<p data-own-view="">our view</p>}
    />,
  );

describe('the rendered Markdown diff and the length of the text', () => {
  it('draws our own view and says why, for one very long line, without drawing the package view', () => {
    const html = draw('old\n', `${'word '.repeat(MAX_DIFF_CHARACTERS / 5)}\n`);
    expect(html).toContain('data-md-diff-capped');
    expect(html).toContain('more than 300,000 characters');
    expect(html).toContain('data-own-view');
    expect(html).not.toContain('data-md-diff="stranger"');
  });

  it('draws the viewer for a short change', () => {
    const html = draw('# The old beds\n', '# The beds\n');
    expect(html).toContain('data-md-diff="stranger"');
    expect(html).not.toContain('data-md-diff-capped');
  });
});
