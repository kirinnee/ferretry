import { afterAll, describe, expect, test } from 'bun:test';
import { createHash, generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = join(import.meta.dir, 'check-served-app.sh');
const scratch: string[] = [];
const servers: Array<ReturnType<typeof Bun.serve>> = [];
afterAll(() => {
  for (const server of servers) void server.stop(true);
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

const b64url = (bytes: Buffer): string => bytes.toString('base64url');
const sha256 = (text: string): string => b64url(createHash('sha256').update(text).digest());

const FILES: Record<string, string> = {
  'index.html': '<!doctype html><html><body>Ferretry</body></html>\n',
  'sw.verified.js': 'console.log("worker");\n',
  'assets/app.js': 'export const x = 1;\n',
};

/** A signed release served by a small local server; `tamper` changes what one path serves, as a zone in front might. */
function serve(
  options: {
    readonly tamper?: Record<string, string>;
    readonly keys?: { readonly publicKey: KeyObject; readonly privateKey: KeyObject };
  } = {},
) {
  const keys = options.keys ?? generateKeyPairSync('ed25519');
  const manifest = JSON.stringify({
    version: '5.0.0',
    commit: 'a'.repeat(40),
    sequence: 1,
    createdAt: '2026-12-23T00:00:00.000Z',
    worker: 'sw.verified.js',
    files: Object.fromEntries(Object.entries(FILES).map(([path, text]) => [path, sha256(text)])),
  });
  const fingerprint = b64url(
    createHash('sha256')
      .update(keys.publicKey.export({ type: 'spki', format: 'der' }))
      .digest(),
  );
  const signature = `${fingerprint}.${b64url(sign(null, Buffer.from(manifest), keys.privateKey))}`;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: request => {
      const path = new URL(request.url).pathname.slice(1);
      if (path === 'release-manifest.json') return new Response(manifest);
      if (path === 'release-manifest.sig') return new Response(signature);
      const text = options.tamper?.[path] ?? FILES[path];
      return text === undefined ? new Response('no', { status: 404 }) : new Response(text);
    },
  });
  servers.push(server);
  const directory = mkdtempSync(join(tmpdir(), 'check-served-app-'));
  scratch.push(directory);
  const keyFile = join(directory, 'key.pub');
  writeFileSync(keyFile, keys.publicKey.export({ type: 'spki', format: 'pem' }));
  return { origin: `http://127.0.0.1:${server.port}`, keyFile };
}

/** Async on purpose: the test's own server shares this process, and a blocking spawn would starve it. */
async function check(origin: string, keyFile: string) {
  const child = Bun.spawn(['bash', script, origin, '--key', keyFile], {
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { status, out, err };
}

describe('scripts/ci/check-served-app.sh', () => {
  test('an address that serves the signed bytes is green and says how many files', async () => {
    const { origin, keyFile } = serve();
    const result = await check(origin, keyFile);
    expect(result.err).toBe('');
    expect(result.status).toBe(0);
    expect(result.out).toContain('3 files, every byte as signed');
  });

  test('ONE changed byte in the HTML is red, names the file and says a Cloudflare helper may have changed it', async () => {
    const { origin, keyFile } = serve({
      tamper: { 'index.html': FILES['index.html']!.replace('Ferretry', 'Ferretrz') },
    });
    const result = await check(origin, keyFile);
    expect(result.status).toBe(1);
    expect(result.err).toContain('/index.html is not the signed file');
    expect(result.err).toContain('Email Address Obfuscation');
    expect(result.err).not.toContain('/sw.verified.js is not the signed file');
  });

  test('every wrong file is named, not just the first', async () => {
    const { origin, keyFile } = serve({ tamper: { 'index.html': 'x', 'assets/app.js': 'y' } });
    const result = await check(origin, keyFile);
    expect(result.status).toBe(1);
    expect(result.err).toContain('/index.html is not the signed file');
    expect(result.err).toContain('/assets/app.js is not the signed file');
  });

  test('a list signed by another key is refused before any file is read', async () => {
    const { origin } = serve();
    const other = generateKeyPairSync('ed25519');
    const directory = mkdtempSync(join(tmpdir(), 'check-served-app-key-'));
    scratch.push(directory);
    const keyFile = join(directory, 'other.pub');
    writeFileSync(keyFile, other.publicKey.export({ type: 'spki', format: 'pem' }));
    const result = await check(origin, keyFile);
    expect(result.status).toBe(1);
    expect(result.err).toContain('is not signed by the key');
  });

  test('an origin with a path, or plain http on a public name, is refused', async () => {
    const { keyFile } = serve();
    for (const bad of ['https://example.test/path', 'http://example.test', 'example.test'])
      expect((await check(bad, keyFile)).status).toBe(1);
  });
});
