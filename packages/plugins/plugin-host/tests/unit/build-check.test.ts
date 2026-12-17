import { describe, expect, test } from 'bun:test';
import { buildProblem } from '../../daemon/lib/build-check.ts';
import { escapedTypeValue, MAX_LINE_CHARS, sourceAdvice, sourceProblem } from '../../daemon/lib/source-checks.ts';
import { files } from './support.ts';

const nowhere = async (): Promise<void> => undefined;

describe('what a build read (the one boundary: the build’s own list of inputs)', () => {
  test('is kept only when every input is a plain path inside the copy', () => {
    expect(buildProblem({ 'app/index.ts': { format: 'esm' }, 'app/lib/a.ts': { format: 'esm' } })).toBeUndefined();
    expect(buildProblem({ 'daemon/index.ts': { format: 'esm' }, '../editable/x.ts': { format: 'esm' } })).toContain(
      'outside the approved copy',
    );
    expect(buildProblem({ 'app/../../x.ts': {} })).toContain('app/../../x.ts, a file outside');
    expect(buildProblem({ '/abs/x.ts': {} })).toContain('/abs/x.ts, a file outside');
  });

  test('refuses a file loaded AS CODE that is not a code file; assets and text have no format and are fine', () => {
    expect(buildProblem({ 'daemon/logo.png': { format: 'esm' } })).toContain('daemon/logo.png as code');
    expect(buildProblem({ 'a/x.txt': { format: 'esm' } })).toContain('is not a code file');
    expect(buildProblem({ 'a/x.png': {}, 'a/t.txt': {} })).toBeUndefined();
    for (const name of ['a.ts', 'a.tsx', 'a.js', 'a.jsx', 'a.mjs', 'a.cts', 'a.json', 'a.toml', 'A.TS'])
      expect(buildProblem({ [`x/${name}`]: { format: 'esm' } })).toBeUndefined();
  });
});

describe('the source checks are advice and readability facts, all linear and capped', () => {
  test('escapedTypeValue finds an escape in a type value without a pattern that can backtrack', () => {
    expect(escapedTypeValue("with { type: 'mac\\x72o' }")).toBe(true);
    expect(escapedTypeValue('{ "type" : `a\\u0062` }')).toBe(true);
    expect(escapedTypeValue("{ type: 'macro' }")).toBe(false);
    expect(escapedTypeValue('type is: nothing')).toBe(false);
    expect(escapedTypeValue("type 'x'")).toBe(false);
    expect(escapedTypeValue('type: 5')).toBe(false);
    expect(escapedTypeValue("type:\t 'a\nb\\'")).toBe(false);
    expect(escapedTypeValue('')).toBe(false);
  });

  test('a line over the cap is refused in a code or config file and named by number; data files and a short file are not', async () => {
    const long = 'x'.repeat(MAX_LINE_CHARS + 1);
    expect(await sourceProblem(files({ 'a.ts': `ok\n${long}` }), nowhere)).toContain('has a line (2) longer than 2000');
    expect(await sourceProblem(files({ 'tsconfig.json': long }), nowhere)).toContain('has a line (1)');
    expect(
      await sourceProblem(files({ 'data.json': long, 'a.ts': 'x'.repeat(MAX_LINE_CHARS) }), nowhere),
    ).toBeUndefined();
    expect(await sourceProblem(files({ 'README.md': long }), nowhere)).toBeUndefined();
  });

  test('advice stops at twenty, names a nested config and skips bytes that are not text', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`f${String(i)}.ts`, "import x from '/etc/x';"]),
    );
    expect((await sourceAdvice(files(many), nowhere)).length).toBe(20);
    const mixed = new Map<string, Uint8Array>([
      ['logo.png', new Uint8Array([0xff, 0xfe, 0xfd])],
      ['app/tsconfig.json', new TextEncoder().encode('{"extends":"../x"}')],
    ]);
    expect(await sourceAdvice(mixed, nowhere)).toEqual([
      'app/tsconfig.json may redirect where imports resolve (paths, baseUrl or extends); the build still reads only files inside the folder',
    ]);
  });
});
