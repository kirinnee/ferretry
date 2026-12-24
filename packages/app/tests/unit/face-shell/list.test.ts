/** The drawer's short list, as questions and answers. What a real browser makes of it is `tests/face-proof/prove.ts`. */
import { describe, test } from 'bun:test';
import should from 'should';
import { attributeValue, cssAllowed, elementAllowed } from '../../../scripts/face-shell/list.ts';
import { FACE_CSS_OUR_NAMES } from '../../../src/fy-render/bounds.ts';
import { FY_RENDER_HTML_PAGE_TOKENS, FY_RENDER_HTML_TOKENS } from '../../../src/fy-render/html-kit.ts';
import { faceKeyOf, readFromFace, readFromFrame } from '../../../src/face/frame/port.ts';

describe('the names a face may use from the app', () => {
  test('should be the ones the app hands to a page, one for one', () => {
    const page: ReadonlySet<string> = new Set(FY_RENDER_HTML_PAGE_TOKENS);
    should(FACE_CSS_OUR_NAMES).eql(FY_RENDER_HTML_TOKENS.filter(name => !page.has(name)));
  });
});

describe('the elements of a face', () => {
  test('should draw plain elements and shapes, and nothing that loads, takes text or runs', () => {
    for (const name of ['main', 'button', 'img', 'fy-part']) should(elementAllowed(false, name)).be.true();
    for (const name of ['svg', 'path', 'linearGradient']) should(elementAllowed(true, name)).be.true();
    for (const name of [
      'a',
      'form',
      'input',
      'textarea',
      'iframe',
      'link',
      'meta',
      'script',
      'style',
      'video',
      'dialog',
    ])
      should(elementAllowed(false, name)).be.false();
    for (const name of ['foreignObject', 'image', 'use', 'a', 'script', 'style', 'set', 'animate', 'feImage'])
      should(elementAllowed(true, name)).be.false();
  });
});

describe('the attributes of a face', () => {
  test('should drop every address, handler and way to take the focus', () => {
    for (const name of [
      'href',
      'xlink:href',
      'srcset',
      'onclick',
      'onload',
      'autofocus',
      'popover',
      'ping',
      'name',
      'is',
    ])
      for (const svg of [true, false]) should(attributeValue(svg, 'img', name, 'x')).be.null();
    should(attributeValue(false, 'div', 'tabindex', '1')).be.null();
    for (const role of ['alert', ' Status ', 'dialog', 'x alert'])
      should(attributeValue(false, 'div', 'role', role)).be.null();
    should(attributeValue(false, 'div', 'role', 'list')).equal('list');
    should(attributeValue(false, 'div', 'aria-live', 'assertive')).be.null();
    should(attributeValue(false, 'div', 'aria-label', 'Wren')).equal('Wren');
    should(attributeValue(false, 'div', 'tabindex', '0')).equal('0');
  });

  test('should size a drawing with a number, px or % alone', () => {
    for (const name of ['width', 'height']) {
      for (const good of ['40', '12.5', '700px', '100%', '33.3%'])
        should(attributeValue(true, 'svg', name, good)).equal(good);
      for (const bad of [
        'inherit',
        'INHERIT',
        'var(--h)',
        'calc(100% - 0px)',
        '100vh',
        '10em',
        'max-content',
        '1e9',
        '-5',
        ' 100%',
        '100%;',
        '',
      ])
        should(attributeValue(true, 'svg', name, bad)).be.null();
      // A shape inside the drawing has no box on the page.
      should(attributeValue(true, 'rect', name, '10em')).equal('10em');
    }
  });

  test('should take a picture only from inside the drawing, and never as SVG', () => {
    should(attributeValue(false, 'img', 'src', 'data:image/png;base64,AAAA')).equal('data:image/png;base64,AAAA');
    for (const value of [
      'http://a.test/',
      '//a.test',
      'data:image/svg+xml;base64,AAAA',
      'data:image/png;base64,AA AA',
      'blob:x',
    ])
      should(attributeValue(false, 'img', 'src', value)).be.null();
  });

  test('should keep a reference inside the drawing, under the name the drawer gave it', () => {
    should(attributeValue(true, 'rect', 'fill', 'url(#sun)')).equal('url(#face-sun)');
    should(attributeValue(true, 'stop', 'id', 'sun')).equal('face-sun');
    for (const value of [
      'url(http://a.test/#sun)',
      'url(a.svg#sun)',
      'u\\72l(#sun)',
      'url(#a) url(http://a.test)',
      'url( #sun)',
      'url("#sun")',
      'url(//x#sun)',
      ' url(#sun)',
    ])
      should(attributeValue(true, 'rect', 'fill', value)).be.null();
    should(attributeValue(true, 'rect', 'transform', 'url(#sun)')).be.null();
    // A colour on a group is handed down to every shape in it, and a clip is a reference or nothing.
    should(attributeValue(true, 'g', 'fill', 'url(#sun)')).be.null();
    should(attributeValue(true, 'g', 'fill', 'red')).equal('red');
    should(attributeValue(true, 'g', 'mask', 'url(#sun)')).equal('url(#face-sun)');
    for (const value of ['inherit', 'circle(9px)']) should(attributeValue(true, 'g', 'clip-path', value)).be.null();
  });
});

