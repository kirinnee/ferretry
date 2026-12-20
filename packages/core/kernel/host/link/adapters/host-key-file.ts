/**
 * THE HOST KEY AT REST (docs/security.md, declared GAP): an Ed25519 key in a `0600` file inside a `0700` folder on the host's own
 * machine. A phone keeps its key non-extractable in the browser; a server has no such store, so this is the weaker custody and the
 * docs say so. What it does promise: the private half is generated here and never leaves this file, a file readable by anybody
 * else is REFUSED rather than used, a link or a device file is refused, and the daemon only ever receives the public half.
 */
import { chmod, lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { HostKeySigner } from '../lib/open-link.ts';
import type { HostKeyPair } from '../lib/redeem.ts';
import { fromBase64Url, toBase64Url } from '../../session/wire/index.ts';

const FILE_NAME = 'host-key.json';

const StoredKey = z.strictObject({
  version: z.literal(1),
  /** PKCS#8, unpadded base64url. The secret. */
  pkcs8: z.string().min(1),
  /** SubjectPublicKeyInfo, unpadded base64url. */
  spki: z.string().min(1),
  /** The id the daemon registered this key under, once it is paired. */
  hostId: z.string().optional(),
});
type StoredKey = z.infer<typeof StoredKey>;

export class HostKeyUnusable extends Error {}

/** Whether `error` is a missing path. */
const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';

export class HostKeyFile implements HostKeyPair {
  private constructor(
    private readonly path: string,
    private readonly stored: StoredKey,
    private readonly privateKey: CryptoKey,
  ) {}

  /** The key in `directory`, made first when there is none. A folder or file that others can read is refused. */
  static async open(directory: string): Promise<HostKeyFile> {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const folder = await lstat(directory);
    if (!folder.isDirectory() || folder.isSymbolicLink())
      throw new HostKeyUnusable('the host key folder is not a plain folder');
    if ((folder.mode & 0o077) !== 0) await chmod(directory, 0o700);
    const path = join(directory, FILE_NAME);
    const existing = await lstat(path).catch((error: unknown) => (missing(error) ? undefined : Promise.reject(error)));
    if (existing === undefined) return await HostKeyFile.create(path);
    if (!existing.isFile() || existing.isSymbolicLink())
      throw new HostKeyUnusable('the host key file is not a plain file');
    if ((existing.mode & 0o077) !== 0)
      throw new HostKeyUnusable(
        'the host key file can be read by other users; fix it with chmod 600 or delete it to pair again',
      );
    const stored = StoredKey.safeParse(JSON.parse(await readFile(path, 'utf8')));
    if (!stored.success) throw new HostKeyUnusable('the host key file is damaged; delete it to pair again');
    return await HostKeyFile.load(path, stored.data);
  }

  private static async create(path: string): Promise<HostKeyFile> {
    const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
      'sign',
      'verify',
    ])) as unknown as CryptoKeyPair;
    const stored: StoredKey = {
      version: 1,
      pkcs8: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))),
      spki: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey))),
    };
    // `wx`: never over a key that appeared meanwhile.
    await writeFile(path, JSON.stringify(stored), { mode: 0o600, flag: 'wx' });
    return await HostKeyFile.load(path, stored);
  }

  private static async load(path: string, stored: StoredKey): Promise<HostKeyFile> {
    const raw = fromBase64Url(stored.pkcs8);
    if (raw === null) throw new HostKeyUnusable('the host key file is damaged; delete it to pair again');
    const privateKey = await crypto.subtle
      .importKey('pkcs8', raw as BufferSource, { name: 'Ed25519' }, false, ['sign'])
      .catch(() => {
        throw new HostKeyUnusable('the host key file is damaged; delete it to pair again');
      });
    return new HostKeyFile(path, stored, privateKey);
  }

  get spki(): string {
    return this.stored.spki;
  }

  /** The id the daemon knows this host by, or nothing before the host is paired. */
  get hostId(): string | undefined {
    return this.stored.hostId;
  }

  async sign(message: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(await crypto.subtle.sign('Ed25519', this.privateKey, message as BufferSource));
  }

  /** Keeps the id the daemon answered, atomically and still `0600`. */
  async paired(hostId: string): Promise<HostKeyFile> {
    const stored: StoredKey = { ...this.stored, hostId };
    const temporary = `${this.path}.${String(process.pid)}.tmp`;
    await writeFile(temporary, JSON.stringify(stored), { mode: 0o600, flag: 'w' });
    await rename(temporary, this.path);
    return new HostKeyFile(this.path, stored, this.privateKey);
  }

  /** The signer a link opens with: the id the daemon registered the key under. */
  signer(): HostKeySigner {
    const linkId = this.stored.hostId;
    if (linkId === undefined)
      throw new HostKeyUnusable('this host is not paired yet; run the link command with a code first');
    return { linkId, sign: message => this.sign(message) };
  }
}
