import { describe, expect, test } from 'bun:test';
import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from '../../../../cli/tests/integration/support/real-daemon.ts';

const CLI = new URL('../../../../cli/bin/fy.ts', import.meta.url).pathname;
const VALUE = 'synthetic-key-birth-sit-value';
const exists = async (path: string) => await Bun.file(path).exists();
async function set(daemon: RealDaemon) {
  const child = Bun.spawn([process.execPath, CLI, 'secret', 'set', 'KEY_BIRTH_PROBE'], {
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: join(daemon.home, '..', 'user-home'),
      FY_HOME: daemon.home,
      NO_COLOR: '1',
    },
    stdin: new Blob([VALUE]),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, out, err };
}

// The fixture gives fyd no session-bus environment. Linux only: never touch the test runner's real login keychain.
describe.skipIf(process.platform !== 'linux')('key placement through the whole CLI and real daemon', () => {
  test('first CLI write makes a file key on headless Linux; doctor names it; losing it refuses another write', async () => {
    const daemon = await bootRealDaemon([]);
    try {
      const first = await set(daemon);
      expect(first.code, first.err).toBe(0);
      expect(first.out).not.toContain(VALUE);
      const key = join(daemon.home, 'state/vault/vault.key');
      const store = join(daemon.home, 'state/vault/vault.json');
      expect(await exists(key)).toBe(true);
      const sealed = await readFile(store, 'utf8');
      expect(sealed).not.toContain(VALUE);
      const listed = await daemon.fy('owner', ['secret', 'ls', '--json']);
      expect(listed.code, listed.err).toBe(0);
      expect(listed.out).toContain('KEY_BIRTH_PROBE');
      expect(listed.out).not.toContain(VALUE);
      const doctor = await daemon.fy('owner', ['doctor', '--json']);
      expect(doctor.out).toContain('key: file beside the store');
      await unlink(key);
      const refused = await set(daemon);
      expect(refused.code).not.toBe(0);
      expect(refused.err).toContain('set this machine up again');
      expect(await exists(key)).toBe(false);
      expect(await readFile(store, 'utf8')).toBe(sealed);
    } finally {
      await daemon.dispose();
    }
  }, 180_000);
  test('Accounts-only sealed state refuses first Vault key birth even without vault.json', async () => {
    const sealed = JSON.stringify({
      format: 1,
      cipher: 'AES-256-GCM',
      entries: {
        acct_1: {
          iv: 'AA==',
          ciphertext: 'AA==',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      },
    });
    const daemon = await bootRealDaemon([], { 'state/accounts/login-secrets.json': sealed });
    try {
      const refused = await set(daemon);
      expect(refused.code).not.toBe(0);
      expect(refused.err).toContain('set this machine up again');
      expect(await exists(join(daemon.home, 'state/vault/vault.key'))).toBe(false);
      expect(await exists(join(daemon.home, 'state/vault/vault.json'))).toBe(false);
      expect(await readFile(join(daemon.home, 'state/accounts/login-secrets.json'), 'utf8')).toBe(sealed);
    } finally {
      await daemon.dispose();
    }
  }, 180_000);
});
