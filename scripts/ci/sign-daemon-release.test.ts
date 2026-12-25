import { afterEach, describe, expect, it } from 'bun:test';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The signer of a daemon release, end to end with a throwaway key: made by the same `openssl` line as the real one, piped on
 * stdin the way `cd.yaml` pipes the secret. The real key cannot be tried before a release tag exists, so this is the proof
 * that its form is the one the script takes. The script runs in a copy of the two folders it reads, with the throwaway key listed.
 */
const ROOT = join(import.meta.dir, '..', '..');
const CHECKSUMS = `${'a'.repeat(64)}  fy_linux_amd64.tar.gz\n`;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const freshKey = (): { pem: string; listed: string; der: Buffer } => {
  const made = Bun.spawnSync(['openssl', 'genpkey', '-algorithm', 'ed25519']);
  expect(made.exitCode).toBe(0);
  const pem = made.stdout.toString();
  const der = createPublicKey(pem).export({ format: 'der', type: 'spki' });
  return { pem, listed: der.toString('base64url'), der };
};

function sign(pem: string, listed: string) {
  const repo = mkdtempSync(join(tmpdir(), 'fy-sign-'));
  dirs.push(repo);
  mkdirSync(join(repo, 'scripts', 'ci'), { recursive: true });
  cpSync(join(ROOT, 'scripts/ci/sign-daemon-release.sh'), join(repo, 'scripts/ci/sign-daemon-release.sh'));
  const contract = 'packages/plugins/updates/contract';
  cpSync(join(ROOT, contract), join(repo, contract), { recursive: true });
  // The shipped list, with the throwaway key in the place of the real one: its form stays exactly as it is shipped.
  const keys = join(repo, contract, 'keys.ts');
  const shipped = readFileSync(keys, 'utf8');
  const replaced = shipped.replace(/'[A-Za-z0-9_-]{59}'/u, `'${listed}'`);
  expect(replaced).not.toBe(shipped);
  writeFileSync(keys, replaced);
  const dist = join(repo, 'dist');
  mkdirSync(dist);
  writeFileSync(join(dist, 'checksums.txt'), CHECKSUMS);
  const run = Bun.spawnSync(['bash', join(repo, 'scripts/ci/sign-daemon-release.sh'), dist], {
    stdin: Buffer.from(`${pem.trimEnd()}\n`),
    stderr: 'pipe',
  });
  const file = join(dist, 'checksums.txt.sig');
  return {
    code: run.exitCode,
    err: run.stderr.toString(),
    signature: existsSync(file) ? readFileSync(file, 'utf8') : undefined,
  };
}

describe('sign-daemon-release.sh', () => {
  it('should sign the checksums with a listed key, in the form a standalone update checks', () => {
    const key = freshKey();
    const signed = sign(key.pem, key.listed);
    expect(signed.err).toBe('');
    expect(signed.code).toBe(0);
    const [fingerprint, signature] = (signed.signature ?? '').trim().split('.');
    expect(fingerprint).toBe(createHash('sha256').update(key.der).digest('base64url'));
    const message = Buffer.from(`ferretry-daemon-release-v1\n${CHECKSUMS}`);
    expect(verify(null, message, createPublicKey(key.pem), Buffer.from(signature ?? '', 'base64url'))).toBe(true);
  });

  it('should refuse a key that no shipped fy trusts, and write no signature', () => {
    const refused = sign(freshKey().pem, freshKey().listed);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain('is not listed in');
    expect(refused.signature).toBeUndefined();
  });

  it('should refuse a key whose line breaks were lost, and write no signature', () => {
    const key = freshKey();
    const refused = sign(key.pem.replaceAll('\n', '\\n'), key.listed);
    expect(refused.code).not.toBe(0);
    expect(refused.signature).toBeUndefined();
  });
});
