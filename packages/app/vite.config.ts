/**
 * The app's production bundle and dev server. Copied from today's PWA `vite.config.ts`, narrowed to the shell: the
 * speech workers belong to the plugin that uses them (Voice) and come with its app half. Leaflet's and the markdown
 * decoder's Trusted Types transforms (`scripts/trusted-types-plugins.ts`) and the fy-render sandbox shell and library
 * bundles (`scripts/build-fy-render-libs.ts`, run before every dev server and build) serve Conversation's blocks.
 *
 * `outDir`, `assetsDir` and `base` are the Pages deployment's contract: `public/_headers` gives `/assets/*` an
 * immutable year, the landing page owns `/` and the app document is `/app/`, and every chunk stays root-absolute so
 * the app loads on daemon-qualified deep links (`/d/<daemon>/...`).
 *
 * NO DEV PROXY: the app has no default daemon. Pairing supplies each daemon at run time and every byte to it rides a
 * sealed session (§9.6); a proxy would reintroduce the single-origin coupling pairing removed.
 */
import autoprefixer from 'autoprefixer';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tailwindcss from 'tailwindcss';
import { defineConfig } from 'vite';
import tailwindConfig from './tailwind.config.ts';
import { getStartedPagePlugin } from './scripts/get-started-page.ts';
import { textScalePostcss } from './scripts/text-scale-postcss.ts';
import { prefetchViewChunks } from './scripts/prefetch-view-chunks.ts';
import { entityDecoderTrustedTypes, leafletTrustedTypes } from './scripts/trusted-types-plugins.ts';
import { HOSTED_RELAY_DIRECTORY_ORIGIN } from '../plugins/connections/contract/hosted-directory.ts';
import { durianBuild } from '../plugins/conversation/app/vite-durian.ts';
import { voiceBuild } from '../plugins/voice/app/vite-voice.ts';

/** The release version this app is built from (`release.json`, §10.6), stamped into the HTML. */
const release = JSON.parse(readFileSync(fileURLToPath(new URL('../../release.json', import.meta.url)), 'utf8')) as {
  readonly version: string;
};

/**
 * THE RELAY DIRECTORY ORIGIN this bundle discovers the hosted rendezvous from (R580), copied from today's PWA build:
 * Connections' shared `HOSTED_RELAY_DIRECTORY_ORIGIN`, overridden by `FY_RELAY_DIRECTORY_ORIGIN` exactly as the daemon
 * honours it, so both ends of a session read the same advertisement. A blank value is not an override; `off` (CI)
 * is an origin that parses as nothing, so discovery fails closed to direct-only.
 */
const overriddenDirectory = process.env.FY_RELAY_DIRECTORY_ORIGIN?.trim() ?? '';

/**
 * THE HOSTED APP'S ORIGIN this bundle links to, from the one script every build route asks
 * (`scripts/ci/hosted-app-origin.sh`, switched by `FY_HOSTED_APP_ORIGIN`): the production address unless a build
 * names another (the 5.0 preview). The daemon compile sets the same define from the same script, so a pairing link,
 * a catalog and a share link point at one app on both ends. Plugin code reads it through the kernel's
 * `hosted-app` module, the only place the address is spelled.
 */
const hostedAppOrigin = (() => {
  const script = fileURLToPath(new URL('../../scripts/ci/hosted-app-origin.sh', import.meta.url));
  const result = spawnSync(script, [], { encoding: 'utf8' });
  // A script that could not start (not executable, no bash) has an `error` and a null stderr: say so, never throw a
  // TypeError from `.trim()`.
  if (result.error !== undefined)
    throw new Error(`scripts/ci/hosted-app-origin.sh could not run: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`scripts/ci/hosted-app-origin.sh failed: ${(result.stderr ?? '').trim()}`);
  return (result.stdout ?? '').trim();
})();

/**
 * WHETHER THIS BUNDLE IS A TRY APP (one per pull request, `pwa-pages-try.yaml`): the same script answers, from
 * `FY_TRY_INSTANCE=1` on a test origin (a try origin or the 5.0 preview). It shows the red test-instance banner and the app asks no passkey (`passkeysSkipped`); nothing else in the app reads it.
 */
const tryInstance = (() => {
  const script = fileURLToPath(new URL('../../scripts/ci/hosted-app-origin.sh', import.meta.url));
  const result = spawnSync(script, ['--try-instance'], { encoding: 'utf8' });
  if (result.error !== undefined)
    throw new Error(`scripts/ci/hosted-app-origin.sh could not run: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`scripts/ci/hosted-app-origin.sh failed: ${(result.stderr ?? '').trim()}`);
  return (result.stdout ?? '').trim() === 'true';
})();

/**
 * THIS BUILD'S STAMP (the commit's unix time), from the one script every build route asks (`scripts/ci/build-time.sh`).
 * The daemon compile sets the same define from the same script, so the app and a daemon built from one commit say one
 * number (`@ferretry/kernel/contract` `BUILD_TIME`).
 */
