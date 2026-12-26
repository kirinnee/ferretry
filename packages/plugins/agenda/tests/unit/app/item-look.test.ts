/**
 * THE LOOK THE OWNER ASKED FOR (2026-12-25: "it got too tall, either vertically center it, or reduce the height", "make the agenda full
 * width"), held in the stylesheets: no unit row lays a page out, and the browser rows have no room for one more file.
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';

const read = (path: string): string => `\n${readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')}`;
/** The declarations of the FIRST rule with exactly this selector. */
const rule = (css: string, selector: string): string => {
  const at = css.indexOf(`\n${selector} {`);
  if (at < 0) throw new Error(`no rule for ${selector}`);
  return css.slice(at, css.indexOf('\n}', at));
};
const page = read('app/features/agenda/ask-page.css');
const list = read('app/features/agenda/ask-list.css');
const item = read('app/features/agenda/item/item-parts.css');
const overlay = read('../../app/src/styles/overlay-screen.css');

describe('an answer button', () => {
  it('is as tall as every other button, with its words in the middle', () => {
    const answer = rule(page, '.kt-btn.fy-ask-choice');
    expect(answer).toContain('min-height: var(--control-h);');
    expect(answer).not.toContain('align-items: flex-start');
    expect(rule(item, '.fy-item__main')).not.toContain('min-height');
  });
});

describe('the width', () => {
  it('is all there is: the item, the lists and the panel over a page', () => {
    expect(rule(page, '.fy-ask-page')).not.toContain('max-width');
    expect(rule(list, '.fy-asks')).not.toContain('max-width');
    expect(rule(overlay, '.fy-overlay__panel')).toContain('width: 100%;');
  });
  it('ends words, answers and tables at one right edge, at most 1200 px', () => {
    expect(rule(page, '.fy-ask-page')).toContain('--ask-measure: 75rem;');
  });
});

describe('the brief of a long part', () => {
  it('lets go of its height and its fade while a card of a citation or a word is open', () => {
    const open = rule(page, '.fy-ask-part__text[data-brief]:has(:focus-visible, .dh-pop)');
    expect(open).toContain('max-height: none;');
    expect(open).toContain('mask-image: none;');
  });
});
