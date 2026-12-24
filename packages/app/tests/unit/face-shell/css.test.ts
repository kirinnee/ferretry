/** The small language of a face, as questions and answers. What a real browser makes of it is `tests/face-proof` and Conversation's wall tests. */
import { describe, test } from 'bun:test';
import should from 'should';
import { fence, momentary, settle, split, type Stand, admitted } from '../../../scripts/face-shell/css.ts';

describe('the fence around every rule', () => {
  test('should hold each part of a selector inside the face, whatever it says', () => {
    for (const [said, held] of [
      ['.card', '#face .card'],
      ['*', '#face *'],
      ['p, .a > b', '#face p, #face .a > b'],
      [':is(html, body) p', '#face :is(html, body) p'],
      [':not(.x)::before', '#face :not(.x)::before'],
      ['[title="a, b"]', '#face [title="a, b"]'],
      ['#sun', '#face #face-sun'],
    ] as const)
      should(fence(said)).equal(held);
  });

  test('should read html, :root and body as the root of the face, and nothing beside it', () => {
    for (const [said, held] of [
      [':root', '#face'],
      ['html, body', '#face, #face'],
      ['html > body .a', '#face .a'],
      ['body:hover *', '#face:hover *'],
      ['body > main', '#face > main'],
      ['html body .card', '#face .card'],
      ['li:nth-child(-n + 3) > b', '#face li:nth-child(-n + 3) > b'],
    ] as const)
      should(fence(said)).equal(held);
    // An element of its own name is another thing.
    should(fence('body-part')).equal('#face body-part');
  });

  test('should drop a rule that asks for what is not in the language', () => {
    for (const said of [
      '.a + .b',
      ':nth-child(1 of .a)',
      ':nth-last-child(2n of .a ~ .b)',
      ':not(:nth-child(1 of .a))',
      'p ~ p',
      '.a, .b:not(.c ~ .d)',
      'body:not(.a + .b) p',
      'body + div',
      'body.x + *',
      ':root:hover ~ *',
      'html ~ .a',
      'body:not(:is(:not(.a))) + *',
      'body[a="] x"] ~ *',
      '.a\\(, *',
      '.a\\", *',
      '~ p',
      '> p',
      ':host',
      '::slotted(p)',
      '::first-letter',
      'p::-webkit-scrollbar',
      ':has(p)',
      '& .a',
      '.a\\:b',
      '*|p',
      'p,',
      `${'p '.repeat(11)}`.trim(),
      Array(200).fill('p').join(', '),
    ])
      should(fence(said)).be.null();
  });
});

describe('a rule for a moment', () => {
  test('should be told from one that stands', () => {
    for (const said of ['.a:hover', '.a:not(:active) b', ':focus-within p', '.a:focus-visible'])
      should(momentary(said)).be.true();
    for (const said of ['.a', '.a:nth-child(2n of .b)', 'p::before', '[title=":hover"]'])
      should(momentary(said)).be.false();
  });
});

describe('a name', () => {
  const names = new Map([
    ['--a', 'red'],
    ['--w', '9px'],
  ]);
  test('should be put in as its value', () => {
    should(settle('1px solid var(--a)', names)).equal('1px solid red');
    should(settle('calc(var( --w ) + VAR(--w,3px))', names)).equal('calc(9px + 9px)');
    should(settle('var(--none, var(--a))', names)).equal('red');
    should(settle('none', names)).equal('none');
  });

  test('should take the value with it when it is not known or grows without end', () => {
    should(settle('var(--none)', names)).be.null();
    should(settle('var(--none, var(--other))', names)).be.null();
    should(settle('var(--a) '.repeat(600), names)).be.null();
    should(settle('var(--a', names)).be.null();
  });
});

