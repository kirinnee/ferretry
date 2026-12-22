/**
 * Serves ONE real-app scene over Vite's dev server, for a visual test that needs the app's REAL module graph (every shipped
 * plugin's app half, which loads its views with Vite's dynamic-import variables: `import(\`./views/${name}.tsx\`)` — a
 * bundle `build-scene.ts` makes through `Bun.build` leaves those as unresolved URLs). Run as a child process, never in the test
 * runner (the same reason `build-scene.ts` is one); it prints ONE JSON line, `{"origin":"http://127.0.0.1:<port>"}`, when it
 * listens, and serves until it is killed.
 *
 *   bun --smol serve-scene.ts [--entry <absolute path of a scene's module>]
 *
 * ONE SERVER FOR EVERY SCENE OF A TEST PROCESS (`scene-server.ts` is the parent half). A scene is added by writing one JSON line,
 * `{"entry":"<absolute path>"}`, to this child's stdin; it answers with one line, `{"entry":…,"origin":…}`, once that entry's
 * module graph is compiled. Each entry gets its OWN origin (a port of its own on the SAME Vite instance, so the app's URLs are
 * unchanged) and the page served there loads that entry. One module graph, one transform cache and one process: the app's shared
 * modules compile once for every scene instead of once per file, and memory stays about one server's. `--entry` is the same as
 * writing that line at start (the answer is then the first line, as it always was).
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
import { createServer as createHttpServer } from 'node:http';
import { resolve } from 'node:path';
import { createServer } from 'vite';

if (!process.execArgv.includes('--smol'))
  throw new Error('❌ start the scene server as `bun --smol serve-scene.ts` (see the header: it is a memory budget)');

const entryAt = Bun.argv.indexOf('--entry');
const firstEntry = entryAt === -1 ? undefined : Bun.argv[entryAt + 1];

const packageRoot = resolve(import.meta.dir, '../../..');
const workspace = resolve(packageRoot, '../..');

const pageFor = (entry: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content"><meta name="color-scheme" content="light dark"><title>Ferretry</title></head><body><div id="root"></div><script type="module" src="/@fs${entry}"></script></body></html>`;
/** The entry each origin's port draws. */
const entryOfPort = new Map<number, string>();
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
          const entry = entryOfPort.get(request.socket.localPort ?? 0);
          if (entry === undefined || !PAGE.test(request.url ?? '')) return next();
          response.setHeader('content-type', 'text/html');
          response.end(pageFor(entry));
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
/** Modules compiled so far, for every entry: a module the app shares between scenes is transformed once, not once per scene. */
const compiled = new Set<string>();
const warm = async (entry: string): Promise<void> => {
  let wave = [`/@fs${entry}`];
  const started = performance.now();
  const before = compiled.size;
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
      `scene server compiled ${String(compiled.size - before)} new modules for ${entry} in ${(performance.now() - started).toFixed(0)} ms (${String(compiled.size)} held, ${String(Math.round(process.memoryUsage().rss / 1_048_576))} MB RSS)`,
    );
};

const origins = new Map<string, Promise<string>>();
/** An origin of its own for `entry` on this one Vite instance, answered once the entry's module graph is compiled. */
const addEntry = (entry: string): Promise<string> => {
  if (!entry.startsWith(`${workspace}/`))
    return Promise.reject(new Error(`the scene entry is outside the workspace: ${entry}`));
  const known = origins.get(entry);
  if (known !== undefined) return known;
  const added = (async () => {
    const listener = createHttpServer(server.middlewares);
    await new Promise<void>(done => listener.listen(0, '127.0.0.1', done));
    const address = listener.address();
    if (address === null || typeof address === 'string') throw new Error('❌ the scene server did not listen');
    entryOfPort.set(address.port, entry);
    await warm(entry);
    return `http://127.0.0.1:${address.port}`;
  })();
  origins.set(entry, added);
  return added;
};

const say = (value: unknown): void => {
  console.log(JSON.stringify(value));
};
if (firstEntry !== undefined) say({ entry: firstEntry, origin: await addEntry(firstEntry) });

// Scenes asked for while running: one JSON line each, answered in one JSON line.
const decoder = new TextDecoder();
let pending = '';
for await (const chunk of Bun.stdin.stream()) {
  pending += decoder.decode(chunk, { stream: true });
  for (let end = pending.indexOf('\n'); end !== -1; end = pending.indexOf('\n')) {
    const line = pending.slice(0, end).trim();
    pending = pending.slice(end + 1);
    if (line === '') continue;
    const { entry } = JSON.parse(line) as { entry: string };
    addEntry(entry).then(
      origin => say({ entry, origin }),
      (error: unknown) => say({ entry, error: String(error) }),
    );
  }
}
// The parent is gone (however it ended): nobody can ask for a scene again. A server started with `--entry` serves until killed.
if (firstEntry === undefined) process.exit(0);
