/**
 * THE MEANING OF A WORD IS NEVER CUT BY THE MASK OF ITS TEXT. On a phone Durian's meaning is a sheet fixed at the bottom of the window, under the item's
 * scroller; a mask cuts everything outside the scroller's own box, a fixed child too, so the meaning stood in the page and nobody saw it (found on
 * the real walk, 390 wide). Every rule of the item's sheet and its texts that masks must have its twin that takes the mask away while a meaning is open.
 * The look itself is the walk's (`elementFromPoint` in the middle of the meaning is the meaning); this keeps the twins from being lost.
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dir, '../../../../app/features/agenda');
const sheet = (name: string): string => readFileSync(resolve(here, name), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');

/** The block of the rule whose selector list holds `selector` (whole, trimmed). */
const blockOf = (css: string, selector: string): string | undefined => {
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    if ((selectors ?? '').split(',').some(each => each.trim() === selector)) return body;
  }
  return undefined;
};

describe('the meaning of a word in the item', () => {
  it('takes the mask off the item sheet while it is open', () => {
    const open = blockOf(sheet('ask-page.css'), '.fy-ask-sheet:has(.dh-pop)');
    expect(open).toContain('mask-image: none');
  });

  it('takes the fade off a cut text and a folded text while it is open', () => {
    const cut = blockOf(sheet('ask-page.css'), '.fy-ask-part__text[data-brief]:has(.dh-pop)');
    const folded = blockOf(sheet('item/now-text.css'), '.fy-now-text[data-folded]:has(.dh-pop)');
    expect(cut).toContain('mask-image: none');
    expect(folded).toContain('mask-image: none');
    // The fold itself stays: on a computer the meaning opens while the mouse rests on the word, and a text that grew would jump under it.
    expect(cut).not.toContain('max-height');
    expect(folded).not.toContain('max-height');
  });
});