describe('a declaration', () => {
  const kept = (stand: Stand, rows: readonly (readonly [string, string])[]): string[] =>
    rows.filter(([name, value]) => admitted(name, value, stand) !== null).map(([name, value]) => `${name}: ${value}`);

  test('should be kept only when its name is on the list', () => {
    should(
      kept('steady', [
        ['background-image', 'linear-gradient(red, blue)'],
        ['font-size', '12px'],
        ['-webkit-backdrop-filter', 'blur(9px)'],
        ['grid-template-columns', 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))'],
        ['content-visibility', 'auto'],
        ['-webkit-user-modify', 'read-write'],
        ['-webkit-text-security', 'disc'],
        ['resize', 'both'],
        ['column-width', '1px'],
        ['container-type', 'size'],
        ['writing-mode', 'vertical-rl'],
        ['quotes', '"a" "b"'],
        ['zoom', '9'],
      ]),
    ).have.length(4);
  });

  test('should never hide what it asks for', () => {
    for (const [name, value] of [
      ['display', 'inherit'],
      ['background-image', 'inherit'],
      ['content', `"${'x'.repeat(33)}"`],
      ['content', 'open-quote'],
      ['list-style-type', '"words"'],
      ['grid-row-start', 'calc(1000000 - 9)'],
      ['grid-template-rows', 'repeat(auto-fill, 90px)'],
      ['grid-template-columns', 'repeat(max(9, 9999), 1px)'],
      ['filter', 'var(--f)'],
      ['transition-timing-function', 'cubic-bezier(0.3, 900, 0.6, 1)'],
      ['color', 'red'.repeat(2_000)],
      ['background-color', 'currentcolor'],
      ['background-color', 'color-mix(in srgb, currentColor 50%, red)'],
      ['background-color', 'light-dark(red, currentcolor)'],
    ] as const)
      should(admitted(name, value, 'steady')).be.null();
    should(admitted('color', 'inherit', 'steady')).equal('inherit');
    should(admitted('border-top-color', 'currentcolor', 'steady')).equal('currentcolor');
    should(admitted('content', '"Hi!"', 'steady')).equal('"Hi!"');
    should(admitted('transition-timing-function', 'cubic-bezier(0.34, 1.56, 0.64, 1)', 'steady')).not.be.null();
  });

  test('should change no layout for a moment or in an animation', () => {
    const rows = [
      ['color', 'red'],
      ['transform', 'scale(1.1)'],
      ['width', '900px'],
      ['display', 'block'],
      ['font-size', '90px'],
      ['filter', 'blur(9px)'],
      ['backdrop-filter', 'blur(9px)'],
    ] as const;
    should(kept('moment', rows)).eql(['color: red', 'transform: scale(1.1)']);
    should(kept('moving', rows)).eql(['color: red', 'transform: scale(1.1)']);
    for (const name of [
      'filter',
      'box-shadow',
      'text-shadow',
      'visibility',
      'outline-width',
      'translate',
      'rotate',
      'scale',
    ])
      should(admitted(name, 'none', 'moment')).equal(null, name);
    for (const [value, may] of [
      ['scale(1.5)', true],
      ['scale(1.2) translateY(-4px)', true],
      ['translate(20px, -20px)', true],
      ['none', true],
      ['scale(1.51)', false],
      ['scale(1.3) scale(1.3)', false],
      ['scaleX(-2)', false],
      ['translate(30px, 30px)', false],
      ['translateX(10%)', false],
      ['rotate(1deg)', false],
      ['scale(calc(1))', false],
    ] as const)
      should(admitted('transform', value, 'moment')).equal(may ? value : null, value);
    for (const [value, may] of [
      ['scale(4)', true],
      ['scale(2) rotate(3deg) scaleY(2)', true],
      ['scale(4.1)', false],
      ['scale(2, 5)', false],
      ['scale(2) scale(3)', false],
    ] as const)
      for (const stand of ['steady', 'moving'] as const)
        should(admitted('transform', value, stand)).equal(may ? value : null, `${stand} ${value}`);
    should(admitted('scale', '1 401%', 'steady')).equal(null);
    should(admitted('scale', '4', 'steady')).equal('4');
  });

  test('should move only what is on the short list', () => {
    should(admitted('transition-property', 'width, opacity', 'steady')).equal('fy-none, opacity');
    // Every word of it must be a name a browser knows, or it keeps `all` and says nothing.
    should(admitted('transition-property', 'all', 'steady')).match(/^transform(?:, [a-z-]+)+$/u);
    should(admitted('transition-property', 'none', 'steady')).equal('none');
  });
});

describe('a text cut into its parts', () => {
  test('should leave quotes and brackets whole', () => {
    should(split('a: ";"; b: f(1; 2); c', ';')).eql(['a: ";"', ' b: f(1; 2)', ' c']);
    for (const open of ['a("', 'a(b', "'"]) should(split(open, ',')).be.null();
  });
});
