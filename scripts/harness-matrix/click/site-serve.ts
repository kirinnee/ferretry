/** Serves a signed site folder (made by `click/build-site.sh`) from memory like Pages does: files by path, the app's deep links to its entry, gzip on text. */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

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
const REWRITES: readonly (readonly [string, string])[] = [
  ['/app', 'app/index.html'],
  ['/d/', 'app/index.html'],
  ['/pair', 'app/index.html'],
  ['/join', 'app/index.html'],
  ['/registry', 'app/index.html'],
  ['/shared', 'app/index.html'],
  ['/settings', 'app/index.html'],
];

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );

export const serveSiteFolder = (folder: string): { readonly port: number; readonly files: number; stop(): void } => {
  const files = new Map<string, Uint8Array>();
  for (const file of walk(folder)) {
    const path = relative(folder, file).split(sep).join('/');
    if (path !== 'BUILT-FROM-SHA') files.set(path, new Uint8Array(readFileSync(file)));
  }
  if (!files.has('index.html')) throw new Error(`${folder} holds no signed site (no index.html)`);
  const zipped = new Map<string, Uint8Array>();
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
      const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
      const headers: Record<string, string> = {
        'content-type': TYPES[extension] ?? 'application/octet-stream',
        'cache-control': 'no-cache',
      };
      let body = raw;
      if (
        (request.headers.get('accept-encoding') ?? '').includes('gzip') &&
        COMPRESSIBLE.has(extension) &&
        raw.length > 1024
      ) {
        let packed = zipped.get(path);
        if (packed === undefined) {
          packed = new Uint8Array(gzipSync(raw));
          zipped.set(path, packed);
        }
        body = packed;
        headers['content-encoding'] = 'gzip';
        headers.vary = 'accept-encoding';
      }
      return new Response(body as Uint8Array<ArrayBuffer>, { headers });
    },
  });
  return { port: server.port as number, files: files.size, stop: () => void server.stop(true) };
};
