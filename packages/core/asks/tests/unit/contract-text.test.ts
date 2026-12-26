import { expect, test } from 'bun:test';
import { clipText } from '../../contract/v2/text.ts';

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
