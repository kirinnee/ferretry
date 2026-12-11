/**
 * Serves ONE real-app scene over Vite's dev server, for a visual test that needs the app's REAL module graph (every shipped
 * plugin's app half, which loads its views with Vite's dynamic-import variables: `import(\`./views/${name}.tsx\`)` — a
 * bundle `build-scene.ts` makes through `Bun.build` leaves those as unresolved URLs). Run as a child process, never in the test
 * runner (the same reason `build-scene.ts` is one); it prints ONE JSON line, `{"origin":"http://127.0.0.1:<port>"}`, when it
 * listens, and serves until it is killed.
 *
 *   bun --smol serve-scene.ts --entry <absolute path of the scene's module>
 *
 * `--smol` IS REQUIRED, and this refuses to start without it. Measured 2026-12-05 loading three app pages: 3.4 GB peak RSS
 * without it, 1.9 GB with it, at the same speed (15.4 s vs 14.7 s). The full integration run puts six shards on one 16 GB
 * runner; run 47508378700 had Chromium renderers crash and then the whole job SIGKILLed (exit 137) at 33 min.
 *
 * Any path under `/d/`, `/settings`, `/pair` or `/onboarding`, and `/`, answers a page that loads the app's stylesheets and the entry, as the
 * app's own `app/index.html` does for those routes. The app's `vite.config.ts` is the config (its Tailwind, its text-scale
 * pass, its defines), so the page is styled and built exactly as the release is.
 *
 * `node:crypto` is served as a stub module: Vite's dev server refuses to evaluate a Node built-in in the browser (a production build
 * shims it silently), and one module the app reaches only names it.
 */
import { resolve } from 'node:path';
import { createServer } from 'vite';

if (!process.execArgv.includes('--smol'))
  throw new Error('❌ start the scene server as `bun --smol serve-scene.ts` (see the header: it is a memory budget)');

const entryAt = Bun.argv.indexOf('--entry');
const entry = entryAt === -1 ? undefined : Bun.argv[entryAt + 1];
if (entry === undefined || !entry.startsWith('/')) throw new Error('❌ --entry <absolute path> is required');

const packageRoot = resolve(import.meta.dir, '../../..');
const workspace = resolve(packageRoot, '../..');

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content"><meta name="color-scheme" content="light dark"><title>Ferretry</title></head><body><div id="root"></div><script type="module" src="/@fs${entry}"></script></body></html>`;
const PAGE = /^\/(?:d\/|settings|pair|onboarding|$)/u;

// Tailwind resolves its `content` globs against the working directory: the app's, whoever started this child.
process.chdir(packageRoot);

const server = await createServer({
  configFile: resolve(packageRoot, 'vite.config.ts'),
  root: packageRoot,
  logLevel: 'error',
  server: { port: 0, host: '127.0.0.1', fs: { allow: [workspace] }, hmr: false },
  // The scene's entry is injected by the page middleware below, not an HTML file Vite scans, so the dependency scan never sees
  // the production JSX runtime that Durian's TSX source (served raw, `react-jsx`) imports. Left to be found at run time it is
  // served as the raw CommonJS file (`does not provide an export named 'jsx'`) and the chat view never mounts. Name it up front.
  optimizeDeps: { include: ['react/jsx-runtime'] },
  plugins: [
    {
      // `node:crypto` as a module that throws when used, not one Vite refuses to evaluate.
      name: 'node-crypto-stub',
      enforce: 'pre',
      resolveId: id => (id === 'node:crypto' ? '\0node-crypto-stub' : undefined),
      load: id =>
        id === '\0node-crypto-stub'
          ? "export const createHash = () => { throw new Error('node:crypto is not available in a browser scene'); }; export default {};"
          : undefined,
    },
    {
      name: 'scene-page',
      configureServer(vite) {
        vite.middlewares.use((request, response, next) => {
          if (!PAGE.test(request.url ?? '')) return next();
          response.setHeader('content-type', 'text/html');
          response.end(html);
        });
      },
    },
  ],
});
await server.listen();

/**
 * The origin is printed only once the scene's whole module graph is compiled: its static imports, which the page's `load` event
 * waits for, and its dynamic ones (the app loads every plugin view with `import()`), which the first view on screen waits for. Left
 * to the first page, that cold compile (seconds of Vite transforms, more on a loaded runner) ran inside the first test's own
 * `goto` / `waitForSelector` budget, so the FIRST case of a file failed now and then while every later one passed. Compiled here,
 * it is counted against the caller's start-up wait, and every test's page reads modules Vite already holds.
 */
const client = server.environments.client;
const compiled = new Set<string>();
let wave = [`/@fs${entry}`];
const started = performance.now();
while (wave.length > 0) {
  const next: string[] = [];
  await Promise.all(
    wave.map(async url => {
      // A module that does not compile here fails the same way in the page, where the test reports it.
      if ((await client.transformRequest(url).catch(() => null)) === null) return;
      // What the module imports, statically or with `import()`, as the import analysis recorded it.
      const node = await client.moduleGraph.getModuleByUrl(url);
      for (const imported of node?.importedModules ?? [])
        if (!compiled.has(imported.url)) {
          compiled.add(imported.url);
          next.push(imported.url);
        }
    }),
  );
  wave = next;
}
if (process.env.FY_SCENE_WARM_LOG === '1')
  console.error(
    `scene server compiled ${String(compiled.size)} modules in ${(performance.now() - started).toFixed(0)} ms`,
  );
const address = server.httpServer?.address();
if (address === null || address === undefined || typeof address === 'string')
  throw new Error('❌ the scene server did not listen');
console.log(JSON.stringify({ origin: `http://127.0.0.1:${address.port}` }));
