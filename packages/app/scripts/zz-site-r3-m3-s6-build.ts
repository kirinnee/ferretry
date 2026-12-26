/** THROWAWAY: builds the shipped frame page and the game half into <outDir>, in a child process. */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPluginFrame } from './build-plugin-frame.ts';

const here = dirname(fileURLToPath(import.meta.url));
const given = process.argv[2];
if (given === undefined) throw new Error('usage: zz-site-r3-m3-s6-build.ts <absolute outDir>');
const out = resolve(given);
await mkdir(out, { recursive: true });
await buildPluginFrame(out);
const result = await Bun.build({ entrypoints: [resolve(here, '../tests/integration/fixtures/zz-site-r3-m3-s6-game-half.ts')], target: 'browser', format: 'esm', minify: false, splitting: false, define: { 'process.env.NODE_ENV': '"production"' } });
if (!result.success) throw new Error(`half did not build:\n${result.logs.join('\n')}`);
const [artifact] = result.outputs;
if (artifact === undefined) throw new Error('no output');
await writeFile(resolve(out, 'game-half.js'), await artifact.text());
console.log('built');
