/**
 * THE TEXT DURIAN IS GIVEN: an open fence is code from its opener to the end, so nothing of a half-written part is drawn and nothing in it runs. Pure
 * functions of text; what a page then shows is `interactive-part.test.tsx`'s.
 */
import { describe, expect, it } from 'bun:test';
import { settleFences } from '../../../../app/hypermedia/fence-boundaries.ts';

const F = '`'.repeat(3);
const lines = (...parts: readonly string[]): string => parts.join('\n');

describe('the message Durian is given', () => {
  it('is the message itself when every fence is closed, and when there is none', () => {
    for (const text of ['no fence here', lines('Hello', '', `${F}js`, 'a', F, '', `> ${F}js`, '> b', `> ${F}`)])
      expect(settleFences(text)).toBe(text);
  });

  it('reads an open fence as code from its opener to the end, and keeps the text before it', () => {
    const settled = settleFences(lines('Hello', '', `${F}js`, 'a', '', `> ${F}interactive`, '> x')).split('\n');
    expect(settled.slice(0, 2)).toEqual(['Hello', '']);
    expect(settled[2]).toMatch(/^`{4,}$/u);
    expect(settled.slice(3, 8)).toEqual([`${F}js`, 'a', '', `> ${F}interactive`, '> x']);
    expect(settled.at(-1)).toBe(settled[2]);
  });

  it('makes the bare fence longer than any run in the tail, so nothing in the tail can end it', () => {
    expect(settleFences(lines(`${F}js`, '````````` text', 'x')).split('\n')[0]).toHaveLength(10);
  });

  it('reads line ends of every kind alike', () => {
    const text = lines('Hello', `${F}js`, 'a');
    for (const end of ['\r\n', '\r']) expect(settleFences(text.replaceAll('\n', end))).toBe(settleFences(text));
  });

  it('while a text arrives, an end on its last line is no end yet', () => {
    const text = lines(`${F}js`, 'a', F);
    expect(settleFences(text)).toBe(text);
    expect(settleFences(text, true).split('\n')[0]).toMatch(/^`{4,}$/u);
    expect(settleFences(`${text}\n`, true)).toBe(`${text}\n`);
  });
});
