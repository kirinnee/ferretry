/**
 * TWO RULES THAT MADE THE BROWSER ASK EVERY ELEMENT OF THE LONG CHAT A QUESTION IT DID NOT NEED TO ASK (the trace of one scroll of
 * 20,000 rows, 27 Dec): the staged rows were hidden by `> :not(.history):has(~ .marker)` (55 ms of selector time in one scroll), and the
 * table's sticky first column by `tr > :first-child`, whose last step names no tag, so it was tried on every element of the page
 * (153,000 tries, no match). The staged rows now carry `data-staged`; a table's first cell is named by its tag.
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const repoRoot = resolve(import.meta.dir, '../../../../..');
const read = (path: string): string => readFileSync(resolve(repoRoot, path), 'utf8');
const plain = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//gu, '');

describe('the long chat asks no question of every element', () => {
  it('hides the staged rows by an attribute, not by looking ahead for the marker', () => {
    const css = plain(read('packages/plugins/conversation/app/chat/chat.css'));
    expect(css).not.toMatch(/:has\(\s*~\s*\.fy-transcript-staged/u);
    expect(css).toMatch(/\.fy-transcript-content > \[data-staged\]\s*\{\s*display: none;/u);
  });
  it('names the tag of a table cell in every rule of the sticky first column', () => {
    const css = plain(read('packages/app/src/ui/design-system.css'));
    const bare = css.match(/\[data-md-table-view='table'\][^{,]*> :first-child/gu) ?? [];
    expect(bare).toEqual([]);
    expect(css).toMatch(
      /\[data-md-table-view='table'\] tr > th:first-child,\s*\[data-md-table-view='table'\] tr > td:first-child/u,
    );
  });
});
