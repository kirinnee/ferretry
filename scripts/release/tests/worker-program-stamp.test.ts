/**
 * The forms digest of a build (`packages/core/kernel/host/backup/forms.ts`) hashes each declared worker program. If a
 * compiled program carried the build's stamp, two builds of the same source would never compare equal and "the same
 * forms, so start without a copy" could never happen. So: bundle every program the compile embeds twice, with two
 * different stamps, and the bytes must be equal; and bundle something that DOES read the stamp, to prove the define
 * reaches the bundler at all (else the equality above proves nothing).
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, test } from 'bun:test';
import { pluginWorkers, type WorkerHalf } from '../plugin-workers.ts';

const repository = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const kernel = join(repository, 'packages/core/kernel');
/** Written by `scripts/gen/registries.ts` (git-ignored): a checkout that never generated it cannot list the plugin programs. */
const registry = join(kernel, 'src/generated/plugins.ts');

async function bundle(entrypoints: readonly string[], stamp: string): Promise<ReadonlyMap<string, string>> {
  const result = await Bun.build({
    entrypoints: [...entrypoints],
    root: repository,
    target: 'bun',
    define: { __FY_BUILD_TIME__: stamp },
    external: ['bun:sqlite', 'node-datachannel', 'playwright-core', 'patchright-core'],
  });
  if (!result.success) throw new Error(result.logs.map(String).join('\n'));
  const out = new Map<string, string>();
  for (const output of result.outputs)
    out.set(
      output.path,
      createHash('sha256')
        .update(await output.text())
        .digest('hex'),
    );
  return out;
}

describe('a compiled worker program does not carry the build stamp', () => {
  test('the define reaches the bundler: a module that reads the stamp differs between two stamps', async () => {
    const entry = [join(kernel, 'contract/build-time.ts')];
    const [a, b] = [await bundle(entry, '1700000001'), await bundle(entry, '1700000002')];
    expect([...a.values()]).not.toEqual([...b.values()]);
  });

  test.skipIf(!existsSync(registry))(
    'every worker program the compile embeds is byte-equal under two stamps',
    async () => {
      const { daemonImplementations } = (await import(pathToFileURL(registry).href)) as {
        daemonImplementations: readonly WorkerHalf[];
      };
      const programs = pluginWorkers(daemonImplementations, 'fyd.js').map(program => program.source);
      const beside = [join(kernel, 'host/kernel-receipts.worker.ts')];
      const entries = [...programs, ...beside];
      expect(entries.length).toBeGreaterThan(4);
      const [a, b] = [await bundle(entries, '1700000001'), await bundle(entries, '1700000002')];
      expect(a.size).toBe(entries.length);
      expect([...b.entries()]).toEqual([...a.entries()]);
    },
  );
});
