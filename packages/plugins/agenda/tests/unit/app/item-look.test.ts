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
const answeredLine = read('app/components/answered-line.css');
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

describe('the line that says what is asked', () => {
  it('has edges of its own where the item has no message box, and stays clear of the screen’s', () => {
    // The same edge as the words and the buttons of the item over it.
    expect(page).toContain('\n.fy-ask-foot {\n  --ask-dock-gutter: var(--ask-inset);');
    expect(page.match(/--ask-inset: /gu)).toHaveLength(2);
    expect(page.match(/\.fy-ask-sheet,\s+\.fy-ask-foot \{\s+--ask-inset: /gu)).toHaveLength(2);
  });
});

describe('the line over the message box of a chat', () => {
  it('has no height of its own, and stands in the row that says nothing more waits, not on the talk; what was refused stays over that row', () => {
    expect(rule(answeredLine, '.fy-chat-answers__sent')).toContain('height: 0;');
    const nothing = "[data-ferret-end='nothing']:not(:has(button))";
    const there = rule(
      answeredLine,
      `.fy-chat-answers__sent:has(+ ${nothing}) > [data-agenda-answered][role='status']`,
    );
    expect(there).toContain('top: 0;');
    expect(there).toContain('bottom: auto;');
    expect(rule(answeredLine, `.fy-chat-answers__sent:has(> [role='status']) + ${nothing}`)).toContain('opacity: 0;');
    expect(answeredLine).not.toContain(`+ ${nothing}) > [data-agenda-answered] {`);
  });
});

describe('full screen', () => {
  it('draws no line about the answer before it and keeps it to be heard; what was refused stays', () => {
    const answered = ".fy-ask-parts[data-full-inside] > [data-agenda-answered][role='status']";
    expect(rule(item, answered)).toContain('clip-path: inset(50%);');
    expect(rule(item, answered)).not.toContain('display: none');
    expect(rule(item, `${answered} > .kt-btn`)).toContain('display: none;');
    expect(item).not.toContain("[data-agenda-answered][role='alert']");
  });
});

describe('the number in a row', () => {
  it('stands over the cover that opens the whole row, so a mouse finds its card', () => {
    const number = rule(list, '.fy-ask-row__open [data-number-card-within]');
    expect(number).toContain('position: relative;');
    expect(number).toContain('z-index: 1;');
  });
});
