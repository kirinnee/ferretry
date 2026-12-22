import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The parts registry's shape against the REAL `git merge-file` (the unit tier starts no program): two additions far apart in
 * the file merge with no conflict. The shape itself (one sorted `export * as` line per part) is the unit file of this name.
 */
test('two independent one-line adds to the registry merge cleanly', async () => {
  const registry = await readFile(join(import.meta.dir, '../../daemon/harness/parts/index.ts'), 'utf8');
  const dir = await mkdtemp(join(tmpdir(), 'codex-parts-registry-'));
  try {
    // The first entry: its own line is added before it.
    const ours = registry.replace(
      "export * as conversation from './conversation.ts';\n",
      "export * as audit from './audit.ts';\nexport * as conversation from './conversation.ts';\n",
    );
    // The last entry: its own line is added after it.
    const theirs = registry.replace(
      "export * as transcript from './transcript.ts';\n",
      "export * as transcript from './transcript.ts';\nexport * as zoom from './zoom.ts';\n",
    );
    await writeFile(join(dir, 'base.ts'), registry);
    await writeFile(join(dir, 'ours.ts'), ours);
    await writeFile(join(dir, 'theirs.ts'), theirs);
    const merged = spawnSync('git', ['merge-file', '-p', 'ours.ts', 'base.ts', 'theirs.ts'], {
      cwd: dir,
      encoding: 'utf8',
    });
    expect(merged.status).toBe(0);
    expect(merged.stdout).toContain("export * as audit from './audit.ts';\nexport * as conversation");
    expect(merged.stdout).toContain("export * as transcript from './transcript.ts';\nexport * as zoom");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
