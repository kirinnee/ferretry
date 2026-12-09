import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contextFor } from '../gen/lib/check.ts';
import { check, readPage, renderIndex } from './security-index.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});
const page = (title: string, summary: string): string =>
  `---\ntitle: ${title}\nsummary: ${summary}\n---\n\n# ${title}\n`;
const world = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'fy-security-index-'));
  roots.push(root);
  mkdirSync(join(root, 'docs/security'), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, 'docs/security', name), text);
  return root;
};
const run = async (root: string) => (await check.run(contextFor(root))).map(f => f.message);

describe('security-index', () => {
  test('a page with a title and a summary reads; one without either is named', () => {
    expect(readPage('a.md', page('A', 'about a'))).toEqual({ file: 'a.md', title: 'A', summary: 'about a' });
    expect(readPage('b.md', '# B\n')).toContain('b.md: starts with no front matter');
    expect(readPage('c.md', '---\ntitle: C\n---\n')).toContain('needs both a title: and a summary:');
  });

  test('the index lists the pages sorted by file name, and is the same text however they were found', () => {
    const pages = [
      { file: 'b.md', title: 'B', summary: 'sb' },
      { file: 'a.md', title: 'A', summary: 'sa' },
    ];
    const text = renderIndex(pages);
    expect(text.indexOf('(a.md)')).toBeLessThan(text.indexOf('(b.md)'));
    expect(renderIndex([...pages].reverse())).toBe(text);
  });

  test('is clean when the index is what the pages say', async () => {
    const files = { 'a.md': page('A', 'sa'), 'b.md': page('B', 'sb') };
    const root = world({
      ...files,
      'index.md': renderIndex([
        { file: 'a.md', title: 'A', summary: 'sa' },
        { file: 'b.md', title: 'B', summary: 'sb' },
      ]),
    });
    expect(await run(root)).toEqual([]);
  });

  test('a page the index does not list fails, and says how to fix it', async () => {
    const root = world({
      'a.md': page('A', 'sa'),
      'b.md': page('B', 'sb'),
      'index.md': renderIndex([{ file: 'a.md', title: 'A', summary: 'sa' }]),
    });
    expect(await run(root)).toEqual([expect.stringContaining('--write')]);
  });

  test('a page with no front matter fails by name', async () => {
    const root = world({ 'a.md': '# A\n', 'index.md': '' });
    expect(await run(root)).toEqual([expect.stringContaining('a.md: starts with no front matter')]);
  });
});
