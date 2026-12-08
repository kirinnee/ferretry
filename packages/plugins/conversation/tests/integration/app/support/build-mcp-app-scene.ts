/**
 * Compiles the MCP Apps scene (`../fixtures/mcp-app-host-scene.tsx`) in its own process and prints one line of JSON,
 * `{"js": "<absolute path>"}`. Run by `mcp-app-scene-fixture.ts`; never imported by a test, so no `Bun.build` runs
 * inside the test runner (see `fy-render-integration-fixture.ts` for why).
 */
import { writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

const at = Bun.argv.indexOf('--out');
const out = at === -1 ? undefined : Bun.argv[at + 1];
if (out === undefined || !isAbsolute(out)) throw new Error('❌ --out <absolute-directory> is required');

const result = await Bun.build({
  entrypoints: [resolve(import.meta.dir, '../fixtures/mcp-app-host-scene.tsx')],
  minify: false,
  target: 'browser',
  throw: false,
});
if (!result.success) throw new Error(`❌ the MCP Apps scene did not build:\n${result.logs.join('\n')}`);
const [artifact] = result.outputs;
if (artifact === undefined) throw new Error('❌ the MCP Apps scene produced no output');
const js = join(out, 'mcp-app-scene.js');
await writeFile(js, await artifact.text(), 'utf8');
console.log(JSON.stringify({ js }));