const buildTime = (() => {
  const script = fileURLToPath(new URL('../../scripts/ci/build-time.sh', import.meta.url));
  const result = spawnSync(script, [], { encoding: 'utf8' });
  if (result.error !== undefined) throw new Error(`scripts/ci/build-time.sh could not run: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`scripts/ci/build-time.sh failed: ${(result.stderr ?? '').trim()}`);
  return Number((result.stdout ?? '').trim());
})();

/**
 * THE NEWEST RELEASE NOTES, stamped in at build time for Updates' "What's new" (`plugins/updates/app/lib/changelog.ts`).
 * The repository's `Changelog.md` is part of every checkout; only the first `RECENT_RELEASES` sections ship, so the
 * bundle carries a screenful of history and not four hundred releases. The app never fetches these at run time.
 */
const RECENT_RELEASES = 40;
const recentChangelog = readFileSync(fileURLToPath(new URL('../../Changelog.md', import.meta.url)), 'utf8')
  .split(/^(?=## )/mu)
  .filter(section => section.startsWith('## '))
  .slice(0, RECENT_RELEASES)
  .join('');

export default defineConfig({
  define: {
    __FY_BUILD_TIME__: JSON.stringify(buildTime),
    __FY_CHANGELOG__: JSON.stringify(recentChangelog),
    __FY_HOSTED_APP_ORIGIN__: JSON.stringify(hostedAppOrigin),
    __FY_TRY_INSTANCE__: JSON.stringify(tryInstance),
    __FY_RELAY_DIRECTORY__: JSON.stringify(
      overriddenDirectory === '' ? HOSTED_RELAY_DIRECTORY_ORIGIN : overriddenDirectory,
    ),
  },
  plugins: [
    // Durian Hypermedia's source build, its stylesheet and one chart.js / dompurify (plugins/conversation/app/vite-durian.ts).
    durianBuild.plugin,
    durianBuild.devWorkerUrlPlugin,
    leafletTrustedTypes,
    entityDecoderTrustedTypes,
    {
      name: 'fy-release-version',
      transformIndexHtml: {
        order: 'pre',
        handler: html => html.replaceAll('%FY_RELEASE_VERSION%', release.version),
      },
    },
    getStartedPagePlugin({ version: release.version }),
    prefetchViewChunks(),
  ],
  // POSTCSS IS CONFIGURED HERE, not in a sibling `postcss.config.js` (as today): the Tailwind config is a TypeScript
  // module, so the plugin and `tailwind.config.ts` cannot drift. The text scale runs AFTER Tailwind so its utilities
  // are covered by the one rule (`scripts/text-scale-postcss.ts`).
  css: {
    postcss: {
      plugins: [tailwindcss(tailwindConfig), textScalePostcss(), autoprefixer()],
    },
  },
  base: '/',
  // ON-DEVICE DICTATION's workers and their resolutions belong to Voice (`plugins/voice/app/vite-voice.ts`): module
  // workers (the sherpa and Google speech workers) and the sherpa loader/binary aliases.
  // Conversation's DURIAN WORKER (`plugins/conversation/app/hypermedia/durian-worker.ts`) is built by the same worker build,
  // so it needs Durian's source resolution (`vite-durian.ts`): workers are bundled apart from the page, with their own plugins.
  worker: {
    ...voiceBuild.worker,
    plugins: () => [...voiceBuild.worker.plugins(), durianBuild.plugin, durianBuild.workerPlugin],
  },
  resolve: { alias: voiceBuild.alias },
  // Dev workers share the dependency optimizer with the page. Vite's worker.plugins is a production build hook;
  // the optimizer must also choose the decoder's table build before micromark is bundled into a shared dev chunk.
  optimizeDeps: {
    // These pure worker entrypoints re-export a few values from contract barrels. Bundling them also drops the
    // barrels' unused host-only modules; unbundled dev ESM eagerly evaluates every re-export (including node:crypto).
    include: ['@ferretry/app/fy-render', '@ferretry/app/references/grammar'],
    rolldownOptions: { plugins: [durianBuild.workerPlugin] },
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    // A stale chunk left behind by an earlier build would be served as immutable.
    emptyOutDir: true,
    // Private class fields and logical assignment are ES2022; the floor the app already requires.
    target: 'es2022',
    // The deployment publishes exactly `dist/`; maps would publish readable source for nobody's benefit.
    sourcemap: false,
    rollupOptions: {
      input: {
        landing: fileURLToPath(new URL('./index.html', import.meta.url)),
        app: fileURLToPath(new URL('./app/index.html', import.meta.url)),
      },
      output: {
        // zod's JIT setting is a chunk of its own, so the entry imports it BEFORE every chunk that builds a schema
        // (`src/security/zod-jitless.ts`, r12 H8): left in the entry's own chunk it ran after them, and the policy
        // reported zod's `new Function('')` probe. `tests/integration/zod-first-entry.visual.test.ts` holds it.
        manualChunks: id => (id.endsWith('/src/security/zod-jitless.ts') ? 'zod-jitless' : undefined),
      },
    },
  },
  server: {
    port: 5173,
    // A daemon's paired origin includes the port, so a server that slid to 5174 looks like an unpaired one.
    strictPort: true,
  },
});
