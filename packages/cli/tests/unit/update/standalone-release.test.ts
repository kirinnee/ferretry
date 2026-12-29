import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StandaloneRelease } from '../../../src/adapters/update/standalone-release.ts';
import { DAEMON_RELEASE_KEYS } from '@ferretry/plugin-updates/contract';
import { signedReleaseMessage } from '../../../src/lib/update/release-files.ts';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const ALL = ['checksums.txt', 'checksums.txt.sig', 'fy_linux_amd64.tar.gz'];
const STILL =
  'fy_linux_amd64.tar.gz does not match its signed checksum, also after 3 downloads. A new version may still be going up: try again in a few minutes. Nothing was changed.';
/** The right key's name over a signature of something else: what an old signature beside a new list looks like. */
const otherSignature = async (files: ReadonlyMap<string, Uint8Array | string>): Promise<string> =>
  `${String(files.get('checksums.txt.sig')).split('.')[0]}.${b64(new Uint8Array(64).buffer)}\n`;
const b64 = (bytes: ArrayBuffer) => Buffer.from(bytes).toString('base64url');
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'fy-update-unit-'));
  dirs.push(dir);
  await writeFile(join(dir, 'fyd'), 'old daemon');
  await writeFile(join(dir, 'fy'), 'old shell');
  const archive = new TextEncoder().encode('fake archive decoded only by the fake tar');
  const sha = new Bun.CryptoHasher('sha256').update(archive).digest('hex');
  const checksums = new TextEncoder().encode(`${sha}  fy_linux_amd64.tar.gz\n`);
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const publicKey = await crypto.subtle.exportKey('spki', pair.publicKey);
  const signature = `${b64(await crypto.subtle.digest('SHA-256', publicKey))}.${b64(await crypto.subtle.sign('Ed25519', pair.privateKey, signedReleaseMessage(checksums)))}\n`;
  const files = new Map<string, Uint8Array | string>([
    ['checksums.txt', checksums],
    ['checksums.txt.sig', signature],
    ['fy_linux_amd64.tar.gz', archive],
  ]);
  const ran: string[][] = [];
  /** What was downloaded and how long it waited, in order; `before` changes what stands at the address. */
  const did: (string | number)[] = [];
  const at = { before: (_download: number): void => {} };
  const subject = (keys = [b64(publicKey)], alongside: readonly string[] = []) =>
    new StandaloneRelease({
      clientName: 'fy',
      platform: 'linux',
      arch: 'x64',
      binaries: ['fy', 'fyd'],
      alongside,
      keys,
      pause: async ms => {
        did.push(ms);
      },
      fetcher: async url => {
        const name = url.split('/').at(-1) ?? '';
        did.push(name);
        at.before(did.filter(one => typeof one === 'string').length);
        return new Response(files.get(name) as BodyInit);
      },
      run: async argv => {
        ran.push([...argv]);
        expect(argv.slice(0, 2)).toEqual(['tar', '-xzf']);
        const scratch = argv.at(-1) as string;
        await writeFile(join(scratch, 'fy'), 'new shell');
        await writeFile(join(scratch, 'fyd'), 'new daemon');
        await writeFile(join(scratch, 'fyw'), 'new worker');
        await writeFile(join(scratch, 'fyd-browser-worker'), 'new browser program');
        return { code: 0, stdout: '', stderr: '' };
      },
    });
  return { dir, files, ran, did, at, subject };
}

test('the copied real adapter verifies, stages, swaps and rolls back in a temporary install', async () => {
  const f = await fixture();
  const adapter = f.subject();
  const staged = await adapter.stage('5.0.1', f.dir);
  expect('refused' in staged).toBe(false);
  if ('refused' in staged) throw new Error(staged.refused);
  expect(await readFile(join(f.dir, 'fyd'), 'utf8')).toBe('old daemon');
  await adapter.swap(staged);
  expect(await readFile(join(f.dir, 'fyd'), 'utf8')).toBe('new daemon');
  await adapter.rollback(f.dir);
  await adapter.completeRecovery(f.dir);
  expect(await readFile(join(f.dir, 'fyd'), 'utf8')).toBe('old daemon');
  expect((await readdir(f.dir)).some(name => name.startsWith('.update-'))).toBe(false);
});

test('signature verification precedes checksum verification and unpacking', async () => {
  const f = await fixture();
  f.files.set('checksums.txt', 'changed checksums');
  f.files.set('fy_linux_amd64.tar.gz', 'also changed archive');
  const result = await f.subject().stage('5.0.1', f.dir);
  expect(result).toMatchObject({ refused: expect.stringContaining('signature that does not match') });
  expect(f.ran).toEqual([]);
  expect(await readFile(join(f.dir, 'fyd'), 'utf8')).toBe('old daemon');
});

