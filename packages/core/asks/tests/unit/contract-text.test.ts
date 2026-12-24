import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clipText } from '../../contract/v2/text.ts';
import { REPOSITORY, findRaisers } from '../support/notice-raisers.ts';
import { CUT_PENDING, NOT_RAISERS } from '../support/notice-raisers.table.ts';

test('every UTF-16 text boundary keeps whole code points at limit - 1, limit and limit + 1', () => {
  for (const limit of [120, 160, 240, 2_048]) {
    for (const length of [limit - 1, limit, limit + 1]) {
      const text = `${'a'.repeat(length - 2)}😀`;
      const clipped = clipText(text, limit);
      expect(clipped.isWellFormed()).toBe(true);
      expect(clipped.length).toBeLessThanOrEqual(limit);
      expect(text.startsWith(clipped)).toBe(true);
      expect(clipped).toBe(length <= limit ? text : 'a'.repeat(length - 2));
    }
  }
  expect(clipText('😀tail', 0)).toBe('');
  expect(clipText('😀tail', -1)).toBe('');
  expect(clipText('😀tail', 1)).toBe('');
  expect(clipText('😀tail', 2)).toBe('😀');
  expect(clipText('a', 20)).toBe('a');
});

test('derived stored text uses the shared clipper; raw title, reason, summary, note and excerpt slices cannot return', async () => {
  const root = new URL('../../', import.meta.url).pathname;
  const paths = [...new Bun.Glob('**/*.ts').scanSync({ cwd: root, onlyFiles: true })].filter(
    path => !path.startsWith('tests/') && !path.includes('/testing/'),
  );
  paths.push('../vault/daemon/adapters/inputs/asks.ts');
  const violations: string[] = [];
  for (const path of paths) {
    const source = await Bun.file(`${root}${path}`).text();
    for (const [index, line] of source.split('\n').entries()) {
      if (
        /(?:title|why|summary|note|excerpt|recommendation|card\.ask)\b[^;\n]*\.(?:slice|substring)\(\s*0,\s*(?:[\d_]+|[A-Z][A-Z_]+|limit\b|width\b)/u.test(
          line,
        )
      )
        violations.push(`${path}:${index + 1}`);
    }
  }
  expect(violations).toEqual([]);
});

/** The lines of a file that cut a text the owner reads with slice, substring or clipText (comments are not code). */
function cuts(path: string): readonly string[] {
  const owner =
    /\b(?:title|why|context|howToResolve|premise|subject|summary|body|note|prompt)\b[^;\n]*\.(?:slice|substring)\(\s*0\s*,/u;
  const found: string[] = [];
  for (const [index, line] of readFileSync(join(REPOSITORY, path), 'utf8').split('\n').entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*')) continue;
    if (owner.test(line) || /\bclipText\(/u.test(line)) found.push(`${path}:${index + 1}: ${trimmed.slice(0, 100)}`);
  }
  return found;
}

test('no text for the owner is cut with slice, substring or clipText in a file that raises something for them: clipAtWord and clipLines keep words and lines whole', () => {
  const violations = findRaisers()
    .filter(path => !(path in NOT_RAISERS) && !(path in CUT_PENDING))
    .flatMap(path => cuts(path));
  expect(violations).toEqual([]);
});

test('a file that is listed as still cutting owner text does cut it: the list only shrinks', () => {
  const stale = Object.keys(CUT_PENDING).filter(path => !findRaisers().includes(path) || cuts(path).length === 0);
  expect(stale).toEqual([]);
});
