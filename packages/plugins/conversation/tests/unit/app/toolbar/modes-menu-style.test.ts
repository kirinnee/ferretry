/**
 * A form a row of the Options menu opens ("Compact memory at") is no row. It floated out of the menu, and the row style drew
 * its enabled Save white on white; the same style drew the Restart question's button white on pale red. This holds the menu's rules; that they work was seen in a real browser (PR 4656), since
 * happy-dom reads `:where(:not(… *))` wrong.
 */
import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../../../../app/toolbar/modes-menu.css', import.meta.url), 'utf8');
const rules = [...css.replace(/\/\*[\s\S]*?\*\//gu, '').matchAll(/([^{}]+)\{([^{}]*)\}/gu)].flatMap(
  ([, selectors = '', body = '']) =>
    selectors.split(/,(?![^(]*\))/u).map(selector => ({ selector: selector.trim().replace(/\s+/gu, ' '), body })),
);

it('leaves the buttons and choices of a form or a question out of every row rule', () => {
  const rows = rules.map(rule => rule.selector).filter(selector => /\.fy-panel (\.kt-btn|label)/u.test(selector));

  expect(rows).toHaveLength(18);
  expect(
    rows.filter(
      selector => !/(\.kt-btn|label):where\(:not\(\.fy-action-form \*, \.fy-actions-confirm \*\)\)/u.test(selector),
    ),
  ).toEqual([]);
});

it('stands the form in the menu and in the phone sheet instead of floating it', () => {
  const forms = rules.filter(rule => rule.selector.endsWith('.fy-toolbar-panel > .fy-action-form'));

  expect(forms.map(rule => rule.selector.split(' ')[0])).toEqual(['.fy-modes', '.fy-modes__sheet']);
  for (const { body } of forms) expect(body).toContain('position: static');
});