describe('the values in the CSS of a face', () => {
  test('should allow the functions on the list', () => {
    for (const value of ['red', 'calc((1px + 2px) * 2)', 'linear-gradient(rgb(0 0 0), var(--sun))', 'TranslateX(3px)'])
      should(cssAllowed(value)).be.true();
  });

  test('should read a very long word once, not from each of its letters', () => {
    const began = performance.now();
    should(cssAllowed('a'.repeat(200_000))).be.true();
    should(cssAllowed(`${'a'.repeat(200_000)}(`)).be.false();
    // From every letter it took over half a minute; this is some milliseconds.
    should(performance.now() - began).be.below(3_000);
  });

  test('should refuse every other function and every escape', () => {
    for (const value of [
      'url(x)',
      'URL("x")',
      'image-set("x" 1x)',
      'src("x")',
      'var(--a, url(x))',
      'attr(x type(<url>))',
      '--f()',
      'repeating-conic-gradient(red, blue)',
      'translate3d(0, 0, 1px)',
      'u\\72l(x)',
    ])
      should(cssAllowed(value)).be.false();
  });
});

describe('the messages of a face', () => {
  test('should read only the four it may send, and only in their form', () => {
    should(readFromFace({ extra: 1, html: '<p>', kind: 'draw' })).eql({ html: '<p>', kind: 'draw' });
    should(readFromFace({ id: 3, kind: 'open' })).eql({ id: 3, kind: 'open' });
    should(readFromFace({ kind: 'close' })).eql({ kind: 'close' });
    should(readFromFace({ kind: 'go', place: 'agenda' })).eql({ kind: 'go', place: 'agenda' });
    for (const message of [
      null,
      'draw',
      { kind: 'draw', html: {} },
      { kind: 'open', id: '3' },
      { kind: 'open', id: 0 },
      { kind: 'go', place: 'settings' },
      { kind: 'go', place: 'https://a.test' },
      { kind: 'send', text: 'yes' },
    ])
      should(readFromFace(message)).be.null();
  });

  test('should show the words of a face as one bounded line', () => {
    should(readFromFace({ kind: 'failed', line: 4, words: `a\n\u202eb${'c'.repeat(999)}` })).eql({
      kind: 'failed',
      line: 4,
      words: `a b${'c'.repeat(297)}`,
    });
    should(readFromFace({ kind: 'failed', line: -1, words: {} })).eql({
      kind: 'failed',
      words: 'something went wrong',
    });
  });

  test('should hear arrows, Space and Enter, and never a letter', () => {
    should(['ArrowUp', ' ', 'Enter'].map(faceKeyOf)).eql(['up', 'space', 'enter']);
    for (const key of ['a', '1', 'Tab', 'Backspace', 'constructor']) should(faceKeyOf(key)).be.undefined();
  });
});

describe('the messages of the frame', () => {
  const hole = { ferret: 3, h: 400, name: 'chat', w: 320, x: 0, y: -20 };
  test('should be read field by field, with only the parts that make sense', () => {
    should(
      readFromFrame({ kind: 'parts', parts: [hole, { ...hole, name: 'settings' }, { ...hole, w: Number.NaN }, null] }),
    ).eql({
      kind: 'parts',
      parts: [hole],
    });
    should(readFromFrame({ kind: 'parts', parts: Array.from({ length: 20 }, () => hole) }))
      .have.property('parts')
      .with.length(8);
    should(readFromFrame({ kind: 'ended', problem: { words: 'no' }, why: 'failed' })).eql({
      kind: 'ended',
      problem: { words: 'no' },
      why: 'failed',
    });
    for (const message of [
      null,
      { kind: 'ended', why: 'bored' },
      { kind: 'open' },
      { kind: 'go', place: 'secrets' },
      { kind: 'approve' },
    ])
      should(readFromFrame(message)).be.null();
  });
});
