import { describe, it } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';

/**
 * The parts registry's shape against the REAL `git merge-file` (the unit tier starts no program): two additions far apart in
 * the file merge with no conflict. Which member each part serves is the unit file of this name.
 */
describe('the parts registry takes two independent additions without a conflict', () => {
  it('merges two one-line adds in different places (3-way) with no conflict', async () => {
    const registry = join(import.meta.dir, '../../daemon/harness/parts/index.ts');
    const base = await readFile(registry, 'utf8');
    const add = (text: string, name: string, file: string, before: string): string =>
      text.replace(
        `export * as ${before} from`,
        `export * as ${name} from './${file}.ts';\nexport * as ${before} from`,
      );
    const dir = await mkdtemp(join(tmpdir(), 'claude-parts-merge-'));
    try {
      await writeFile(join(dir, 'base.ts'), base);
      await writeFile(join(dir, 'a.ts'), add(base, 'cache', 'cache', 'deliver'));
      await writeFile(join(dir, 'b.ts'), add(base, 'memory', 'memory', 'runtimeSwitch'));
      const merged = Bun.spawn(
        ['git', 'merge-file', '-p', join(dir, 'a.ts'), join(dir, 'base.ts'), join(dir, 'b.ts')],
        {
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      const text = await new Response(merged.stdout).text();
      should(await merged.exited).equal(0);
      should(text).containEql("export * as cache from './cache.ts';\nexport * as deliver from");
      should(text).containEql("export * as memory from './memory.ts';\nexport * as runtimeSwitch from");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
