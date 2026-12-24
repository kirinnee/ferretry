/** The drawer's short list, as questions and answers. What a real browser makes of it is `tests/face-proof/prove.ts`. */
import { describe, test } from 'bun:test';
import should from 'should';
import { attributeValue, cssAllowed, elementAllowed } from '../../../scripts/face-shell/list.ts';
import { readFromFace } from '../../../scripts/face-shell/protocol.ts';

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
    should(attributeValue(false, 'div', 'tabindex', '0')).equal('0');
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
  });
});

describe('the values in the CSS of a face', () => {
  test('should allow the functions on the list', () => {
    for (const value of ['red', 'calc((1px + 2px) * 2)', 'linear-gradient(rgb(0 0 0), var(--sun))', 'TranslateX(3px)'])
      should(cssAllowed(value)).be.true();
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
      'u\\72l(x)',
    ])
      should(cssAllowed(value)).be.false();
  });
});

describe('the messages of a face', () => {
  test('should read only the four it may send, and only in their form', () => {
    should(readFromFace({ css: '', extra: 1, html: '<p>', kind: 'draw' })).eql({ css: '', html: '<p>', kind: 'draw' });
    should(readFromFace({ ferret: 3, kind: 'open' })).eql({ ferret: 3, kind: 'open' });
    should(readFromFace({ kind: 'go', place: 'agenda' })).eql({ kind: 'go', place: 'agenda' });
    for (const message of [
      null,
      'draw',
      { kind: 'draw', html: {}, css: '' },
      { kind: 'open', ferret: '3' },
      { kind: 'go', place: 'https://a.test' },
      { kind: 'send', text: 'yes' },
    ])
      should(readFromFace(message)).be.null();
  });
});
