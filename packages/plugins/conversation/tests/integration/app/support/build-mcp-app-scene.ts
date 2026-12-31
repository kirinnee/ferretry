/**
 * Compiles the MCP Apps scene (`../fixtures/mcp-app-host-scene.tsx`) in its own process and prints one line of JSON,
 * `{"js": "<absolute path>"}` (the scene's stylesheet is appended to it as a `<style>` element). Run by `mcp-app-scene-fixture.ts`; never imported by a test, so no `Bun.build` runs
 * inside the test runner (see `fy-render-integration-fixture.ts` for why).
 */
import { writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { durianBun } from '../../../../app/vite-durian.ts';

const entryAt = Bun.argv.indexOf('--entry');
const entry = entryAt === -1 ? 'mcp-app-host-scene' : (Bun.argv[entryAt + 1] ?? '');
if (!/^mcp-app-(host|mount)-scene$/u.test(entry)) throw new Error('❌ --entry must be a known MCP Apps scene');
const at = Bun.argv.indexOf('--out');
const out = at === -1 ? undefined : Bun.argv[at + 1];
if (out === undefined || !isAbsolute(out)) throw new Error('❌ --out <absolute-directory> is required');

/** The chat's rows reach the reader of a message, and with it Vite's asset queries: a scene of apps reads no message, so each is an empty URL. */
const viteAssetUrls: Bun.BunPlugin = {
  name: 'vite-asset-urls',
  setup(build) {
    build.onResolve({ filter: /\?(worker&)?url$/u }, args => ({ path: args.path, namespace: 'vite-asset-url' }));
    build.onLoad({ filter: /.*/u, namespace: 'vite-asset-url' }, () => ({
      contents: "export default '';",
      loader: 'js',
    }));
  },
};

const result = await Bun.build({
  entrypoints: [resolve(import.meta.dir, `../fixtures/${entry}.tsx`)],
  minify: false,
  plugins: [viteAssetUrls, durianBun.source],
  target: 'browser',
  throw: false,
});
if (!result.success) throw new Error(`❌ the MCP Apps scene did not build:\n${result.logs.join('\n')}`);
const artifact = result.outputs.find(output => output.kind === 'entry-point');
if (artifact === undefined) throw new Error('❌ the MCP Apps scene produced no output');
// The shipped stylesheet (`mcp-app.css`) rides along in the one artifact, so a test measures the real sheet position.
const css = (await Promise.all(result.outputs.filter(output => output.path.endsWith('.css')).map(o => o.text()))).join(
  '\n',
);
const style =
  css === ''
    ? ''
    : `\n;document.head.append(Object.assign(document.createElement('style'), { textContent: ${JSON.stringify(css)} }));\n`;
const js = join(out, 'mcp-app-scene.js');
await writeFile(js, (await artifact.text()) + style, 'utf8');
console.log(JSON.stringify({ js }));