test('with the shipped release key, a release signed by another key is refused, also when it claims to be ours', async () => {
  const f = await fixture();
  // Signed by a stranger's key, under the stranger's own name.
  expect(await f.subject([...DAEMON_RELEASE_KEYS]).stage('5.0.1', f.dir)).toMatchObject({
    refused: expect.stringContaining('is signed by a key this fy does not trust'),
  });
  // The same signature, now naming the shipped key.
  const shipped = Buffer.from(DAEMON_RELEASE_KEYS[0] ?? '', 'base64url');
  const stolen = String(f.files.get('checksums.txt.sig')).split('.')[1];
  f.files.set('checksums.txt.sig', `${b64(await crypto.subtle.digest('SHA-256', shipped))}.${stolen}`);
  expect(await f.subject([...DAEMON_RELEASE_KEYS]).stage('5.0.1', f.dir)).toMatchObject({
    refused: expect.stringContaining('signature that does not match'),
  });
  expect(f.ran).toEqual([]);
  expect(await readFile(join(f.dir, 'fyd'), 'utf8')).toBe('old daemon');
});

test('a trusted signature still requires the archive to match the signed checksum', async () => {
  const f = await fixture();
  f.files.set('fy_linux_amd64.tar.gz', 'changed archive');
  expect(await f.subject().stage('5.0.1', f.dir)).toMatchObject({
    refused: STILL,
  });
  expect(f.ran).toEqual([]);
  expect(f.did).toEqual([...ALL, 20_000, ...ALL, 60_000, ...ALL]);
  expect(await readFile(join(f.dir, 'fyd'), 'utf8')).toBe('old daemon');
});

test('files that do not belong together are ALL downloaded again, and the right ones are staged once', async () => {
  for (const name of ALL) {
    const f = await fixture();
    const right = f.files.get(name);
    // An old checksum list or signature is no signature of the other; an old archive is not the one the list names.
    f.files.set(name, name === 'checksums.txt.sig' ? await otherSignature(f.files) : 'of the version before');
    f.at.before = download => {
      if (download === 4) f.files.set(name, right ?? '');
    };
    const staged = await f.subject().stage('5.0.1', f.dir);
    if ('refused' in staged) throw new Error(`${name}: ${staged.refused}`);
    expect(f.did).toEqual([...ALL, 20_000, ...ALL]);
    expect(f.ran).toHaveLength(1);
  }
});

test('a line that breaks is said as that, and a key that is not trusted is not asked twice', async () => {
  const f = await fixture();
  f.files.set('fy_linux_amd64.tar.gz', 'changed archive');
  f.at.before = download => {
    if (download === 5) throw new Error('offline');
  };
  expect(await f.subject().stage('5.0.1', f.dir)).toMatchObject({
    refused: expect.stringMatching(/^could not download .*checksums\.txt\.sig; nothing changed$/u),
  });
  expect(f.did).toEqual([...ALL, 20_000, ...ALL.slice(0, 2)]);
  const stranger = await fixture();
  expect(await stranger.subject([...DAEMON_RELEASE_KEYS]).stage('5.0.1', stranger.dir)).toHaveProperty('refused');
  expect(stranger.did).toEqual(ALL);
});

test('no trusted signing keys refuses before downloading or changing the install', async () => {
  const f = await fixture();
  expect(await f.subject([]).stage('5.0.1', f.dir)).toMatchObject({
    refused: expect.stringContaining('no release-signing key'),
  });
  expect(f.ran).toEqual([]);
  expect((await readdir(f.dir)).sort()).toEqual(['.update.lock', 'fy', 'fyd']);
});

test('a worker installed beside fy is swapped and rolled back with it, and an update never puts one where there was none', async () => {
  const f = await fixture();
  await writeFile(join(f.dir, 'fyw'), 'old worker');
  const adapter = f.subject(undefined, ['fyw', 'fyd-browser-worker']);
  const staged = await adapter.stage('5.0.1', f.dir);
  if ('refused' in staged) throw new Error(staged.refused);
  expect([...staged.names].sort()).toEqual(['fy', 'fyd', 'fyw']);
  expect(await readFile(join(f.dir, 'fyw'), 'utf8')).toBe('old worker');
  await adapter.swap(staged);
  expect(await readFile(join(f.dir, 'fyw'), 'utf8')).toBe('new worker');
  expect(await readFile(join(f.dir, 'fyw.previous'), 'utf8')).toBe('old worker');
  expect((await readdir(f.dir)).includes('fyd-browser-worker')).toBe(false);
  await adapter.rollback(f.dir);
  await adapter.completeRecovery(f.dir);
  expect(await readFile(join(f.dir, 'fyw'), 'utf8')).toBe('old worker');
  expect((await readdir(f.dir)).sort()).toEqual(['.update.lock', 'fy', 'fyd', 'fyw']);
});

test('the signature and checksum are checked before a worker is staged', async () => {
  const f = await fixture();
  await writeFile(join(f.dir, 'fyw'), 'old worker');
  f.files.set('fy_linux_amd64.tar.gz', 'changed archive');
  expect(await f.subject(undefined, ['fyw']).stage('5.0.1', f.dir)).toMatchObject({
    refused: STILL,
  });
  expect((await readdir(f.dir)).sort()).toEqual(['.update.lock', 'fy', 'fyd', 'fyw']);
});
