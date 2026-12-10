/**
 * Builds Voice's REAL WebAssembly Opus worker (`app/worker/opus-worker.ts`) for a scene and prints its script on stdout; why a
 * scene needs it is `opus-worker.ts`. The release build inlines the pinned `.wasm` into the worker (`?bytes`, Vite); here the
 * same bytes are inlined the same way.
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const wasmBytes: Bun.BunPlugin = {
  name: 'wasm-bytes',
  setup(build) {
    build.onResolve({ filter: /\.wasm\?bytes$/u }, args => ({
      path: Bun.resolveSync(args.path.replace(/\?bytes$/u, ''), args.resolveDir),
      namespace: 'wasm-bytes',
    }));
    build.onLoad({ filter: /.*/u, namespace: 'wasm-bytes' }, async args => ({
      contents: `export default Uint8Array.from(atob(${JSON.stringify(
        Buffer.from(await readFile(args.path)).toString('base64'),
      )}), character => character.charCodeAt(0));`,
      loader: 'js',
    }));
  },
};

const result = await Bun.build({
  entrypoints: [resolve(import.meta.dir, '../../../app/worker/opus-worker.ts')],
  target: 'browser',
  format: 'esm',
  throw: false,
  plugins: [wasmBytes],
});
const script = result.outputs.find(output => output.path.endsWith('.js'));
if (!result.success || script === undefined)
  throw new Error(`❌ the Opus worker did not build:\n${result.logs.join('\n')}`);
process.stdout.write(await script.text());
