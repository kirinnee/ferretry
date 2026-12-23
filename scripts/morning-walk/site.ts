/**
 * THE SITE THE PHONE LOADS: the REAL app, built by `vite build` exactly as `bun run build` does, then listed and signed by
 * the real release script with a throwaway key (`support/browser/signed-release.ts`) and served from memory like Pages
 * serves it: the signed files by path, the app's own `_redirects` for deep links, and gzip on the text a CDN compresses.
 *
 * The build and the signing run in CHILD PROCESSES, never in the test runner (see `signed-release.ts`).
 */
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { releaseKey, run, signedRelease } from '../../packages/app/tests/support/browser/signed-release.ts';

const packageRoot = resolve(import.meta.dir, '../../packages/app');

const TYPES: Readonly<Record<string, string>> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json',
  webmanifest: 'application/manifest+json',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  ico: 'image/x-icon',
  woff2: 'font/woff2',
  wasm: 'application/wasm',
  txt: 'text/plain; charset=utf-8',
  map: 'application/json',
};
const COMPRESSIBLE = new Set(['html', 'js', 'mjs', 'css', 'json', 'webmanifest', 'svg', 'txt', 'map']);
const extensionOf = (path: string): string => path.slice(path.lastIndexOf('.') + 1).toLowerCase();

export interface BuiltSite {
  readonly key: Awaited<ReturnType<typeof releaseKey>>;
  /** Every file the signed release lists plus the worker and the list itself, path → bytes. */
  readonly files: ReadonlyMap<string, Uint8Array>;
  /** The total bytes of the files the browser downloads on a first visit is not known here; this is the release's size. */
  readonly releaseBytes: number;
  /** The throwaway key's directory, for the caller to delete with the work folder. */
  readonly work: string;
}

/** `vite build` of the app into `<work>/dist` (or the folder `FY_BAD_NETWORK_DIST` names), signed as release 1. */
export const buildSite = async (
  relayDirectory = 'off',
  cacheDir?: string,
  again?: { readonly key: Awaited<ReturnType<typeof releaseKey>>; readonly sequence: number; readonly commit: string },
): Promise<BuiltSite> => {
  const work = await mkdtemp(join(tmpdir(), 'fy-bad-network-'));
  // A finished build for this sha is reused (cacheDir/index.html); otherwise it is built into cacheDir so the next run reuses it.
  let dist =
    process.env.FY_BAD_NETWORK_DIST ??
    (cacheDir !== undefined && (await Bun.file(join(cacheDir, 'index.html')).exists()) ? cacheDir : '');
  if (dist === '') {
    dist = cacheDir ?? join(work, 'dist');
    run(['bun', 'run', 'build:fy-render-shell']);
    // The relay directory is OFF, as in CI: the page must never look for a hosted relay (unless a test serves its own).
    const build = Bun.spawnSync(['bunx', 'vite', 'build', '--outDir', dist, '--emptyOutDir'], {
      cwd: packageRoot,
      // NODE_ENV=production: the shipped build, whatever shell it runs from (a development bundle never registers the worker).
      env: { ...process.env, NODE_ENV: 'production', FY_RELAY_DIRECTORY_ORIGIN: relayDirectory },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (build.exitCode !== 0)
      throw new Error(`vite build failed:\n${build.stdout.toString()}\n${build.stderr.toString()}`);
  }
  const source = new Map<string, Uint8Array>();
  for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = relative(dist, join(entry.parentPath, entry.name)).split(sep).join('/');
    // The signer writes its own list, worker and unsigned marker.
    if (['release-manifest.json', 'release-manifest.sig', 'sw.verified.js'].includes(path)) continue;
    source.set(path, new Uint8Array(await readFile(join(dist, path))));
  }
  const key = again?.key ?? (await releaseKey(work, 'trusted'));
  const files = await signedRelease({
    directory: work,
    name: 'site',
    files: source,
    identity: { commit: again?.commit ?? 'b4d0001', sequence: again?.sequence ?? 1 },
    key,
  });
  let releaseBytes = 0;
  for (const bytes of files.values()) releaseBytes += bytes.length;
  return { files, releaseBytes, work, key };
};

/** The app's `_redirects`, as Pages applies them to a request no file answers. */
const REWRITES: readonly (readonly [prefix: string, to: string])[] = [
  ['/app', 'app/index.html'],
  ['/d/', 'app/index.html'],
  ['/pair', 'app/index.html'],
  ['/join', 'app/index.html'],
  ['/registry', 'app/index.html'],
  ['/shared', 'app/index.html'],
  ['/settings', 'app/index.html'],
];

/** One response the site gave, as the rig counts it. */
export interface SiteHit {
  readonly path: string;
  readonly bytes: number;
}

/** Serves `files` on a loopback ephemeral port; the origin a shaper puts a link in front of. */
export const serveSite = (first: ReadonlyMap<string, Uint8Array>) => {
  let files = first;
  const zipped = new Map<string, Uint8Array>();
  const hits: SiteHit[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const { pathname } = new URL(request.url);
      let path = pathname === '/' ? 'index.html' : pathname.slice(1);
      if (path.endsWith('/')) path += 'index.html';
      if (!files.has(path)) {
        const rewrite = REWRITES.find(
          ([prefix]) =>
            pathname === prefix ||
            pathname.startsWith(`${prefix}/`) ||
            (prefix.endsWith('/') && pathname.startsWith(prefix)),
        );
        path = rewrite?.[1] ?? 'index.html';
      }
      const raw = files.get(path);
      if (raw === undefined) return new Response('not found', { status: 404 });
      const extension = extensionOf(path);
      const headers: Record<string, string> = {
        'content-type': TYPES[extension] ?? 'application/octet-stream',
        'cache-control': 'no-cache',
      };
      let body = raw;
      const accepts = (request.headers.get('accept-encoding') ?? '').includes('gzip');
      if (accepts && COMPRESSIBLE.has(extension) && raw.length > 1024) {
        let packed = zipped.get(path);
        if (packed === undefined) {
          packed = new Uint8Array(gzipSync(raw));
          zipped.set(path, packed);
        }
        body = packed;
        headers['content-encoding'] = 'gzip';
        headers.vary = 'accept-encoding';
      }
      hits.push({ path: pathname, bytes: body.length });
      return new Response(body as Uint8Array<ArrayBuffer>, { headers });
    },
  });
  return {
    port: server.port as number,
    hits: (): readonly SiteHit[] => [...hits],
    /** The app's next release replaces the served files under every open page (an update on the site). */
    replace: (next: ReadonlyMap<string, Uint8Array>): void => {
      files = next;
      zipped.clear();
    },
    resetHits: (): void => {
      hits.length = 0;
    },
    stop: async (): Promise<void> => {
      await server.stop(true);
    },
  };
};
