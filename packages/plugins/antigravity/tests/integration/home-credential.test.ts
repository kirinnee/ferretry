import { afterEach, expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FencedPath, RootHandle } from '@ferretry/kernel/contract';
import { ensureInternalRootBases, nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { antigravityHomes } from '../../daemon/lib/home.ts';

const TOKEN = 'antigravity-oauth-token-unified';
const MARKER = 'home/.gemini/antigravity-unified-session';
const ONBOARDING = 'home/.gemini/antigravity-cli/cache/onboarding.json';
const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const at = (home: RootHandle, path: string): FencedPath => {
  const found = home.resolve(path);
  if (!found.ok) throw new Error(found.error);
  return found.value;
};

async function fixture() {
  const parent = await mkdtemp(join(tmpdir(), 'agy-home-credential-'));
  parents.push(parent);
  const owner = join(parent, 'owner', '.gemini', 'antigravity-cli');
  await mkdir(join(owner, 'cache'), { recursive: true, mode: 0o700 });
  await writeFile(join(owner, TOKEN), 'fake token', { mode: 0o600 });
  const home = join(parent, 'private');
  await mkdir(home, { mode: 0o700 });
  const fs = nodeFs(() => crypto.randomUUID());
  for (const plugin of ['logins', 'antigravity'])
    await ensureInternalRootBases(fs, { home, plugin }, ['agent-homes', 'credentials']);
  const receiver = rootsPortFor(
    fs,
    { home, plugin: 'antigravity', worktrees: join(parent, 'worktrees') },
    ['agent-homes'],
    () => undefined,
  );
  const logins = rootsPortFor(
    fs,
    { home, plugin: 'logins', worktrees: join(parent, 'worktrees') },
    ['credentials'],
    () => undefined,
    {
      shareCredentials: [TOKEN, 'onboarding.json'],
      hostAntigravityHome: () => owner,
    },
  );
  const homes = antigravityHomes({ roots: receiver });
  const { login: _login, ...base } = sampleLaunchSpec('antigravity');
  const spec = { ...base, home: await homes.homeFor(base.ferret) };
  const root = receiver.root('agent-homes', { ferret: spec.ferret, subfolder: spec.ferret });
  const mint = async (onboarding = false) => ({
    credential: await logins.shareCredential({ host: 'antigravity', file: TOKEN, receiver: 'antigravity' }),
    ...(onboarding
      ? {
          credentialFiles: {
            'onboarding.json': await logins.shareCredential({
              host: 'antigravity',
              file: 'onboarding.json',
              receiver: 'antigravity',
            }),
          },
        }
      : {}),
  });
  return { homes, spec, root, mint, owner };
}

for (const kind of ['link', 'dangling-link', 'directory'] as const)
  test(`marker ${kind} is refused and a sibling tmp file is preserved`, async () => {
    const f = await fixture();
    await f.homes.prepareHome({ ...f.spec, ...(await f.mint()) });
    const marker = at(f.root, MARKER);
    const sibling = at(f.root, 'tmp/keep');
    await writeFile(sibling, 'keep me');
    await rm(marker);
    if (kind === 'directory') await mkdir(marker);
    else await symlink(kind === 'link' ? sibling : at(f.root, 'tmp/missing'), marker);
    await expect(f.homes.prepareHome({ ...f.spec, ...(await f.mint()) })).rejects.toThrow();
    expect(await readFile(sibling, 'utf8')).toBe('keep me');
    if (kind === 'directory') expect((await lstat(marker)).isDirectory()).toBe(true);
    else expect((await lstat(marker)).isSymbolicLink()).toBe(true);
    await expect(lstat(at(f.root, 'tmp/missing'))).rejects.toThrow();
  });

test('revive leaves an existing regular marker untouched', async () => {
  const f = await fixture();
  await f.homes.prepareHome({ ...f.spec, ...(await f.mint()) });
  const marker = at(f.root, MARKER);
  await writeFile(marker, 'already selected');
  const before = await lstat(marker);
  await f.homes.prepareHome({ ...f.spec, ...(await f.mint()) });
  expect((await lstat(marker)).ino).toBe(before.ino);
  expect(await readFile(marker, 'utf8')).toBe('already selected');
});

test('exclusive HOME writes refuse an in-scope linked parent', async () => {
  const f = await fixture();
  await f.homes.prepareHome({ ...f.spec, ...(await f.mint()) });
  const alias = at(f.root, 'home/alias');
  await symlink(at(f.root, 'tmp'), alias);
  await expect(f.root.publish(at(f.root, 'home/alias/marker'), new Uint8Array(), { exclusive: true })).rejects.toThrow(
    'link_escape',
  );
  await expect(lstat(at(f.root, 'tmp/marker'))).rejects.toThrow();
});

test('removing host onboarding fails revive closed and never recreates owner consent', async () => {
  const f = await fixture();
  const ownerOnboarding = join(f.owner, 'cache', 'onboarding.json');
  await writeFile(ownerOnboarding, '{"onboardingComplete":false}', { mode: 0o600 });
  await f.homes.prepareHome({ ...f.spec, ...(await f.mint(true)) });
  expect(await readlink(at(f.root, ONBOARDING))).toBe(ownerOnboarding);
  await rm(ownerOnboarding);
  await expect(f.homes.prepareHome({ ...f.spec, ...(await f.mint()) })).rejects.toThrow('onboarding');
  expect((await lstat(at(f.root, ONBOARDING))).isSymbolicLink()).toBe(true);
  await expect(lstat(ownerOnboarding)).rejects.toThrow();
  // The owner can remove the stale private link and retry; no consent file is generated.
  await rm(at(f.root, ONBOARDING));
  await f.homes.prepareHome({ ...f.spec, ...(await f.mint()) });
  await expect(lstat(ownerOnboarding)).rejects.toThrow();
});
