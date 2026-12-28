import { describe, expect, it } from 'bun:test';
import { quoteOf, withQuote } from '../../../app/features/compose/quote.ts';
describe('a quote with where it is from', () => {
  it('puts where it is from UNDER the quoted lines, and adds it after the draft', () => {
    const quote = quoteOf('x = 1', { path: 'src/a.ts', side: 'left', startLine: 3, line: 4 }, 'octo/demo#9');
    expect(quote.split('\n')).toEqual(['> x = 1', '>', '> `octo/demo#9 · src/a.ts:3-4 (old side)`']);
    expect(withQuote('my words', quote).startsWith('my words\n\n> x = 1')).toBe(true);
    expect(withQuote('', quote).endsWith('`\n\n')).toBe(true);
  });

  it('cleans invisible controls and cuts a 300-line quote at the limit, saying so', () => {
    const long = Array.from({ length: 300 }, (_, index) => `line ${String(index)} ${'x'.repeat(30)}`).join('\n');
    const quote = quoteOf(`a\u202Eb\u200Bc\n${long}`, undefined, 'octo/demo#9');
    expect(quote).not.toMatch(/[\u202E\u200B]/u);
    expect(quote.endsWith('> `octo/demo#9`')).toBe(true);
    expect(quote).toContain('> …(quote shortened)\n>\n> `octo/demo#9`');
  });
});

describe('Escape beside the chat', () => {
  it('is the panel’s only when nothing used it and the person is not in a field or a menu', async () => {
    const { escapeClosesPr } = await import('../../../app/features/project-side/escape.ts');
    const field = document.createElement('textarea');
    const button = document.createElement('button');
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    const item = document.createElement('span');
    menu.append(item);
    expect(escapeClosesPr({ key: 'Escape', defaultPrevented: false, target: button })).toBe(true);
    expect(escapeClosesPr({ key: 'Escape', defaultPrevented: true, target: button })).toBe(false);
    expect(escapeClosesPr({ key: 'Escape', defaultPrevented: false, target: field })).toBe(false);
    expect(escapeClosesPr({ key: 'Escape', defaultPrevented: false, target: item })).toBe(false);
    expect(escapeClosesPr({ key: 'Enter', defaultPrevented: false, target: button })).toBe(false);
  });
});
