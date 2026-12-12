import { describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WebCryptoCloneCrypto } from '@ferretry/std/sealing';
import { SignedFeedSchema } from '../../contract/index.ts';
import { verifyEnvelope } from '../../daemon/lib/verify.ts';
import { buildFeed, signFeed } from '../../scripts/sign.ts';

const SCRIPT = resolve(import.meta.dir, '../../../../../scripts/local/setup-model-feed.sh');

describe('scripts/local/setup-model-feed.sh', () => {
  test('--dry-run calls nothing (no gh, no openssl) and prints only placeholders for the keys', () => {
    // An empty PATH but for bash's own: any `gh` or `openssl` call would be a command-not-found failure.
    const run = Bun.spawnSync(['/usr/bin/env', 'bash', SCRIPT, '--dry-run', '--repo', 'owner/name'], {
      env: { PATH: '/usr/bin:/bin', HOME: tmpdir() },
      cwd: resolve(import.meta.dir, '../../../../..'),
    });
    const out = run.stdout.toString();
    expect(run.exitCode).toBe(0);
    expect(out).toContain('environment model-feed: deployment branches limited to');
    expect(out).toContain('environment model-feed-deploy');
    expect(out).toContain('the private key is never printed');
    expect(out).toContain('<the public key is printed here>');
    expect(out).not.toMatch(/BEGIN [A-Z ]*PRIVATE KEY/u);
  });

  test('a bad slot or flag is refused before anything runs', () => {
    const cwd = resolve(import.meta.dir, '../../../../..');
    expect(Bun.spawnSync(['bash', SCRIPT, '--slot', 'third'], { cwd }).exitCode).toBe(64);
    expect(Bun.spawnSync(['bash', SCRIPT, '--nope'], { cwd }).exitCode).toBe(64);
  });

  test('the script never prints, echoes or traces the private key file', () => {
    const text = readFileSync(SCRIPT, 'utf8');
    // The key file is only ever read by openssl and by `gh secret set` through stdin, and shredded.
    const uses = text.split('\n').filter(line => line.includes('${key_file}') && !line.trimStart().startsWith('#'));
    for (const line of uses) {
      expect(line).not.toMatch(/\b(cat|echo|printf)\b/u);
      expect(line).not.toContain('set -x');
    }
    expect(text).not.toMatch(/^\s*set -x/mu);
  });

  test('the public half the script derives (openssl DER, base64url) is the key a daemon compiles in and the signer signs with', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'feed-setup-'));
    try {
      // A throwaway key made by this test, never a real one: the same pipeline the script uses for its public half.
      const pair = generateKeyPairSync('ed25519');
      const pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
      writeFileSync(join(dir, 'k.pem'), pem, { mode: 0o600 });
      const derived = Bun.spawnSync([
        'bash',
        '-c',
        `openssl pkey -in ${join(dir, 'k.pem')} -pubout -outform DER | openssl base64 -A | tr '+/' '-_' | tr -d '='`,
      ])
        .stdout.toString()
        .trim();
      expect(derived).toBe(Buffer.from(pair.publicKey.export({ type: 'spki', format: 'der' })).toString('base64url'));
      const built = buildFeed({ models: { openai: ['gpt-6.2-sol'] } }, undefined, Date.now());
      if (!built.ok) throw new Error(built.error);
      const signed = signFeed(built.value.feed, pem, [derived, '']);
      if (!signed.ok) throw new Error(signed.error);
      const verified = await verifyEnvelope(
        new WebCryptoCloneCrypto(),
        [derived, ''],
        SignedFeedSchema.parse(JSON.parse(JSON.stringify(signed.value))),
      );
      expect(verified.ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
