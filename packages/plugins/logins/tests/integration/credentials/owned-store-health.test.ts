/**
 * The owned store's health-facing edges, on the kernel's REAL credentials root over a temporary FY_HOME: a sign-in file past
 * 64 KiB is refused unread, and a Claude file that says its login ended makes the sign-in check false — which is what
 * stops a start (and a revive) on a dead login.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { RootName, RootsPort } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { MAX_SIGN_IN_FILE_BYTES, OwnedLoginStore } from '../../../daemon/adapters/credentials/owned-store.ts';
import { resolveCredentialStore } from '../../../daemon/lib/credentials/credentials.ts';
import { credentialOf } from '../../../daemon/lib/shared/credential.ts';
import type { StoredCredentialResolution } from '../../../daemon/lib/credentials/credentials.ts';

const NOW = Date.parse('2026-12-08T20:00:00Z');
const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })));
});

async function fixture() {
  const fyHome = await mkdtemp(join(tmpdir(), 'logins-owned-health-'));
  homes.push(fyHome);
  const base = join(fyHome, 'state', 'logins', 'credentials');
  await mkdir(base, { recursive: true, mode: 0o700 });
  const roots: RootsPort = rootsPortFor(
    nodeFs(() => 'fixture'),
    { home: fyHome, plugin: 'logins', worktrees: `${fyHome}-worktrees` },
    ['credentials'] as readonly RootName[],
    () => undefined,
  );
  const store = new OwnedLoginStore(roots.root('credentials'), () => NOW);
  const claude = (id: string): StoredCredentialResolution => {
    const resolved = resolveCredentialStore(id, credentialOf({ harness: 'claude-code', store: 'ferretry' } as never), {
      fleetRoot: dirname(base),
      userHome: base,
    });
    if ('unavailable' in resolved || resolved.store === 'environment') throw new Error('not a stored login');
    return resolved;
  };
  const write = async (resolution: StoredCredentialResolution, text: string) => {
    if (resolution.harness !== 'claude') throw new Error('claude only');
    await mkdir(dirname(resolution.credentialFile), { recursive: true, mode: 0o700 });
    await writeFile(resolution.credentialFile, text, { mode: 0o600 });
  };
  return { store, claude, write };
}

const healthy = JSON.stringify({
  claudeAiOauth: { accessToken: 'fake-a', refreshToken: 'fake-r', expiresAt: NOW + 3_600_000 },
});

describe('the 64 KiB cap on a sign-in file', () => {
  test('a normal file reads; one past the cap is refused as unreadable and never parsed', async () => {
    const f = await fixture();
    const resolution = f.claude('claude-1');
    await f.write(resolution, healthy);
    expect((await f.store.local(resolution)).shape.kind).toBe('tokens');

    const huge = JSON.stringify({ claudeAiOauth: { accessToken: 'x'.repeat(MAX_SIGN_IN_FILE_BYTES) } });
    expect(huge.length).toBeGreaterThan(MAX_SIGN_IN_FILE_BYTES);
    await f.write(resolution, huge);
    const facts = await f.store.local(resolution);
    expect(facts.shape).toEqual({
      kind: 'decided',
      reading: { state: 'unreadable', reason: expect.stringContaining('larger than 64 KiB') },
    });
    expect((await f.store.inspectStored(resolution)).reading.state).toBe('unreadable');
  });

  test('a file exactly at the cap is still read', async () => {
    const f = await fixture();
    const resolution = f.claude('claude-2');
    const pad = ' '.repeat(MAX_SIGN_IN_FILE_BYTES - healthy.length);
    await f.write(resolution, healthy + pad);
    expect((await f.store.local(resolution)).shape.kind).toBe('tokens');
  });
});

describe('a Claude file that says its login ended', () => {
  test('is not signed in for a start or revive, whatever tokens it still holds; a healthy one is', async () => {
    const f = await fixture();
    const resolution = f.claude('claude-4');
    await f.write(resolution, healthy);
    expect((await f.store.inspectStored(resolution)).reading.state).toBe('valid');

    // A file that still holds tokens but says `loginEnded` is refused too: the file's word wins over its leftovers.
    await f.write(
      resolution,
      JSON.stringify({
        claudeAiOauth: {
          accessToken: 'fake-a',
          refreshToken: 'fake-r',
          expiresAt: NOW + 3_600_000,
          loginEnded: 'time_limit',
        },
      }),
    );
    const inspected = await f.store.inspectStored(resolution);
    expect(inspected.reading.state).toBe('unreadable');
    expect(inspected.reading.reason).toContain('ended');

    // claude-4's measured shape: blanked tokens + expiresAt 0.
    await f.write(
      resolution,
      JSON.stringify({ claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: 0, loginEnded: 'time_limit' } }),
    );
    expect((await f.store.inspectStored(resolution)).reading.state).not.toBe('valid');
    const facts = await f.store.local(resolution);
    expect(facts.claude).toEqual({ state: 'ended', reason: 'time_limit' });
  });
});
