/** What a rule is counted for before a drawing is painted. What the points hold back is `tests/face-proof/cost.ts`, in real browsers. */
import { describe, test } from 'bun:test';
import should from 'should';
import { unsteady, widest } from '../../../scripts/face-shell/weight.ts';

describe('the widest reading of a selector', () => {
  test('should keep only what the last word itself must be', () => {
    for (const [selector, wide] of [
      ['.card', '.card'],
      ['main > div.card.big:hover', 'div.card.big'],
      ['.a .b, #c + p::before', '.b,p'],
      ['.a:not(.b, .c > .d)', '.a'],
      ['td[data-tap]', 'td'],
    ] as const)
      should(widest(selector)).equal(wide);
  });

  test('should mean every element where the last word cannot be read', () => {
    for (const selector of ['.a *', ':hover', '.a & .b', '.a\\:b', '[title="]x"] .b', '*|p', ':is(.a)'])
      should(widest(selector)).equal('*');
  });
});

describe('a selector that asks for a moment', () => {
  test('should be told from one whose answer stands still', () => {
    for (const selector of ['.a:hover', '.a:has(:active) b', 'p::before', '.a:focus-visible', '.a:never-heard-of'])
      should(unsteady(selector)).be.true();
    for (const selector of ['.a', '.a:nth-child(2n of .b)', 'main:has(p) > :not(.b):last-child'])
      should(unsteady(selector)).be.false();
  });
});
