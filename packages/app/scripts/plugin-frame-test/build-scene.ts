/**
 * Builds what the plugin-frame security test serves, in a CHILD process (no `Bun.build` runs inside the Bun test
 * process: see `scripts/build-fy-render-integration-fixture.ts`). `bun run <this> <absolute outDir>`.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPluginFrame } from '../build-plugin-frame.ts';

const here = dirname(fileURLToPath(import.meta.url));
const given = process.argv[2];
if (given === undefined) throw new Error('usage: build-scene.ts <absolute outDir>');
const out = resolve(given);
await mkdir(out, { recursive: true });

const bundle = async (entry: string, format: 'esm' | 'iife'): Promise<string> => {
  const result = await Bun.build({
    entrypoints: [entry],
    target: 'browser',
    format,
    minify: false,
    splitting: false,
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  if (!result.success) throw new Error(`${entry} did not build:\n${result.logs.join('\n')}`);
  const [artifact] = result.outputs;
  if (artifact === undefined) throw new Error(`${entry} produced no output`);
  return await artifact.text();
};

await buildPluginFrame(out);
await writeFile(resolve(out, 'harness.js'), await bundle(resolve(here, 'harness.tsx'), 'iife'));
// The sample added plugin's client half, built the way Plugin Host builds one: one browser file, ESM.
await writeFile(
  resolve(out, 'hello-panel.js'),
  await bundle(resolve(here, '../../../../examples/plugins/hello-panel/app/index.ts'), 'esm'),
);
console.log('built');
