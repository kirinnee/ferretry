import { describe, test } from 'bun:test';
import should from 'should';
import { crowded } from '../../../scripts/face-shell/tags.ts';

/** The count of attributes in the text of a drawing, before the browser reads it. */
describe('tags of a drawing', () => {
  const names = (many: number, between = ' '): string => Array.from({ length: many }, (_, n) => `a${n}`).join(between);

  test('should let through what a drawing has', () => {
    for (const html of [
      '',
      'a < b and c > d',
      `<p ${names(4)}>x</p>`,
      `<p>${names(400)}</p>`,
      `<p a="${names(400)}" b='>' c=d>x</p>`,
      '<path d="M0 0l9 9"/><path d="M0 0l9 9"/>',
      `<p a = "x" b>${names(9)}`,
    ])
      should(crowded(html, 4)).equal(false, html.slice(0, 40));
  });

  test('should count as the browser does, however the attributes are written', () => {
    for (const html of [
      `<p ${names(5)}>x</p>`,
      `</p ${names(5)}>`,
      `<p/${names(5, '/')}>`,
      `<p\n${names(5, '\t')}`,
      '<p a=1 b=2 c=3 d=4 e=5>',
      '<p a="1"b="2"c="3"d="4"e="5">',
      `<p a" ${names(4)}>`,
      `<p = ${names(4)}>`,
      `<p a='"' ${names(4)}>`,
      // The browser reads the first line as words, whatever stands in it.
      `<textarea><p a="</textarea><p ${names(5)}>`,
      `<!-- <p a=" --><p ${names(5)}>`,
    ])
      should(crowded(html, 4)).equal(true, html.slice(0, 40));
  });

  test('should refuse, and at once, a text that would be read over and over', () => {
    const began = performance.now();
    should(crowded('<p a="'.repeat(20_000), 64)).equal(true);
    should(crowded(`<p ${names(38_400)}>`, 64)).equal(true);
    should(performance.now() - began).be.below(1_000);
  });
});
