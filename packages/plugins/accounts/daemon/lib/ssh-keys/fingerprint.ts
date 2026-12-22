/**
 * The fingerprints of keys, as `ssh-keygen -l` prints them, and one `ssh-keyscan` line read as a host key. They hash with
 * `node:crypto`, which a contract may not import, so they live here (the daemon's lib) and not beside the schemas.
 */
import { createHash } from 'node:crypto';
import { type HostKey, HostKeySchema } from '../../../contract/routes/index.ts';

/** `SHA256:` + the unpadded base64 of the SHA-256 of a key blob, as `ssh-keygen -l` prints it. */
export const fingerprintOfBlob = (blob: Uint8Array): string =>
  `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/u, '')}`;

/** The fingerprint of a one-line OpenSSH public key (`ssh-ed25519 AAAA… comment`), or `undefined` when it is not one. */
export function fingerprintOfPublicKey(line: string): string | undefined {
  const [, blob] = line.trim().split(/\s+/u);
  if (blob === undefined || !/^[A-Za-z0-9+/]+={0,2}$/u.test(blob)) return undefined;
  return fingerprintOfBlob(Buffer.from(blob, 'base64'));
}

/** One `ssh-keyscan` output line (`host type key`) as a host key, or `undefined` for a comment or anything odd. */
export function hostKeyOfScanLine(line: string): HostKey | undefined {
  if (line.startsWith('#')) return undefined;
  const [, type, key] = line.trim().split(/\s+/u);
  if (type === undefined || key === undefined) return undefined;
  const parsed = HostKeySchema.safeParse({ type, key, fingerprint: fingerprintOfBlob(Buffer.from(key, 'base64')) });
  return parsed.success ? parsed.data : undefined;
}
