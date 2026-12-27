/**
 * "GOT IT" AS THE ANSWER (natalie's drawing, lizzette's yes): where an item's ONE answer is "Got it" the button is the filled one
 * (`variant="primary"`, marked `data-got-it`) and plain (the stylesheet turns off the look's brush marks and inner shade, 12px corners, 44px,
 * 15px words, 160 to 240px from a wide screen). An answer that ALLOWS something, or a choice among several, is drawn exactly as before.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { AskNeed, type AskChoice } from '../../../app/features/agenda/ask-need.tsx';
import { AGENDA_SCREENS, goTo, mountShell } from '../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
beforeEach(() => goTo('/'));
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
const draw = async (view: ReactNode): Promise<HTMLElement> => {
  mounted = await mountShell(view, AGENDA_SCREENS);
  return mounted.container;
};
const choice = (key: string, label: string, over: Partial<AskChoice> = {}): AskChoice => ({
  key,
  label,
  onPress: () => undefined,
  ...over,
});
const need = (choices: readonly AskChoice[]) => (
  <AskNeed choices={choices} disabled={false} pressed={null}>
    <p>The ferret says it is done.</p>
  </AskNeed>
);

describe('Got it as the answer', () => {
  it('is the filled button where it is the one answer', async () => {
    const root = await draw(need([choice('got-it', 'Got it')]));
    const button = root.querySelector('[data-answer="got-it"]');
    expect(button?.hasAttribute('data-got-it'), 'marked').toBe(true);
    expect(button?.getAttribute('data-variant'), 'the primary variant').toBe('primary');
    expect(root.querySelector('.fy-ask-choice__mark'), 'no "My pick": nothing to pick between').toBeNull();
    // The browser row's scene draws a COPY of this markup: if the class or the wrapper changes here, that row stays green over an unstyled button, so this pins both.
    expect(button?.classList.contains('fy-ask-choice'), 'the class the stylesheet and the scene name').toBe(true);
    expect(button?.closest('.fy-ask-page__answers'), 'inside the answers wrapper').not.toBeNull();
  });

  it('leaves every other answer as it was: a choice among several, and an answer that allows something', async () => {
    const root = await draw(
      need([choice('yes', 'Merge it', { recommended: true }), choice('no', 'Not now'), choice('got-it', 'Got it')]),
    );
    expect(root.querySelectorAll('[data-got-it]').length, 'several answers: no filled Got it').toBe(0);
    for (const button of root.querySelectorAll('[data-answer]'))
      expect(button.getAttribute('data-variant')).not.toBe('primary');
    await mounted?.unmount();
    const allow = await draw(need([choice('allow', 'Allow this once')]));
    expect(allow.querySelector('[data-answer="allow"]')?.hasAttribute('data-got-it')).toBe(false);
    expect(allow.querySelector('[data-answer="allow"]')?.getAttribute('data-variant')).not.toBe('primary');
  });

  it('is plain in the stylesheet: no brush marks, 12px corners, 44px, 15px words, 160 to 240px from a wide screen', () => {
    const css = readFileSync(new URL('../../../app/features/agenda/ask-need-got-it.css', import.meta.url), 'utf8');
    for (const wanted of [
      'border-radius: 12px',
      'min-height: 44px',
      'font-size: 15px',
      'clip-path: none',
      'background-image: none',
      'min-width: 160px',
      'max-width: 240px',
      'var(--accent-fg)',
    ])
      expect(css, wanted).toContain(wanted);
    expect(css, 'the focus ring is left alone').toMatch(/:not\(\s*:focus-visible\s*\)/u);
    // A button that is OFF (disabled, aria-disabled, busy) keeps the look's own off state: the ground and the plain rules are only for one that is on,
    // and they weigh more than the looks' filled button (Paint's 6 and 8 class-weights), as dock-answers.css "PLAIN in every look" does.
    const ground = (css.split('}').find(block => block.includes('background-color: var(--accent)')) ?? '').replace(
      /\s+/gu,
      ' ',
    );
    for (const off of [':not(:disabled)', ":not([aria-disabled='true'])", ":not([aria-busy='true'])"])
      expect(ground, `the ground only when not off: ${off}`).toContain(off);
    expect(ground, 'weighs more than the looks').toContain('.fy-ask-page__answers .kt-btn.fy-ask-choice[data-got-it]');
  });
});
