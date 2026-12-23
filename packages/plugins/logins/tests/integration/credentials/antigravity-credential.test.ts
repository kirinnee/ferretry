import { afterEach, describe, expect, test } from 'bun:test';
import { link, lstat, mkdir, mkdtemp, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { FerretId, RootsPort, SharedCredential } from '@ferretry/kernel/contract';
import { ensureInternalRootBases, type HostFs, nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { antigravityCredentialSource } from '../../../daemon/adapters/credentials/antigravity-credential.ts';

const TOKEN_FILE = 'antigravity-oauth-token-unified';
const SENTENCE =
  'Antigravity is not signed in on this machine; press Sign in with Google in Settings › Logins, then start the ferret again.';
const NOT_SHAREABLE =
  "Antigravity's sign-in files cannot be shared safely on this machine; check them in your terminal, then start the ferret again";
const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

async function fixture(shape: 'plain' | 'absent' | 'linked' | 'second-name' | 'unnamed' = 'plain') {
  const home = await mkdtemp(join(tmpdir(), 'logins-antigravity-'));
  const owner = await mkdtemp(join(tmpdir(), 'logins-antigravity-owner-'));
  cleanup.push(home, owner);
  const tokenHome = join(owner, '.gemini', 'antigravity-cli');
  const token = join(tokenHome, TOKEN_FILE);
  await mkdir(tokenHome, { recursive: true, mode: 0o700 });
  if (shape === 'plain' || shape === 'second-name') await writeFile(token, 'fixture-sign-in', { mode: 0o600 });
  if (shape === 'second-name') await link(token, join(tokenHome, 'other-name'));
  if (shape === 'linked') {
    await writeFile(join(tokenHome, 'elsewhere'), 'fixture-sign-in', { mode: 0o600 });
    await symlink(join(tokenHome, 'elsewhere'), token);
  }
  const reads: string[] = [];
  const base = nodeFs(() => 'fixture');
  const fs: HostFs = {
    ...base,
    readText: async path => {
      if (path.startsWith(owner)) reads.push(`readText ${path}`);
      return await base.readText(path);
    },
    readBytes: async path => {
      if (path.startsWith(owner)) reads.push(`readBytes ${path}`);
      return await base.readBytes(path);
    },
    openRead: async path => {
      const opened = await base.openRead(path);
      if (!path.startsWith(owner)) return opened;
      return {
        ...opened,
        read: async limit => {
          reads.push(`read ${path}`);
          return await opened.read(limit);
        },
        readWindow: async (offset, length) => {
          reads.push(`readWindow ${path}`);
          return await opened.readWindow(offset, length);
        },
      };
    },
  };
  await ensureInternalRootBases(fs, { home, plugin: 'antigravity' }, ['agent-homes']);
  const roots = (plugin: string, declared: Parameters<typeof rootsPortFor>[2], shareCredentials?: readonly string[]) =>
    rootsPortFor(fs, { home, plugin, worktrees: `${home}-worktrees` }, declared, () => undefined, {
      ...(shareCredentials === undefined ? {} : { shareCredentials }),
      hostAntigravityHome: () => (shape === 'unnamed' ? undefined : tokenHome),
    });
  const logins = roots('logins', ['credentials'], [TOKEN_FILE, 'onboarding.json']);
  const antigravity = roots('antigravity', ['agent-homes']);
  return { home, token, reads, antigravity, source: antigravityCredentialSource(logins) };
}

describe('the machine’s Antigravity credential', () => {
  test('Logins mints an opaque credential and the kernel links the host file in place without reading it', async () => {
    const f = await fixture();
    const answer = await f.source.credential();
    expect(answer.kind).toBe('file');
    if (answer.kind !== 'file') throw new Error('a file credential was expected');
    const home = f.antigravity.root('agent-homes', { ferret: 'fern' as FerretId, subfolder: 'fern' });
    const destination = home.resolve(`home/.gemini/antigravity-cli/${TOKEN_FILE}`);
    if (!destination.ok) throw new Error(destination.error);
    await mkdir(dirname(destination.value), { recursive: true, mode: 0o700 });
    await home.linkCredential(answer.credential, destination.value);
    expect((await lstat(destination.value)).isSymbolicLink()).toBe(true);
    expect(await readlink(destination.value)).toBe(f.token);
    expect(f.reads).toEqual([]);
    expect(JSON.stringify(answer)).not.toContain(f.token);
    expect(JSON.stringify(answer)).not.toContain('fixture-sign-in');
  });

  for (const shape of ['absent', 'linked', 'second-name', 'unnamed'] as const)
    test(`${shape}: an unusable file refuses with a plain sentence without a path or contents`, async () => {
      const f = await fixture(shape);
      expect(await f.source.credential()).toEqual({
        kind: 'unavailable',
        sentence: shape === 'absent' || shape === 'unnamed' ? SENTENCE : NOT_SHAREABLE,
      });
      expect(f.reads).toEqual([]);
    });

  test('an unexpected kernel refusal is never quoted', async () => {
    const roots: Pick<RootsPort, 'shareCredential'> = {
      shareCredential: async () => {
        throw new Error('/private/token fixture-sign-in');
      },
    };
    expect(await antigravityCredentialSource(roots).credential()).toEqual({
      kind: 'unavailable',
      sentence: NOT_SHAREABLE,
    });
  });

  test('an existing onboarding file is shared in place without reading or manufacturing consent', async () => {
    const f = await fixture();
    const onboarding = join(dirname(f.token), 'cache', 'onboarding.json');
    await mkdir(dirname(onboarding), { recursive: true, mode: 0o700 });
    await writeFile(onboarding, '{"fixture":"owner-consent"}', { mode: 0o600 });
    const answer = await f.source.credential();
    expect(answer.kind).toBe('file');
    if (answer.kind !== 'file') throw new Error('a file credential was expected');
    expect(Object.keys(answer.files ?? {})).toEqual(['onboarding.json']);
    const credential = answer.files?.['onboarding.json'];
    if (credential === undefined) throw new Error('an onboarding credential was expected');
    const home = f.antigravity.root('agent-homes', { ferret: 'fern' as FerretId, subfolder: 'fern' });
    const destination = home.resolve('home/.gemini/antigravity-cli/cache/onboarding.json');
    if (!destination.ok) throw new Error(destination.error);
    await mkdir(dirname(destination.value), { recursive: true, mode: 0o700 });
    await home.linkCredential(credential, destination.value);
    expect((await lstat(destination.value)).isSymbolicLink()).toBe(true);
    expect(await readlink(destination.value)).toBe(onboarding);
    expect(f.reads).toEqual([]);
    expect(JSON.stringify(answer)).not.toContain('owner-consent');
  });

  test('only an absent onboarding file is ignored; every other refusal fails closed', async () => {
    const credential = Object.freeze(Object.create(null)) as SharedCredential;
    for (const error of [
      { refusal: 'absent' },
      { refusal: 'not_own' },
      new Error('/private/token fixture-sign-in'),
      null,
      'failed',
    ]) {
      let calls = 0;
      const roots: Pick<RootsPort, 'shareCredential'> = {
        shareCredential: async () => {
          calls += 1;
          if (calls === 1) return credential;
          throw error;
        },
      };
      const answer = await antigravityCredentialSource(roots).credential();
      expect(calls).toBe(2);
      expect(answer).toEqual(
        typeof error === 'object' && error !== null && 'refusal' in error && error.refusal === 'absent'
          ? { kind: 'file', credential }
          : { kind: 'unavailable', sentence: NOT_SHAREABLE },
      );
    }
  });
});
