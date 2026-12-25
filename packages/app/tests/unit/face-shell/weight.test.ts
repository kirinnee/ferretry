/** What a rule is counted for before a drawing is painted. What the points hold back is `tests/face-proof/cost.ts`, in real browsers. */
import { describe, test } from 'bun:test';
import should from 'should';
import { askedBy, ownLayout, scrolling, widest } from '../../../scripts/face-shell/weight.ts';

describe('the colours of a gradient', () => {
  const many = (count: number): string => Array(count).fill('rgb(1, 2, 3)').join(', ');

  test('should be counted without the commas inside a colour, and only where there is a gradient', () => {
    should(askedBy(`background: conic-gradient(${many(40)}); color: red`).colours).equal(40);
    should(
      askedBy(
        `background-image: linear-gradient(red, blue), radial-gradient(${many(3)}); border-image: linear-gradient(red, red)`,
      ).colours,
    ).equal(7);
    should(askedBy(`box-shadow: ${many(40)}`).colours).equal(0);
  });
});

describe('the rows and columns of a grid', () => {
  const tracks = (block: string): number => askedBy(block).tracks;

  test('should be counted, however the number is written', () => {
    should(tracks('grid-template: repeat(200, 1px) / 1fr 2fr')).equal(202);
    should(tracks('grid-template-columns: repeat(3, 1fr 2fr) minmax(90px, 1fr)')).be.within(7, 9);
    should(tracks('grid-area: 900 / 2')).be.above(899);
    should(tracks('grid-row-start: 1e+06')).be.above(999_999);
    should(tracks('grid-row: span 700')).be.above(699);
    should(tracks('grid-template-columns: repeat(calc(9), 1px)')).equal(Number.POSITIVE_INFINITY);
    should(tracks('margin: 900px')).equal(0);
  });

  test('should be told apart where as many as fit are asked for', () => {
    const filled = (columns: string) => askedBy(`grid-template-columns: repeat(auto-fit, ${columns})`);
    for (const good of ['minmax(160px, 1fr)', '12rem', 'minmax(min(100%, 200px), 1fr)', '80px'])
      should(filled(good)).containEql({ fills: true, narrow: false });
    for (const bad of [
      '1px',
      '79px',
      'minmax(5px, 200px)',
      '1%',
      '12em',
      '1e-9px',
      'calc(90px - 89px)',
      'minmax(min(0, 90px), 1fr)',
      'minmax(min(200px, 0.01vw), 1fr)',
    ])
      should(filled(bad).narrow).be.true();
  });
});

const says = (...said: readonly [string, string][]): CSSStyleDeclaration =>
  ({ getPropertyValue: (name: string) => new Map(said).get(name) ?? '' }) as unknown as CSSStyleDeclaration;

describe('a box with its own layout', () => {
  test('should be one with every height but a plain one', () => {
    for (const name of ['height', 'min-height', 'max-height', 'flex-basis']) {
      for (const plain of ['', 'auto', 'none', '0', '0px', '12.5px', '100vh', '10em', '1e2px'])
        should(ownLayout(says([name, plain]))).be.false();
      for (const asks of [
        '100%',
        '0%',
        'stretch',
        '-webkit-fill-available',
        '-moz-available',
        'fit-content',
        'inherit',
        'calc(100% - 1px)',
        'min(9px, 100%)',
      ])
        should(ownLayout(says([name, asks]))).be.true();
    }
    should(ownLayout(says(['width', '100%']))).be.false();
    should(ownLayout(says(['width', 'max-content']))).be.true();
  });
});

describe('a box that scrolls', () => {
  test('should be one unless both directions say the same, and that word has no bar', () => {
    for (const word of ['hidden', 'clip', 'visible'])
      should(scrolling(says(['overflow-x', word], ['overflow-y', word]))).be.false();
    should(scrolling(says(['color', 'red']))).be.false();
    for (const [across, down] of [
      ['auto', 'auto'],
      ['hidden', 'visible'],
      ['hidden', 'auto'],
      ['clip', 'hidden'],
      ['hidden', ''],
      ['', 'visible'],
    ] as const)
      should(scrolling(says(['overflow-x', across], ['overflow-y', down]))).be.true();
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
