import { afterAll, describe, expect, test } from 'bun:test';
import { createHash, generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
async function check(
  origin: string,
  keyFile: string,
  extra: readonly string[] = [],
  path = process.env.PATH ?? '/usr/bin:/bin',
) {
  const child = Bun.spawn(['bash', script, origin, '--key', keyFile, ...extra], {
    env: { PATH: path },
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

  describe('--commit: the signed list names exactly the deployed commit', () => {
    test('the commit the list names passes; another one fails and names both', async () => {
      const { origin, keyFile } = serve();
      const same = await check(origin, keyFile, ['--commit', 'a'.repeat(40)]);
      expect(same.err).toBe('');
      expect(same.status).toBe(0);
      const other = await check(origin, keyFile, ['--commit', 'b'.repeat(40)]);
      expect(other.status).toBe(1);
      expect(other.err).toContain('b'.repeat(40));
      expect(other.err).toContain('a'.repeat(40));
    });

    test('a commit that is not a full sha is refused; no --commit (the nightly run) checks the files alone', async () => {
      const { origin, keyFile } = serve();
      for (const bad of ['abc', 'A'.repeat(40), ''])
        expect((await check(origin, keyFile, ['--commit', bad])).status).toBe(1);
      expect((await check(origin, keyFile)).status).toBe(0);
    });
  });

  describe('reading the list of files', () => {
    /** A directory first on PATH with a jq that misbehaves for the one call that lists the files, and is the real jq otherwise. */
    function withJq(behaviour: string): string {
      const directory = mkdtempSync(join(tmpdir(), 'check-served-app-jq-'));
      scratch.push(directory);
      const real = Bun.which('jq');
      if (real === null) throw new Error('jq is needed');
      const wrapper = join(directory, 'jq');
      writeFileSync(wrapper, `#!/bin/bash\ncase "$*" in *to_entries*) ${behaviour} ;; esac\nexec ${real} "$@"\n`);
      chmodSync(wrapper, 0o755);
      return `${directory}:${process.env.PATH ?? '/usr/bin:/bin'}`;
    }

    test('a jq that fails while listing the files is RED, never a green run over no files', async () => {
      const { origin, keyFile } = serve();
      const result = await check(origin, keyFile, [], withJq('exit 3'));
      expect(result.status).toBe(1);
      expect(result.out).not.toContain('serves the signed release');
    });

    test('a list that yields no lines is RED', async () => {
      const { origin, keyFile } = serve();
      const result = await check(origin, keyFile, [], withJq('exit 0'));
      expect(result.status).toBe(1);
      expect(result.out).not.toContain('serves the signed release');
    });

    test('a listing that ends well but is one complete line short is RED: the count comes from the signed list', async () => {
      const { origin, keyFile } = serve();
      const result = await check(origin, keyFile, [], withJq(`${Bun.which('jq')} "$@" | head -n -1; exit 0`));
      expect(result.status).toBe(1);
      expect(result.err).toContain('compared 2 files but the signed list names 3');
    });

    test('fewer files compared than the list names is RED: a last entry the loop cannot read is not skipped silently', async () => {
      const { origin, keyFile } = serve();
      // the real listing, but the last line has no newline: a plain `read` loop would stop one short
      const result = await check(origin, keyFile, [], withJq(`${Bun.which('jq')} "$@" | head -c -1; exit 0`));
      expect(result.status).toBe(1);
      expect(result.err).toContain('compared 2 files but the signed list names 3');
    });
  });

  test('an origin with a path, or plain http on a public name, is refused', async () => {
    const { keyFile } = serve();
    for (const bad of ['https://example.test/path', 'http://example.test', 'example.test'])
      expect((await check(bad, keyFile)).status).toBe(1);
  });
});
