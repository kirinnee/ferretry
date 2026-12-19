import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

/** The script is run ONLY with --dry-run here: no gh, no openssl, no key and no Cloudflare value is read or needed. */
const script = join(import.meta.dir, 'setup-pwa-release-try.sh');

function run(args: readonly string[], env: Record<string, string> = {}) {
  const result = Bun.spawnSync(['bash', script, ...args], {
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env },
  });
  return { status: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

describe('scripts/local/setup-pwa-release-try.sh', () => {
  test('--dry-run names every step and calls nothing', () => {
    const result = run(['--dry-run']);
    expect(result.status).toBe(0);
    for (const step of [
      'environment pwa-release-try: deployment branches limited to rebuild/5.0-after',
      'environment pwa-deploy-try: deployment branches limited to rebuild/5.0-after',
      'would stop if PWA_RELEASE_SIGNING_KEY already exists in pwa-release-try (unless --force)',
      'openssl genpkey -algorithm ed25519 into a 0600 file in a 0700 temp dir',
      'CLOUDFLARE_PAGES_TRY_API_TOKEN',
      'CLOUDFLARE_PAGES_TRY_ACCOUNT_ID',
      'release-signing-key.try.pub',
    ])
      expect(result.out).toContain(step);
    expect(result.out).not.toContain('rebuild/preview');
    expect(result.out).not.toContain('rebuild/5.0 ');
  });

  test('--dry-run never reads or prints the Cloudflare values', () => {
    const result = run(['--dry-run'], {
      CLOUDFLARE_API_TOKEN: 'SECRET-TOKEN-VALUE',
      CLOUDFLARE_ACCOUNT_ID: 'SECRET-ACCOUNT-VALUE',
    });
    expect(result.status).toBe(0);
    expect(result.out + result.err).not.toContain('SECRET-TOKEN-VALUE');
    expect(result.out + result.err).not.toContain('SECRET-ACCOUNT-VALUE');
  });

  test('--dry-run --rules-only stops after the environments and asks for nothing', () => {
    const result = run(['--dry-run', '--rules-only']);
    expect(result.status).toBe(0);
    expect(result.out).toContain('--rules-only');
    expect(result.out).not.toContain('PWA_RELEASE_SIGNING_KEY');
    expect(result.out).not.toContain('REQUIRE the environment variables');
  });

  test('an unknown flag is a usage error', () => {
    const result = run(['--nope']);
    expect(result.status).toBe(64);
    expect(result.err).toContain('usage: setup-pwa-release-try.sh');
  });

  test('no value ever reaches an argument or an echo: the script reads the two variables and pipes them through printf', () => {
    const text = require('node:fs').readFileSync(script, 'utf8') as string;
    expect(text).toContain(`printf '%s' "\${cf_token}" | gh secret set`);
    expect(text).toContain(`printf '%s' "\${cf_account}" | gh secret set`);
    expect(text).not.toMatch(/echo[^\n]*\$\{?cf_(token|account)/u);
    expect(text).not.toMatch(/--body/u);
    expect(text).not.toMatch(/^\s*set -x/mu);
  });
});
