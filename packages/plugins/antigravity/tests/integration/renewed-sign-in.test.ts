import { afterEach, expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { FencedPath, RootHandle } from '@ferretry/kernel/contract';
import { ensureInternalRootBases, nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { antigravityHomes } from '../../daemon/lib/home.ts';

// THE PROOF (step 1 of AGY-SIGN-IN): a stand-in agy that, at its start, puts its OWN file over the link in the ferret's home
// (a temporary file beside it, then rename), as the real 1.5.32 did. Made-up words only; every folder is a throwaway one under tmpdir.
// What a person reads is what the Ferrets service says when the harness's prepareHome throws a root refusal
// (core/ferrets/daemon/lib/ferrets/launch-preparation.ts `prepareLaunchHome`, the same eight lines, copied here).
const TOKEN = 'antigravity-oauth-token-unified';
const TOKEN_AT = `home/.gemini/antigravity-cli/${TOKEN}`;
const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});
const at = (home: RootHandle, path: string): FencedPath => {
  const found = home.resolve(path);
  if (!found.ok) throw new Error(found.error);
  return found.value;
};

async function ports(parent: string, owner: string) {
  const home = join(parent, 'private');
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
    { shareCredentials: [TOKEN, 'onboarding.json'], hostAntigravityHome: () => owner },
  );
  return { receiver, logins, homes: antigravityHomes({ roots: receiver }) };
}

async function world() {
  const parent = await mkdtemp(join(tmpdir(), 'agy-renew-'));
  parents.push(parent);
  const owner = join(parent, 'owner', '.gemini', 'antigravity-cli');
  await mkdir(join(owner, 'cache'), { recursive: true, mode: 0o700 });
  await writeFile(join(owner, TOKEN), 'made-up sign-in of the computer', { mode: 0o600 });
  await writeFile(join(owner, 'cache', 'onboarding.json'), '{"made":"up"}', { mode: 0o600 });
  await mkdir(join(parent, 'private'), { mode: 0o700 });
  let current = await ports(parent, owner);
  const base = (() => {
    const { login: _login, ...rest } = sampleLaunchSpec('antigravity');
    return rest;
  })();
  /** One start of a ferret: a fresh sign-in is shared, then prepareHome, as every start and revive does. Returns what a person reads. */
  const start = async (
    ferret = base.ferret,
    onboarding = false,
  ): Promise<{ ok: true } | { ok: false; reason: string; raw: string }> => {
    const spec = { ...base, ferret, home: await current.homes.homeFor(ferret) };
    const credential = await current.logins.shareCredential({
      host: 'antigravity',
      file: TOKEN,
      receiver: 'antigravity',
    });
    try {
      const credentialFiles = onboarding
        ? {
            'onboarding.json': await current.logins.shareCredential({
              host: 'antigravity',
              file: 'onboarding.json',
              receiver: 'antigravity',
            }),
          }
        : {};
      await current.homes.prepareHome({ ...spec, credential, ...(onboarding ? { credentialFiles } : {}) });
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        raw: error instanceof Error ? error.message : String(error),
        reason: `the ${spec.harness} harness could not prepare this ferret's home, so it was not started`,
      };
    }
  };
  const root = (ferret = base.ferret) => current.receiver.root('agent-homes', { ferret, subfolder: ferret });
  /** agy 1.5.32 at its start: its own file by tmp + rename, ownership and mode its own (0600). Made-up words. */
  const agyRenews = async (ferret = base.ferret): Promise<void> => {
    const place = at(root(ferret), TOKEN_AT);
    const tmp = join(dirname(place), `.agy-${crypto.randomUUID()}.tmp`);
    await writeFile(tmp, 'made-up renewed sign-in of the ferret '.repeat(15), { mode: 0o600 });
    await rename(tmp, place);
  };
  /** agy 1.5.32 on Dec 18: it wrote THROUGH the link (the computer's file changes, the link stays). */
  const agyWritesThrough = async (ferret = base.ferret): Promise<void> => {
    await writeFile(at(root(ferret), TOKEN_AT), 'made-up renewed sign-in written through the link', { mode: 0o600 });
  };
  const agyRenewsOnboarding = async (ferret = base.ferret): Promise<void> => {
    const place = at(root(ferret), 'home/.gemini/antigravity-cli/cache/onboarding.json');
    const tmp = join(dirname(place), `.agy-${crypto.randomUUID()}.tmp`);
    await writeFile(tmp, '{"made":"up, renewed"}', { mode: 0o600 });
    await rename(tmp, place);
  };
  const restartedDaemon = async () => {
    current = await ports(parent, owner);
  };
  return {
    start,
    root,
    agyRenews,
    agyWritesThrough,
    agyRenewsOnboarding,
    restartedDaemon,
    owner,
    ownerFile: join(owner, TOKEN),
  };
}

