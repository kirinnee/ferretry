/**
 * THE QUOTE IN THE MESSAGE BOX KEEPS ITS BAR (version 4's Markdown style, the owner's last word on the box: the signs stay, faint, AND the look is
 * there). Until Dec 31 one rule in the chat's sheet took the bar from a quote while its ">" was shown, which is the whole default style, so the
 * box showed a bare ">" line. A tidy-up must not bring a rule like it back: no rule for a quote of the live editor sets its left border to nothing,
 * and the plain rule that draws the bar is still there. The Chrome row (`tests/realworld/composer-quote-bar.realworld.test.ts`) reads the real
 * thing at night; this one stops it at the pull request.
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const sheet = readFileSync(
  resolve(import.meta.dir, '../../../../plugins/conversation/app/chat/chat.css'),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//gu, '');

interface Rule {
  readonly selector: string;
  readonly body: string;
}

/** Every rule of the sheet, flat (a rule inside an at-rule is found too: only the innermost braces are read). */
const rules = (): readonly Rule[] =>
  [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].map(([, selector = '', body = '']) => ({
    selector: selector.trim(),
    body,
  }));

const quoteRules = (): readonly Rule[] =>
  rules().filter(
    rule =>
      rule.selector.includes('.fy-live-editor') && rule.selector.replace(/["']/gu, '').includes('[data-block=quote]'),
  );

describe('the quote of the message box in Markdown style', () => {
  it('has a rule that draws its bar', () => {
    const bar = quoteRules().find(rule => /border-left:\s*var\(--stroke-heavy\)\s+solid/u.test(rule.body));
    expect(bar, 'a rule for .fy-live-editor [data-block="quote"] with a heavy solid border-left').toBeDefined();
  });

  it('has no rule that takes the bar away, whatever is shown in front of the quote', () => {
    const takes = quoteRules().filter(rule =>
      /(?:^|;|\s)(?:border-left\s*:\s*(?:0|none)\b|border-left-width\s*:\s*0|border\s*:\s*(?:0|none)\b|border-left-style\s*:\s*none)/u.test(
        rule.body,
      ),
    );
    expect(takes.map(rule => rule.selector)).toEqual([]);
  });
});
