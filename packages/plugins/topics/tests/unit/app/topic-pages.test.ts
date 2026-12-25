/** THE TOPIC'S PAGES, PURE (topic pages, plan 2): the address, the `:::view` lines, and which page holds a view. */

import { describe, expect, it } from 'bun:test';
import {
  findView,
  hasViewLine,
  pageAddress,
  readTabAddress,
  splitViews,
  tabAddress,
} from '../../../app/lib/topic-pages.ts';
import type { PageTab } from '../../../contract/index.ts';

const tab = (id: string, body = 'words', type = 'status'): PageTab => ({ id, title: id.toUpperCase(), type, body });
const DATA = (view: string) =>
  `| A | N |\n| --- | --- |\n| x | 1 |\n\n\`\`\`views\n- id: ${view}\n  as: chart\n\`\`\`\n`;

describe('the address of a page', () => {
  const pages = [tab('log'), tab('status')];
  it('keeps a page called like a built-in tab apart from it', () => {
    expect(readTabAddress('log', pages)).toEqual({ kind: 'built-in', id: 'log' });
    expect(readTabAddress('page:log', pages)).toEqual({ kind: 'page', id: 'log' });
    expect(pageAddress('log')).toBe('page:log');
    expect(tabAddress({ kind: 'page', id: 'now' })).toBe('page:now');
    expect(tabAddress({ kind: 'built-in', id: 'now' })).toBe('now');
  });
  it('opens on Now for a page that is gone, an empty id or nonsense', () => {
    for (const value of ['page:gone', 'page:', 'nonsense', null, 'pages '])
      expect(readTabAddress(value, pages)).toEqual({ kind: 'built-in', id: 'now' });
  });
  it('knows the phone list only while the topic has pages', () => {
    expect(readTabAddress('pages', pages)).toEqual({ kind: 'list' });
    expect(readTabAddress('pages', [])).toEqual({ kind: 'built-in', id: 'now' });
  });
});

describe(':::view lines', () => {
  it('cuts a page at a line that is only the directive, keeping the words either side', () => {
    expect(splitViews('before\n\n:::view speed\n\nafter')).toEqual([
      { kind: 'text', text: 'before\n', line: 1 },
      { kind: 'view', id: 'speed', line: 3 },
      { kind: 'text', text: '\nafter', line: 4 },
    ]);
  });
  it('leaves a directive inside a code block, or in the middle of a line, as the words it is', () => {
    const fenced = 'x\n```\n:::view speed\n```\n~~~md\n:::view speed\n~~~\ny';
    expect(hasViewLine(fenced)).toBe(false);
    expect(hasViewLine('see :::view speed here')).toBe(false);
    expect(hasViewLine('  :::view speed')).toBe(false);
  });
  it('sees the directive again after a fence closes, and reads CRLF', () => {
    expect(splitViews('```\n:::view a\n```\n:::view b\r\n').filter(piece => piece.kind === 'view')).toEqual([
      { kind: 'view', id: 'b', line: 4 },
    ]);
  });
  it('gives the id as written, empty for a bare directive', () => {
    expect(splitViews(':::view')).toEqual([{ kind: 'view', id: '', line: 1 }]);
    expect(splitViews(':::view Not Valid')).toEqual([{ kind: 'view', id: 'Not Valid', line: 1 }]);
  });
});

describe('which page holds a view', () => {
  it('finds a view in the one data page that declares it', () => {
    const found = findView([tab('a', 'words'), tab('speed', DATA('speed'), 'data')], 'speed');
    expect(found.kind).toBe('found');
    expect(found.kind === 'found' && found.tab.id).toBe('speed');
  });
  it('is unknown for an id nobody declares, a page that is not data, or a data page that cannot be read', () => {
    expect(findView([tab('a', DATA('speed'), 'status')], 'speed').kind).toBe('unknown');
    expect(findView([tab('a', 'broken', 'data')], 'speed').kind).toBe('unknown');
    expect(findView([], 'speed').kind).toBe('unknown');
  });
  it('is ambiguous, naming both pages, when two pages declare the same id', () => {
    const found = findView([tab('a', DATA('speed'), 'data'), tab('b', DATA('speed'), 'data')], 'speed');
    expect(found).toEqual({ kind: 'ambiguous', pages: ['A', 'B'] });
  });
});

describe('the fences that must not swallow a view (read 1)', () => {
  const views = (text: string) => splitViews(text).filter(piece => piece.kind === 'view');
  it('a code block opened on a list line does not hide the views after it', () => {
    expect(views('- ```sh\n  npm test\n  ```\n:::view a')).toEqual([{ kind: 'view', id: 'a', line: 4 }]);
    expect(views('1. ~~~\n   x\n   ~~~\n:::view a')).toHaveLength(1);
  });
  it('a one-line ```npm test``` opens nothing', () => {
    expect(views('see ```npm test```\n:::view a')).toHaveLength(1);
    expect(views('```npm test```\n:::view a')).toHaveLength(1);
  });
  it('a real block still hides its lines, and a longer fence needs a longer close', () => {
    expect(views('```\n:::view a\n```')).toHaveLength(0);
    expect(views('````\n```\n:::view a\n````\n:::view b')).toEqual([{ kind: 'view', id: 'b', line: 5 }]);
  });
});

describe('a view that is not found because its page is broken (read 1, must-fix 8)', () => {
  it('names the page that cannot be read, with its sentence, instead of saying only that nothing exists', () => {
    const found = findView([tab('cost', 'a | b\n--- |\n', 'data'), tab('fine', 'words')], 'cost');
    expect(found.kind).toBe('unknown');
    expect(found.kind === 'unknown' && found.broken.map(page => page.title)).toEqual(['COST']);
    expect(found.kind === 'unknown' && found.broken[0]?.sentence).toContain('Line 2');
  });
});
