import { afterEach, expect, test } from 'bun:test';
import {
  chmod,
  link,
  lstat,
  mkdir,
  copyFile,
  mkdtemp,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { internalRootFolder, type FencedPath, type FerretId, type RootHandle } from '@ferretry/kernel/contract';
import { ensureInternalRootBases, nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { antigravityHomes } from '../../daemon/lib/home.ts';
import { ANTIGRAVITY_MEMBER, ANTIGRAVITY_PROGRAM } from '../../daemon/lib/release.ts';

// Antigravity renews its sign-in at its own start and may leave a regular file of its own where Ferretry's link belongs (agy 1.5.32, seen
// Dec 26). The stand-in agy below does exactly that, by tmp + rename, with made-up words, and every folder is a throwaway one under tmpdir:
// no real HOME, no real sign-in file. What a person reads is the harness's own refusal (a LaunchRefusal says its words as they are).
const TOKEN = 'antigravity-oauth-token-unified';
const TOKEN_AT = `home/.gemini/antigravity-cli/${TOKEN}`;
const ONBOARDING_AT = 'home/.gemini/antigravity-cli/cache/onboarding.json';
const ASIDE = `.${TOKEN}.set-aside`;
const SECOND = 'second-ferret' as FerretId;
const FOREIGN =
  "Antigravity's sign-in in this ferret's home is not what Ferretry expects, so the ferret was not started. Nothing was changed. Start a new Antigravity ferret; this one's chat stays.";
const parents: string[] = [];
const survivors: { kill(): void }[] = [];
afterEach(async () => {
  for (const survivor of survivors.splice(0)) survivor.kill();
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});
const at = (home: RootHandle, path: string): FencedPath => {
  const found = home.resolve(path);
  if (!found.ok) throw new Error(found.error);
  return found.value;
};

type Table = NonNullable<Parameters<typeof rootsPortFor>[4]>['processTable'];
type Outcome = { ok: true } | { ok: false; message: string };

async function ports(parent: string, owner: string, processTable: Table) {
  const home = join(parent, 'private');
  const fs = nodeFs(() => crypto.randomUUID());
  for (const plugin of ['logins', 'antigravity'])
    await ensureInternalRootBases(fs, { home, plugin }, ['agent-homes', 'credentials']);
  const receiver = rootsPortFor(
    fs,
    { home, plugin: 'antigravity', worktrees: join(parent, 'worktrees') },
    ['agent-homes'],
    () => undefined,
    processTable === undefined ? {} : { processTable },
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

async function world(processTable?: Table) {
  const parent = await mkdtemp(join(tmpdir(), 'agy-renew-'));
  parents.push(parent);
  const owner = join(parent, 'owner', '.gemini', 'antigravity-cli');
  const ownerFile = join(owner, TOKEN);
  await mkdir(join(owner, 'cache'), { recursive: true, mode: 0o700 });
  await writeFile(ownerFile, 'made-up sign-in of the computer', { mode: 0o600 });
  await writeFile(join(owner, 'cache', 'onboarding.json'), '{"made":"up"}', { mode: 0o600 });
  await mkdir(join(parent, 'private'), { mode: 0o700 });
  let current = await ports(parent, owner, processTable);
  const base = (() => {
    const { login: _login, ...rest } = sampleLaunchSpec('antigravity');
    return rest;
  })();
  const ownerBefore = await stat(ownerFile);
  /** One start of a ferret: a fresh sign-in is shared, then prepareHome, as every start and revive does. */
  const start = async (ferret: FerretId = base.ferret, onboarding = false): Promise<Outcome> => {
    const spec = { ...base, ferret, home: await current.homes.homeFor(ferret) };
    const credential = await current.logins.shareCredential({
      host: 'antigravity',
      file: TOKEN,
      receiver: 'antigravity',
    });
    const credentialFiles = onboarding
      ? {
          'onboarding.json': await current.logins.shareCredential({
            host: 'antigravity',
            file: 'onboarding.json',
            receiver: 'antigravity',
          }),
        }
      : undefined;
    try {
      await current.homes.prepareHome({
        ...spec,
        credential,
        ...(credentialFiles === undefined ? {} : { credentialFiles }),
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  };
  const root = (ferret: FerretId = base.ferret) => current.receiver.root('agent-homes', { ferret, subfolder: ferret });
  const place = (ferret: FerretId = base.ferret, path = TOKEN_AT) => at(root(ferret), path);
  /** agy 1.5.32 at its start: its own file by tmp + rename, owner and mode its own (0600). Made-up words. */
  const agyRenews = async (
    ferret: FerretId = base.ferret,
    path = TOKEN_AT,
    words = 'made-up renewed sign-in of the ferret '.repeat(15),
  ) => {
    const target = place(ferret, path);
    const tmp = join(dirname(target), `.agy-${crypto.randomUUID()}.tmp`);
    await writeFile(tmp, words, { mode: 0o600 });
    await rename(tmp, target);
    return (await lstat(target)).ino;
  };
  const agyWritesThrough = async (): Promise<void> => {
    await writeFile(place(), 'made-up renewed sign-in written through the link', { mode: 0o600 });
  };
  const restartedDaemon = async (table: Table = processTable) => {
    current = await ports(parent, owner, table);
  };
  /** The person's own file is the same bytes, inode and time as at the beginning. */
  const ownerUntouched = async (): Promise<void> => {
    const now = await stat(ownerFile);
    expect(now.ino).toBe(ownerBefore.ino);
    expect(now.mtimeMs).toBe(ownerBefore.mtimeMs);
    expect(await readFile(ownerFile, 'utf8')).toBe('made-up sign-in of the computer');
  };
  return { start, root, place, agyRenews, agyWritesThrough, restartedDaemon, ownerUntouched, ownerFile, parent, base };
}
const isLink = async (path: string) => (await lstat(path)).isSymbolicLink();
const exists = async (path: string) => (await lstat(path).catch(() => undefined)) !== undefined;

test('premise: the first start links; the stand-in then leaves a regular file of its own and the computer file is untouched', async () => {
  const w = await world();
  expect(await w.start()).toEqual({ ok: true });
  expect(await isLink(w.place())).toBe(true);
  await w.agyRenews();
  expect((await lstat(w.place())).isFile()).toBe(true);
  await w.ownerUntouched();
});

test('stop, then start: the ferret starts, the file is set aside whole (same inode, 0600), the link is made again', async () => {
  const w = await world();
  await w.start();
  const renewed = await w.agyRenews();
  expect(await w.start()).toEqual({ ok: true });
  expect(await isLink(w.place())).toBe(true);
  expect(await readlink(w.place())).toBe(w.ownerFile);
  const aside = await lstat(join(dirname(w.place()), ASIDE));
  expect(aside.ino).toBe(renewed);
  expect(aside.mode & 0o777).toBe(0o600);
  await w.ownerUntouched();
});

test('Restart CLI after every renewal: still ONE set-aside, the newest one in the older one’s place', async () => {
  const w = await world();
  await w.start();
  await w.agyRenews();
  await w.start();
  const second = await w.agyRenews(undefined, TOKEN_AT, 'made-up second renewal '.repeat(20));
  expect(await w.start()).toEqual({ ok: true });
  expect((await lstat(join(dirname(w.place()), ASIDE))).ino).toBe(second);
  const names = (
    await Array.fromAsync(new Bun.Glob('.*').scan({ cwd: dirname(w.place()), onlyFiles: false, dot: true }))
  ).filter(name => name.includes('set-aside'));
  expect(names).toEqual([ASIDE]);
  await w.ownerUntouched();
});

test('the daemon restarted (old way): a fresh daemon revives the ferret', async () => {
  const w = await world();
  await w.start();
  await w.agyRenews();
  await w.restartedDaemon();
  expect(await w.start()).toEqual({ ok: true });
  expect(await isLink(w.place())).toBe(true);
  await w.ownerUntouched();
});

test('a SECOND, new ferret is untouched by the first ferret’s renewal', async () => {
  const w = await world();
  await w.start();
  await w.agyRenews();
  expect(await w.start(SECOND)).toEqual({ ok: true });
  expect(await isLink(w.place(SECOND))).toBe(true);
  expect((await lstat(w.place())).isFile()).toBe(true);
  await w.ownerUntouched();
});

test('the other way: agy writes THROUGH the link, nothing is moved, the person’s file holds what agy wrote', async () => {
  const w = await world();
  await w.start();
  await w.agyWritesThrough();
  expect(await w.start()).toEqual({ ok: true });
  expect(await isLink(w.place())).toBe(true);
  expect(await exists(join(dirname(w.place()), ASIDE))).toBe(false);
  expect(await readFile(w.ownerFile, 'utf8')).toContain('written through the link');
});

test('onboarding.json replaced by agy (0644 is fine): the ferret starts, the computer’s record stays, the set-aside is gone at once', async () => {
  const w = await world();
  await w.start(undefined, true);
  await w.agyRenews(undefined, ONBOARDING_AT, '{"made":"up, renewed"}');
  await chmod(w.place(undefined, ONBOARDING_AT), 0o644);
  expect(await w.start(undefined, true)).toEqual({ ok: true });
  expect(await isLink(w.place(undefined, ONBOARDING_AT))).toBe(true);
  expect(await exists(join(dirname(w.place(undefined, ONBOARDING_AT)), '.onboarding.json.set-aside'))).toBe(false);
  expect(
    await readFile(join(w.parent, 'owner', '.gemini', 'antigravity-cli', 'cache', 'onboarding.json'), 'utf8'),
  ).toBe('{"made":"up"}');
});

test('something else at the name is refused, with the words, and nothing is changed', async () => {
  for (const make of ['folder', 'foreign link', 'second hard link', 'mode 0644', 'too big'] as const) {
    const w = await world();
    await w.start();
    const name = w.place();
    await rm(name);
    if (make === 'folder') await mkdir(name);
    if (make === 'foreign link') await symlink(join(w.parent, 'elsewhere'), name);
    if (make !== 'folder' && make !== 'foreign link') {
      await writeFile(name, make === 'too big' ? 'x'.repeat(20_000) : 'made-up renewed', { mode: 0o600 });
      if (make === 'mode 0644') await chmod(name, 0o644);
      if (make === 'second hard link') await link(name, join(dirname(name), 'second-name'));
    }
    const before = await lstat(name);
    // A foreign link and a folder are refused as before (today's words); a file that is not plain says the new ones.
    const result = await w.start();
    expect(result.ok).toBe(false);
    if (make !== 'folder' && make !== 'foreign link') expect(result).toEqual({ ok: false, message: FOREIGN });
    expect((await lstat(name)).ino).toBe(before.ino);
    expect(await exists(join(dirname(name), ASIDE))).toBe(false);
    await w.ownerUntouched();
  }
});

test('the computer’s own file is gone (the person signed out): nothing is moved', async () => {
  const w = await world();
  await w.start();
  await w.agyRenews();
  await rm(w.ownerFile);
  await expect(w.start()).rejects.toBeDefined();
  expect((await lstat(w.place())).isFile()).toBe(true);
  expect(await exists(join(dirname(w.place()), ASIDE))).toBe(false);
});

test('died after the move and before the link: nothing at the name, the next start simply links', async () => {
  const w = await world();
  await w.start();
  await w.agyRenews();
  await rename(w.place(), join(dirname(w.place()), ASIDE));
  expect(await exists(w.place())).toBe(false);
  expect(await w.start()).toEqual({ ok: true });
  expect(await isLink(w.place())).toBe(true);
});

test('two ferrets renewed at once all start; two starts of one ferret at once leave the link standing', async () => {
  const w = await world();
  await w.start();
  await w.start(SECOND);
  await w.agyRenews();
  await w.agyRenews(SECOND);
  expect(await Promise.all([w.start(), w.start(SECOND)])).toEqual([{ ok: true }, { ok: true }]);
  await w.agyRenews();
  const both = await Promise.all([w.start(), w.start()]);
  expect(both.some(result => result.ok)).toBe(true);
  expect(await isLink(w.place())).toBe(true);
});

/** A process of this ferret's home, started like a survivor of an old daemon: HOME set, a program of this name. */
async function runningAs(w: Awaited<ReturnType<typeof world>>, program: string, ferret: FerretId = w.base.ferret) {
  const bin = join(w.parent, 'bin');
  await mkdir(bin, { recursive: true });
  // A program of this NAME that stays alive: a link to this test's own runtime (a copy of `sleep` is a multi-call binary that refuses an
  // unknown name and exits at once).
  await symlink(process.execPath, join(bin, program));
  const child = Bun.spawn([join(bin, program), '-e', 'setTimeout(() => {}, 300000)'], {
    env: { HOME: at(w.root(ferret), 'home'), PATH: '/nonexistent' },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  survivors.push({ kill: () => child.kill('SIGKILL') });
  // The program's own name is the process's name once it has exec'd.
  for (let waited = 0; waited < 5_000; waited += 25) {
    if ((await readFile(`/proc/${child.pid}/comm`, 'utf8').catch(() => '')).trim() === program.slice(0, 15)) break;
    await Bun.sleep(25);
  }
  return child;
}

test('a REAL agy-named process with this ferret’s HOME (a survivor of the old daemon): refused with its name and number, nothing moved; once it ends the start passes', async () => {
  const w = await world();
  await w.start();
  await w.agyRenews();
  const survivor = await runningAs(w, 'agy');
  const refused = await w.start();
  expect(refused).toEqual({
    ok: false,
    message: `Antigravity renewed its sign-in in this ferret's home, and an Antigravity of this ferret (agy, number ${survivor.pid}) may still be running. Stop it, then start the ferret again. Nothing was changed.`,
  });
  expect((await lstat(w.place())).isFile()).toBe(true);
  expect(await exists(join(dirname(w.place()), ASIDE))).toBe(false);
  survivor.kill('SIGKILL');
  await survivor.exited;
  expect(await w.start()).toEqual({ ok: true });
});

test('a left-over child with this HOME that is NOT agy does not strand the ferret; an agy of another ferret does not either', async () => {
  const w = await world();
  await w.start();
  await w.start(SECOND);
  await w.agyRenews();
  await runningAs(w, 'devserver');
  await runningAs(w, 'agy', SECOND);
  expect(await w.start()).toEqual({ ok: true });
});

test('on a REAL /proc with this user’s own systemd and (sd-pam): the cure still cures', async () => {
  const w = await world();
  await w.start();
  await w.agyRenews();
  // The premise: processes of this user whose environment cannot be read (nothing of it is read or printed).
  let unreadable = 0;
  for (const entry of await Array.fromAsync(new Bun.Glob('[0-9]*').scan({ cwd: '/proc', onlyFiles: false }))) {
    const owned = (await stat(`/proc/${entry}`).catch(() => undefined))?.uid === process.getuid?.();
    if (
      owned &&
      (await readFile(`/proc/${entry}/environ`).then(
        () => false,
        () => true,
      ))
    )
      unreadable += 1;
  }
  console.log(`TABLE|real /proc|processes of this user with an unreadable environment: ${unreadable}`);
  expect(await w.start()).toEqual({ ok: true });
});

const gives = (programs: string[], home: 'inside' | 'elsewhere' | 'unreadable') => {
  const uid = process.getuid?.() ?? 0;
  return {
    pids: async () => [11, 12],
    look: async (pid: number) =>
      pid === 11 ? { owner: uid, programs, home } : { owner: uid, programs: ['systemd'], home: 'unreadable' as const },
  };
};

test('by the table: unreadable systemd and (sd-pam) are cured; an agy of this HOME, an unreadable agy and a process nothing can be read of are refused', async () => {
  const cases: { name: string; table: NonNullable<Table>; ok: boolean }[] = [
    { name: 'only unreadable systemd and (sd-pam)', table: gives(['(sd-pam)'], 'unreadable'), ok: true },
    { name: 'agy of another home', table: gives(['agy'], 'elsewhere'), ok: true },
    { name: 'agy of this home', table: gives(['agy'], 'inside'), ok: false },
    { name: 'agy whose environment cannot be read', table: gives(['agy'], 'unreadable'), ok: false },
    { name: 'a process nothing can be read of', table: gives([], 'unreadable'), ok: false },
    { name: 'a process that is not agy with this HOME', table: gives(['node'], 'inside'), ok: true },
    {
      name: '/proc itself unreadable',
      table: { pids: async () => Promise.reject(new Error('no /proc')), look: async () => undefined },
      ok: false,
    },
  ];
  for (const one of cases) {
    const w = await world(one.table);
    await w.start();
    await w.agyRenews();
    const result = await w.start();
    expect([one.name, result.ok]).toEqual([one.name, one.ok]);
    if (!one.ok) {
      expect((await lstat(w.place())).isFile()).toBe(true);
      expect(await exists(join(dirname(w.place()), ASIDE))).toBe(false);
    }
  }
});

/**
 * THE INSTALLED agy is not called agy: Ferretry unpacks it as <downloads>/<key>/<version>/<member> (its file is "antigravity"). The path below
 * is built from the plugin's own facts, so a new member name, key, or folder turns these rows red. A REAL program of that path (a copy of a
 * shell that waits on its input; a link would show the runtime's path instead), with this ferret's HOME.
 */
async function runningInstalled(w: Awaited<ReturnType<typeof world>>, version: string, where?: string) {
  const file =
    where ??
    join(
      w.parent,
      'private',
      internalRootFolder('antigravity', 'downloads'),
      ANTIGRAVITY_PROGRAM.key,
      version,
      ANTIGRAVITY_MEMBER,
    );
  await mkdir(dirname(file), { recursive: true });
  await copyFile(Bun.which('bash') as string, file);
  await chmod(file, 0o755);
  const child = Bun.spawn([file, '-c', 'read -t 300 line'], {
    env: { HOME: at(w.root(), 'home'), PATH: '/nonexistent' },
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  survivors.push({ kill: () => child.kill('SIGKILL') });
  for (let waited = 0; waited < 5_000; waited += 25) {
    if ((await readlink(`/proc/${child.pid}/exe`).catch(() => '')).startsWith(file)) break;
    await Bun.sleep(25);
  }
  return { child, file };
}
const MAY_RUN = (pid: number) =>
  `Antigravity renewed its sign-in in this ferret's home, and an Antigravity of this ferret (antigravity, number ${pid}) may still be running. Stop it, then start the ferret again. Nothing was changed.`;

test('the INSTALLED agent (its file is called antigravity, in Ferretry’s own downloads folder) is found: refused, named; also once its file was replaced, and in an older version', async () => {
  const w = await world();
  await w.start();
  await w.agyRenews();
  const now = await runningInstalled(w, ANTIGRAVITY_PROGRAM.version);
  expect(await w.start()).toEqual({ ok: false, message: MAY_RUN(now.child.pid) });
  await unlink(now.file);
  expect(await w.start()).toEqual({ ok: false, message: MAY_RUN(now.child.pid) });
  expect((await lstat(w.place())).isFile()).toBe(true);
  expect(await exists(join(dirname(w.place()), ASIDE))).toBe(false);
  now.child.kill('SIGKILL');
  await now.child.exited;
  const older = await runningInstalled(w, '0.0.1');
  expect(await w.start()).toEqual({ ok: false, message: MAY_RUN(older.child.pid) });
  older.child.kill('SIGKILL');
  await older.child.exited;
  expect(await w.start()).toEqual({ ok: true });
});

test('an editor that is called antigravity somewhere else does not strand the ferret, and neither does a table row of one whose environment cannot be read', async () => {
  const w = await world();
  await w.start();
  await w.agyRenews();
  await runningInstalled(w, ANTIGRAVITY_PROGRAM.version, join(w.parent, 'editor', 'antigravity'));
  expect(await w.start()).toEqual({ ok: true });
  const uid = process.getuid?.() ?? 0;
  const hidden = await world({
    pids: async () => [11],
    look: async () => ({
      owner: uid,
      programs: ['antigravity'],
      path: '/opt/editor/antigravity',
      home: 'unreadable' as const,
    }),
  });
  await hidden.start();
  await hidden.agyRenews();
  expect(await hidden.start()).toEqual({ ok: true });
});
