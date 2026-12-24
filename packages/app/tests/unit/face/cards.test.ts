import { describe, expect, test } from 'bun:test';
import { Glob } from 'bun';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * The names the face layer looks for in OUR chat box (the cards that hold a real decision) must each exist once in the sources of the
 * plugins that draw them: when somebody renames a mark, this test says so instead of the look staying over an approval.
 */
const PACKAGES = path.resolve(import.meta.dir, '../../../..');

describe('the cards of the chat that hide the look', () => {
  test('every name in CARDS stands in a source that draws it', async () => {
    const layer = await readFile(path.join(PACKAGES, 'app/src/face/app/face-layer.tsx'), 'utf8');
    const list = /const CARDS = \[([\s\S]*?)\]\.join/u.exec(layer)?.[1] ?? '';
    const selectors = [...list.matchAll(/'([^']+)'/gu)].map(match => match[1] as string);
    expect(selectors.length).toBeGreaterThan(3);
    const sources: string[] = [];
    for (const root of ['plugins', 'core']) {
      for await (const file of new Glob('**/app/**/*.tsx').scan({ cwd: path.join(PACKAGES, root), absolute: true })) {
        if (file.includes('/node_modules/') || file.includes('/tests/')) continue;
        sources.push(await readFile(file, 'utf8'));
      }
    }
    const all = sources.join('\n');
    for (const selector of selectors) {
      const name = selector.startsWith('.') ? selector.slice(1) : selector.replace(/^\[|\]$/gu, '');
      expect(all.includes(name)).toBe(true);
    }
  });
});
