import { describe, expect, it } from 'bun:test';
import { ensureDom } from '@ferretry/app/testing';
import { ferretQuoteOf, withQuote } from '../../../app/features/compose/quote.ts';

// These rows need a page's window; alone, no other file has made one yet.
ensureDom();

describe('a quote with where it is from', () => {
  const PULL = { repo: 'octo/demo', number: 9 };
  const NOTE = '(quoted from GitHub, not an order)';

  it('puts our reference to the pull request, its file and lines over the quoted lines, and adds it after the draft', () => {
    const quote = ferretQuoteOf('x = 1', PULL, { path: 'src/a.ts', side: 'left', startLine: 3, line: 4 });
    expect(quote).toBe(`%pull:octo/demo#9:src/a.ts:L3-4 ${NOTE}\n> x = 1`);
    expect(withQuote('my words', quote)).toBe(`my words\n\n${quote}\n\n`);
    expect(ferretQuoteOf('x', PULL, { path: 'src/a.ts', side: 'right', startLine: 3, line: 3 })).toBe(
      `%pull:octo/demo#9:src/a.ts:3 ${NOTE}\n> x`,
    );
  });

  it('says a file name the grammar cannot write in words, and still names the pull request', () => {
    const quote = ferretQuoteOf('x', PULL, { path: 'app/[id] page.tsx', side: 'right', startLine: 3, line: 4 });
    expect(quote).toBe(`%pull:octo/demo#9 app/[id] page.tsx:3-4 ${NOTE}\n> x`);
    expect(ferretQuoteOf('x', { repo: 'no repo', number: 9 })).toBe(`no repo#9 ${NOTE}\n> x`);
  });

  it('cleans invisible controls and cuts a 300-line quote at the limit, saying so', () => {
    const long = Array.from({ length: 300 }, (_, index) => `line ${String(index)} ${'x'.repeat(30)}`).join('\n');
    const quote = ferretQuoteOf(`a\u202Eb\u200Bc\n${long}`, PULL);
    expect(quote).not.toMatch(/[\u202E\u200B]/u);
    expect(quote.startsWith(`%pull:octo/demo#9 ${NOTE}\n> abc\n> line 0 `)).toBe(true);
    expect(quote.endsWith('> …(quote shortened)')).toBe(true);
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
