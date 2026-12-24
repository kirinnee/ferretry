/** What a rule is counted for before a drawing is painted. What the points hold back is `tests/face-proof/cost.ts`, in real browsers. */
import { describe, test } from 'bun:test';
import should from 'should';
import { askedBy, unsteady, widest } from '../../../scripts/face-shell/weight.ts';

describe('the colours of a gradient', () => {
  const most = (blocks: readonly string[]): number => Math.max(...askedBy(blocks).map(({ colours }) => colours));
  const many = (count: number): string => Array(count).fill('rgb(1, 2, 3)').join(', ');

  test('should be counted without the commas inside a colour, and only where there is a gradient', () => {
    should(most([`background: conic-gradient(${many(40)}); color: red`])).equal(40);
    should(askedBy([`background: linear-gradient(red, blue); mask-image: radial-gradient(${many(3)})`, 'color: red']).map(({ colours }) => colours)).eql([5, 0]);
    should(most([`box-shadow: ${many(40)}`, 'color: red'])).equal(0);
  });

  test('should be found behind names, however they are put together', () => {
    const names = `--a: ${many(10)}; --b: var(--a), VAR( --a ), var(--a)`;
    should(most([names, 'background-image: linear-gradient(var(--b), red)'])).equal(31);
    should(most([`--g: Conic-Gradient(${many(300)})`, 'background: var(--g)'])).be.above(200);
    // The longest of all that stand behind a name, wherever it is set.
    should(most(['--a: red', `--a: ${many(300)}`, 'background: conic-gradient(var(--a), red)'])).be.above(200);
  });

  test('should have no end where a name leads back to itself', () => {
    should(most(['--a: var(--b), red', '--b: var(--a), red', 'background: conic-gradient(var(--a))'])).equal(
      Number.POSITIVE_INFINITY,
    );
  });
});

describe('the rows and columns of a grid', () => {
  const [plain, filled, narrow] = [
    'grid-template: repeat(200, 1px) / 1fr 2fr',
    'grid-template-columns: repeat(auto-fill, minmax(160px, 1fr))',
    'grid-template-columns: repeat(auto-fill, 1px)',
  ];

  test('should be counted, also behind a name', () => {
    should(askedBy([plain])[0]?.tracks).equal(202);
    should(askedBy(['grid-template-columns: repeat(3, 1fr 2fr) minmax(90px, 1fr)'])[0]?.tracks).be.within(7, 8);
    should(askedBy(['--n: 9', 'grid-template-columns: repeat(var(--n), 1px)'])[1]?.tracks).equal(Number.POSITIVE_INFINITY);
    should(askedBy(['grid-area: 900 / 2'])[0]?.tracks).be.above(899);
    should(askedBy(['columns: 900 1px'])[0]?.tracks).be.above(899);
    should(askedBy(['--c: repeat(150, 1px)', 'grid-template-columns: var(--c) var(--c)'])[1]?.tracks).be.above(299);
  });

  test('should be told apart where as many as fit are asked for', () => {
    should(askedBy([filled])[0]).containEql({ fills: true, narrow: false });
    should(askedBy([narrow])[0]).containEql({ fills: true, narrow: true });
    for (const good of ['12rem', 'minmax(min(100%, 200px), 1fr)', '80px'])
      should(askedBy([`grid-template-columns: repeat(auto-fit, ${good})`])[0]?.narrow).be.false();
    for (const bad of ['minmax(5px, 200px)', '1%', 'calc(90px - 89px)', 'var(--w)', 'minmax(min(0, 90px), 1fr)'])
      should(askedBy([`grid-template-columns: repeat(auto-fit, ${bad})`])[0]?.narrow).be.true();
    should(askedBy([`--c: ${narrow.split(': ')[1]}`, 'grid-template-columns: var(--c)'])[1]?.narrow).be.true();
  });
});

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
