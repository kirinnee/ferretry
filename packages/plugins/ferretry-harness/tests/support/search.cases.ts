// Cases adapted from anomalyco/opencode@f4e363c:packages/opencode/test/tool/{grep,glob}.test.ts — MIT, Copyright (c) 2025 opencode.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeRig } from '../unit/agent-tools/support.ts';

/**
 * ONE body for the eight grep and glob cases, registered once per engine. Neither tier keeps a copy.
 *
 * The declared JavaScript fallback starts no process, so its half is the unit tier's
 * (tests/unit/agent-tools/search.test.ts). The ripgrep engine is a REAL `rg` child, so that half is the integration tier's
 * (tests/integration/agent-tools/search.test.ts), where the rig is given the `rg` it found on PATH.
 *
 * @param engine.name     what the suite is called: `grep and glob on <name>`
 * @param engine.ripgrep  the rig's `ripgrep` setting: a path to `rg`, or `false` for the JavaScript fallback
 * @param engine.skip     register the suite skipped (the engine is not installed, so nothing could be proved)
 */
export function searchCases(engine: {
  readonly name: string;
  readonly ripgrep: string | false;
  readonly skip?: boolean;
}): void {
  describe.skipIf(engine.skip === true)(`grep and glob on ${engine.name}`, () => {
    const rig = () => makeRig({ ripgrep: engine.ripgrep });
    const withPath = <T>(run: () => Promise<T>): Promise<T> => run();

    test('grep finds lines, grouped by file', async () => {
      const r = rig();
      writeFileSync(join(r.cwd, 'a.txt'), 'line1\nneedle here\nline3\n');
      mkdirSync(join(r.cwd, 'sub'));
      writeFileSync(join(r.cwd, 'sub/b.ts'), 'x\nneedle again\n');
      const out = await withPath(() => r.call('grep', { pattern: 'needle' }));
      expect(out.ok).toBe(true);
      expect(out.text).toContain('Found 2 matches');
      expect(out.text).toContain(`${join(r.cwd, 'a.txt')}:\n  Line 2: needle here`);
      expect(out.text).toContain(`${join(r.cwd, 'sub/b.ts')}:\n  Line 2: needle again`);
    });

    test('no match says "No files found"', async () => {
      const r = rig();
      writeFileSync(join(r.cwd, 'a.txt'), 'hello world');
      expect((await withPath(() => r.call('grep', { pattern: 'xyznonexistentpatternxyz123' }))).text).toBe(
        'No files found',
      );
    });

    test('include filters files; an exact file path searches that file only', async () => {
      const r = rig();
      writeFileSync(join(r.cwd, 'a.ts'), 'needle\n');
      writeFileSync(join(r.cwd, 'b.md'), 'needle\n');
      const only = await withPath(() => r.call('grep', { pattern: 'needle', include: '*.ts' }));
      expect(only.text).toContain('a.ts');
      expect(only.text).not.toContain('b.md');
      const one = await withPath(() => r.call('grep', { pattern: 'needle', path: join(r.cwd, 'b.md') }));
      expect(one.text).toContain('Found 1 matches');
      expect(one.text).toContain('b.md');
      expect(one.text).not.toContain('a.ts');
    });

    test('100 matches are the limit and the text says so, without a total', async () => {
      const r = rig();
      for (let i = 0; i < 101; i++) writeFileSync(join(r.cwd, `match-${i}.txt`), 'needle');
      const out = await withPath(() => r.call('grep', { pattern: 'needle', include: '*.txt' }));
      expect(out.text).toContain('Found 100 matches (more matches available)');
      expect(out.text).toContain('(Results truncated. Consider using a more specific path or pattern.)');
      expect(out.text).not.toMatch(/showing \d+ of \d+ matches/);
    });

    test('a bad regex is reported', async () => {
      const r = rig();
      writeFileSync(join(r.cwd, 'a.txt'), 'x');
      const out = await withPath(() => r.call('grep', { pattern: '(' }));
      expect(out.ok).toBe(false);
      expect(out.text).toContain('Invalid regex pattern');
    });

    test('glob lists absolute paths; a nested pattern; none found', async () => {
      const r = rig();
      mkdirSync(join(r.cwd, 'src/deep'), { recursive: true });
      writeFileSync(join(r.cwd, 'src/deep/x.ts'), '');
      writeFileSync(join(r.cwd, 'y.ts'), '');
      writeFileSync(join(r.cwd, 'z.md'), '');
      const out = await withPath(() => r.call('glob', { pattern: '*.ts' }));
      expect(
        out.text
          .split('\n')
          .filter(l => l.startsWith('/'))
          .sort(),
      ).toEqual([join(r.cwd, 'src/deep/x.ts'), join(r.cwd, 'y.ts')]);
      const nested = await withPath(() => r.call('glob', { pattern: 'src/**/*.ts' }));
      expect(nested.text).toContain(join(r.cwd, 'src/deep/x.ts'));
      expect((await withPath(() => r.call('glob', { pattern: '*.nothing' }))).text).toStartWith('No files found');
    });

    test('glob on a file path is refused; a missing directory is named', async () => {
      const r = rig();
      writeFileSync(join(r.cwd, 'f.txt'), '');
      expect((await withPath(() => r.call('glob', { pattern: '*', path: join(r.cwd, 'f.txt') }))).text).toContain(
        'glob path must be a directory',
      );
      expect((await withPath(() => r.call('glob', { pattern: '*', path: join(r.cwd, 'nope') }))).ok).toBe(false);
    });

    test('glob stops at 100 results and says so', async () => {
      const r = rig();
      for (let i = 0; i < 120; i++) writeFileSync(join(r.cwd, `f${i}.dat`), '');
      const out = await withPath(() => r.call('glob', { pattern: '*.dat' }));
      expect(out.text).toContain('(Results are truncated: showing first 100 results.');
    });
  });
}