const say = (row: string, result: { ok: true } | { ok: false; reason: string; raw: string }) =>
  console.log(`TABLE|${row}|${result.ok ? 'NOT REFUSED' : `REFUSED|${result.reason}|${result.raw}`}`);

test('premise: the first start links the computer file; the stand-in then leaves a regular file of its own, the computer file untouched', async () => {
  const w = await world();
  expect(await w.start()).toEqual({ ok: true });
  const before = await stat(w.ownerFile);
  expect((await lstat(at(w.root(), TOKEN_AT))).isSymbolicLink()).toBe(true);
  await w.agyRenews();
  const mine = await lstat(at(w.root(), TOKEN_AT));
  console.log(
    `TABLE|after the stand-in renewed|entry at the name: ${mine.isFile() ? 'regular file' : 'other'} ${mine.size} bytes mode ${(mine.mode & 0o777).toString(8)}`,
  );
  expect(mine.isFile()).toBe(true);
  const after = await stat(w.ownerFile);
  expect(after.ino).toBe(before.ino);
  expect(after.mtimeMs).toBe(before.mtimeMs);
  expect(await readFile(w.ownerFile, 'utf8')).toBe('made-up sign-in of the computer');
});

test('stop, then start: the ferret starts', async () => {
  const w = await world();
  await w.start();
  await w.agyRenews();
  const result = await w.start();
  say('stop + start', result);
  expect(result).toEqual({ ok: true });
});

test('Restart CLI (a second restart of the same ferret): the ferret starts', async () => {
  const w = await world();
  await w.start();
  await w.agyRenews();
  await w.start();
  const result = await w.start();
  say('Restart CLI (a second try after the first)', result);
  expect(result).toEqual({ ok: true });
});

test('the daemon restarted (old way: the agent died with it, the new daemon revives it): the ferret starts', async () => {
  const w = await world();
  await w.start();
  await w.agyRenews();
  await w.restartedDaemon();
  const result = await w.start();
  say('daemon restart, old way (agent dies, revive)', result);
  expect(result).toEqual({ ok: true });
});

test('a SECOND, new ferret started meanwhile: it starts (its own home is untouched)', async () => {
  const w = await world();
  await w.start();
  await w.agyRenews();
  const result = await w.start('second-ferret');
  say('a second, new ferret meanwhile', result);
  expect(result).toEqual({ ok: true });
  // And the first ferret is still stuck: the same word again.
  expect(await w.start()).toEqual({ ok: true });
});

test('the OTHER way (agy wrote through the link, Dec 18): nothing is replaced, the ferret starts again, the computer file holds the new words', async () => {
  const w = await world();
  await w.start();
  await w.agyWritesThrough();
  expect((await lstat(at(w.root(), TOKEN_AT))).isSymbolicLink()).toBe(true);
  const result = await w.start();
  say('agy wrote THROUGH the link (stop + start)', result);
  expect(result).toEqual({ ok: true });
  expect(await readFile(w.ownerFile, 'utf8')).toContain('written through the link');
});

test('the onboarding file replaced the same way: the ferret starts', async () => {
  const w = await world();
  await w.start(undefined, true);
  await w.agyRenewsOnboarding();
  const result = await w.start(undefined, true);
  say('the onboarding file replaced by agy (stop + start)', result);
  expect(result).toEqual({ ok: true });
});
