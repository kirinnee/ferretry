/**
 * Shared credentials: `RootsPort.shareCredential` mints ONE sign-in file of the `credentials` root's owner (Logins), bound
 * to one receiving plugin (`codex`), and `RootHandle.linkCredential` makes ONE symlink to it in the receiver's own
 * agent home. On the real roots port and a real disk, with the sign-in file pinned by inode as Logins' manifest pins it.
 * Who may mint, who may place and where, that the file must still be the one minted, and that nothing else the private
 * fence refuses is widened.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { err } from '@ferretry/std';
import type { FencedPath, WorkFolders } from '../../../contract/bound.ts';
import type { FerretId } from '../../../contract/ids.ts';
import { defineState } from '../../../contract/define.ts';
import type { RootHandle, RootName, RootsPort, SharedCredential } from '../../../contract/ports.ts';
import { type HostFs, type OpenedDirectory, nodeFs } from '../../../host/adapters/node-fs.ts';
import { ensureInternalRootBases, RootError, rootsPortFor } from '../../../host/roots.ts';
import {
  credentialFileListed,
  credentialHomeLinkVerdict,
  hostCodexHomeOf,
  inCredentialHome,
  PlacedCredentialLinks,
  placedLinkMoveVerdict,
} from '../../../host/shared-credentials.ts';
import { SharedTreeError } from '../../../host/shared-trees.ts';

const CREDENTIALS = defineState({ name: 'credentials', path: 'credentials/*', store: 'opaque', format: 1 });
/** Logins' manifest: `privacy.private: ['credentials']` composes to this pinned place. */
const PRIVATE = ['state/logins/credentials'];

const parents: string[] = [];
afterEach(async () => {
  beforeSymlink = undefined;
  beforeReadlink = undefined;
  afterSymlink = undefined;
  afterReadlink = undefined;
  beforeRename = undefined;
  beforeUnlink = undefined;
  observeFs = undefined;
  withoutDescriptor = false;
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const baseFs = nodeFs(() => crypto.randomUUID());
/** A hook run just before the kernel makes a symlink: where a test swaps the source after the kernel judged it. */
let beforeSymlink: undefined | (() => Promise<void>);
let beforeReadlink: undefined | (() => Promise<void>);
let afterSymlink: undefined | (() => Promise<void>);
let afterReadlink: undefined | ((path: string) => Promise<void>);
let beforeRename: undefined | ((from: string, to: string) => Promise<void>);
let beforeUnlink: undefined | (() => Promise<void>);
let observeFs: undefined | ((operation: string, path: string) => void);
let withoutDescriptor = false;
function noPaths(folder: OpenedDirectory): OpenedDirectory {
  return {
    ...folder,
    entryPath: () => undefined,
    openChild: async (leaf, make) => {
      const child = await folder.openChild(leaf, make);
      return { ...child, folder: noPaths(child.folder) };
    },
  };
}
const fs: HostFs = {
  ...baseFs,
  openDirectory: async path => {
    const folder = await baseFs.openDirectory(path);
    return withoutDescriptor && /\/state\/(antigravity|codex)\/agent-homes/.test(path) ? noPaths(folder) : folder;
  },
  realpath: async path => {
    observeFs?.('realpath', path);
    return await baseFs.realpath(path);
  },
  identity: async path => {
    observeFs?.('identity', path);
    return await baseFs.identity(path);
  },
  openRead: async path => {
    observeFs?.('openRead', path);
    return await baseFs.openRead(path);
  },
  readlink: async path => {
    await beforeReadlink?.();
    const target = await baseFs.readlink(path);
    await afterReadlink?.(path);
    return target;
  },
  rename: async (from, to) => {
    await beforeRename?.(from, to);
    await baseFs.rename(from, to);
  },
  unlink: async path => {
    await beforeUnlink?.();
    await baseFs.unlink(path);
  },
  symlink: async (target, path) => {
    await beforeSymlink?.();
    await baseFs.symlink(target, path);
    await afterSymlink?.();
  },
};

interface PortOptions {
  readonly shareCredentials?: readonly string[];
  /** The Codex home the kernel names for a host sign-in; `null` names none. Default: the world's fake one. */
  readonly hostCodexHome?: string | null;
  readonly hostAntigravityHome?: string | null;
}

/** A home with login `work`'s fake `auth.json`, pinned the way Logins' manifest pins it. */
async function world() {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-shared-creds-`));
  parents.push(parent);
  const home = `${parent}/home`;
  await mkdir(`${home}/state/logins/credentials/work`, { recursive: true, mode: 0o700 });
  await writeFile(`${home}/state/logins/credentials/work/auth.json`, '{"fake":"tokens"}\n', { mode: 0o600 });
  await ensureInternalRootBases(fs, { home, plugin: 'logins' }, ['credentials', 'agent-homes']);
  for (const plugin of ['codex', 'skills', 'claude-code', 'antigravity'])
    await ensureInternalRootBases(fs, { home, plugin }, ['agent-homes']);
  // The person's own Codex home: a fixture OUTSIDE the state home, never the real one.
  const hostHome = `${parent}/host/.codex`;
  await mkdir(hostHome, { recursive: true, mode: 0o700 });
  await writeFile(`${hostHome}/auth.json`, '{"fake":"host"}\n', { mode: 0o600 });
  const hostAntigravityHome = `${parent}/host/.gemini/antigravity-cli`;
  await mkdir(hostAntigravityHome, { recursive: true, mode: 0o700 });
  const hostAntigravityFile = `${hostAntigravityHome}/antigravity-oauth-token-unified`;
  await writeFile(hostAntigravityFile, 'fake agy credential', { mode: 0o600 });
  const workFolders: WorkFolders = { folderOf: () => undefined, check: () => err('outside') };
  const stops: (() => void)[] = [];
  const port = (plugin: string, declared: readonly RootName[], options: PortOptions = {}): RootsPort =>
    rootsPortFor(fs, { home, plugin, worktrees: `${home}-worktrees` }, declared, () => workFolders, {
      ...(options.shareCredentials === undefined ? {} : { shareCredentials: options.shareCredentials }),
      hostCodexHome: () => (options.hostCodexHome === null ? undefined : (options.hostCodexHome ?? hostHome)),
      hostAntigravityHome: () =>
        options.hostAntigravityHome === null ? undefined : (options.hostAntigravityHome ?? hostAntigravityHome),
      stateFiles: [CREDENTIALS],
      privateFiles: PRIVATE,
      onStop: fn => stops.push(fn),
    });
  const logins = port('logins', ['credentials', 'agent-homes'], { shareCredentials: ['auth.json'] });
  const codex = port('codex', ['agent-homes']);
  const skills = port('skills', ['agent-homes']);
  const canonical = `${home}/state/logins/credentials/work/auth.json`;
  return {
    parent,
    home,
    swapBeforeLink: (swap: () => Promise<void>) => {
      beforeSymlink = swap;
    },
    port,
    logins,
    codex,
    skills,
    canonical,
    hostHome,
    hostFile: `${hostHome}/auth.json`,
    hostAntigravityFile,
    stopLogins: () => {
      for (const fn of stops.splice(0)) fn();
    },
    /** A ferret's own home, scoped the way the Codex harness scopes it. */
    homeOf: (root: RootsPort, ferret = 'f1'): RootHandle =>
      root.root('agent-homes', { ferret: ferret as FerretId, subfolder: ferret }),
    homePath: (plugin: string, ferret = 'f1') => `${home}/state/${plugin}/agent-homes/${ferret}`,
  };
}
type World = Awaited<ReturnType<typeof world>>;

const AGY_FILE = 'antigravity-oauth-token-unified';
const AGY_PLACE = `home/.gemini/antigravity-cli/${AGY_FILE}`;
const agySource = { host: 'antigravity', file: AGY_FILE, receiver: 'antigravity' } as const;

describe('host Antigravity sign-in shared in place', () => {
  const agy = (w: World) => ({
    logins: w.port('logins', ['credentials'], { shareCredentials: [AGY_FILE] }),
    home: w.homeOf(w.port('antigravity', ['agent-homes'])),
  });

  test('credential placement fails closed without descriptor paths', async () => {
    const w = await world();
    const { logins, home } = agy(w);
    await home.makeDirectory(resolved(home, 'home/.gemini/antigravity-cli'), { mode: 0o700 });
    const credential = await logins.shareCredential(agySource);
    withoutDescriptor = true;
    const attempt = home.linkCredential(credential, resolved(home, AGY_PLACE));
    await expect(attempt).rejects.toThrow('Credential links require descriptor paths');
    expect(await refusalOf(attempt)).toBe('root:no_descriptor_reach');
    await expect(lstat(`${w.homePath('antigravity')}/${AGY_PLACE}`)).rejects.toThrow();
  });

  test('R2 cleanup: a replacement after the last link check survives removal', async () => {
    const w = await world();
    const { logins, home } = agy(w);
    await home.makeDirectory(resolved(home, 'home/.gemini/antigravity-cli'), { mode: 0o700 });
    const at = `${w.homePath('antigravity')}/${AGY_PLACE}`;
    const credential = await logins.shareCredential(agySource);
    // Change the source after identifying our link, then replace the vendor's well-known name between
    // cleanup's last link-text check and its actual unlink. Only a quarantined unlink preserves that replacement.
    afterReadlink = async () => {
      afterReadlink = undefined;
      await rename(w.hostAntigravityFile, `${w.hostAntigravityFile}.saved`);
      await writeFile(w.hostAntigravityFile, 'fake refreshed credential', { mode: 0o600 });
    };
    let removed = false;
    beforeUnlink = async () => {
      beforeUnlink = undefined;
      removed = true;
      await rm(at, { force: true });
      await writeFile(at, 'replacement', { mode: 0o600 });
    };
    expect(await refusalOf(home.linkCredential(credential, resolved(home, AGY_PLACE)))).toBe('root:changed');
    expect(removed).toBe(true);
    expect(await readFile(at, 'utf8')).toBe('replacement');
  });

  test('R2 cleanup: a replacement captured by quarantine is preserved without unlinking it', async () => {
    const w = await world();
    const { logins, home } = agy(w);
    await home.makeDirectory(resolved(home, 'home/.gemini/antigravity-cli'), { mode: 0o700 });
    const at = `${w.homePath('antigravity')}/${AGY_PLACE}`;
    const credential = await logins.shareCredential(agySource);
    afterReadlink = async () => {
      afterReadlink = undefined;
      await rename(w.hostAntigravityFile, `${w.hostAntigravityFile}.saved`);
      await writeFile(w.hostAntigravityFile, 'fake refreshed credential', { mode: 0o600 });
    };
    let quarantined: string | undefined;
    beforeRename = async (from, to) => {
      if (!from.endsWith(`/${AGY_FILE}`)) return;
      beforeRename = undefined;
      quarantined = to.slice(to.lastIndexOf('/') + 1);
      await rm(at);
      await writeFile(at, 'replacement', { mode: 0o600 });
    };
    expect(await refusalOf(home.linkCredential(credential, resolved(home, AGY_PLACE)))).toBe('root:changed');
    expect(quarantined).toBeDefined();
    const folder = at.slice(0, at.lastIndexOf('/'));
    expect(await readdir(folder)).toContain(quarantined as string);
    expect(await readFile(`${folder}/${quarantined}`, 'utf8')).toBe('replacement');
  });

  test('R2 proof: an unrelated destination symlink is refused without following or opening its target', async () => {
    const w = await world();
    const { logins, home } = agy(w);
    await home.makeDirectory(resolved(home, 'home/.gemini/antigravity-cli'), { mode: 0o700 });
    const at = `${w.homePath('antigravity')}/${AGY_PLACE}`;
    const other = `${w.parent}/unrelated`;
    await writeFile(other, 'unrelated');
    const observed: string[] = [];
    observeFs = (operation, path) => {
      if (
        path === other ||
        (operation === 'realpath' && path.endsWith(`/${AGY_FILE}`) && path !== w.hostAntigravityFile)
      )
        observed.push(`${operation}:${path}`);
    };
    afterSymlink = async () => {
      afterSymlink = undefined;
      await rm(at);
      await symlink(other, at);
    };
    expect(
      await refusalOf(home.linkCredential(await logins.shareCredential(agySource), resolved(home, AGY_PLACE))),
    ).toBe('root:changed');
    expect(await readlink(at)).toBe(other);
    expect(observed).toEqual([]);
  });

  for (const replacement of ['file', 'link'] as const)
    test(`a failed fresh proof preserves a replacement ${replacement} at the destination`, async () => {
      const w = await world();
      const { logins, home } = agy(w);
      await home.makeDirectory(resolved(home, 'home/.gemini/antigravity-cli'), { mode: 0o700 });
      const at = `${w.homePath('antigravity')}/${AGY_PLACE}`;
      const other = `${w.parent}/other`;
      await writeFile(other, 'unrelated');
      afterSymlink = async () => {
        afterSymlink = undefined;
        await rm(at);
        if (replacement === 'file') await writeFile(at, 'replacement');
        else await symlink(other, at);
      };
      expect(
        await refusalOf(home.linkCredential(await logins.shareCredential(agySource), resolved(home, AGY_PLACE))),
      ).toBe('root:changed');
      if (replacement === 'file') expect(await readFile(at, 'utf8')).toBe('replacement');
      else expect(await readlink(at)).toBe(other);
    });

  test('a parent swapped after placement cannot redirect cleanup or retain a misplaced credential', async () => {
    const w = await world();
    const { logins, home } = agy(w);
    const folder = `${w.homePath('antigravity')}/home/.gemini/antigravity-cli`;
    const moved = `${w.parent}/moved`;
    const outside = `${w.parent}/outside`;
    await home.makeDirectory(resolved(home, 'home/.gemini/antigravity-cli'), { mode: 0o700 });
    await mkdir(outside);
    await writeFile(`${outside}/${AGY_FILE}`, 'keep me');
    afterSymlink = async () => {
      afterSymlink = undefined;
      await rename(folder, moved);
      await symlink(outside, folder);
    };
    expect(
      await refusalOf(home.linkCredential(await logins.shareCredential(agySource), resolved(home, AGY_PLACE))),
    ).toBe('root:changed');
    expect(await readFile(`${outside}/${AGY_FILE}`, 'utf8')).toBe('keep me');
    await expect(lstat(`${moved}/${AGY_FILE}`)).rejects.toThrow();
  });

  test('links exactly the private HOME token, preserves rename refresh, and revives idempotently', async () => {
    const w = await world();
    const { logins, home } = agy(w);
    const place = resolved(home, AGY_PLACE);
    await home.makeDirectory(resolved(home, 'home/.gemini/antigravity-cli'), { mode: 0o700 });
    await home.linkCredential(await logins.shareCredential(agySource), place);
    const at = `${w.homePath('antigravity')}/${AGY_PLACE}`;
    expect(await readlink(at)).toBe(w.hostAntigravityFile);
    expect((await lstat(at)).isSymbolicLink()).toBe(true);
    await writeFile(`${w.hostAntigravityFile}.new`, 'fake refreshed credential');
    await rename(`${w.hostAntigravityFile}.new`, w.hostAntigravityFile);
    expect(await realpath(at)).toBe(w.hostAntigravityFile);
    expect((await stat(at)).ino).toBe((await stat(w.hostAntigravityFile)).ino);
    await home.linkCredential(await logins.shareCredential(agySource), place);
    expect(await readlink(at)).toBe(w.hostAntigravityFile);
    expect(await refusalOf(home.readText(place))).toBe('root:link_escape');
    expect(await refusalOf(home.readBytes(place))).toBe('root:link_escape');
  });

  test('a later host-side symlink retargets the running child; a new mint refuses it', async () => {
    const w = await world();
    const { logins, home } = agy(w);
    const place = resolved(home, AGY_PLACE);
    await home.makeDirectory(resolved(home, 'home/.gemini/antigravity-cli'), { mode: 0o700 });
    await home.linkCredential(await logins.shareCredential(agySource), place);
    const other = `${w.parent}/host/.gemini/other-file`;
    await writeFile(other, 'unrelated owner file');
    await rm(w.hostAntigravityFile);
    await symlink(other, w.hostAntigravityFile);
    expect((await stat(place)).ino).toBe((await stat(other)).ino);
    expect(await refusalOf(logins.shareCredential(agySource))).toBe('not_own');
  });

  test('refuses another receiver, filename, destination, and an absent host sign-in', async () => {
    const w = await world();
    const { logins, home } = agy(w);
    expect(await refusalOf(logins.shareCredential({ ...agySource, receiver: 'codex' }))).toBe('not_own');
    expect(await refusalOf(logins.shareCredential({ ...agySource, file: 'auth.json' }))).toBe('not_permitted');
    const credential = await logins.shareCredential(agySource);
    expect(await refusalOf(w.homeOf(w.codex).linkCredential(credential, resolved(w.homeOf(w.codex), AGY_PLACE)))).toBe(
      'not_receiver',
    );
    for (const wrong of [AGY_FILE, `home/${AGY_FILE}`, `other/${AGY_PLACE}`])
      expect(await refusalOf(home.linkCredential(credential, resolved(home, wrong)))).toBe('root:outside');
    await rm(w.hostAntigravityFile);
    expect(await refusalOf(logins.shareCredential(agySource))).toBe('absent');
  });

  test('does not overwrite an existing token or follow a linked parent', async () => {
    const w = await world();
    const { logins, home } = agy(w);
    const folder = `${w.homePath('antigravity')}/home/.gemini/antigravity-cli`;
    await mkdir(folder, { recursive: true });
    await writeFile(`${folder}/${AGY_FILE}`, 'unrelated');
    // A file that is not what agy writes itself (mode 0644 here, not 0600) is refused as before, with its own reason; a plain 0600 file is
    // moved aside instead (antigravity's renewed-sign-in rows).
    expect(
      await refusalOf(home.linkCredential(await logins.shareCredential(agySource), resolved(home, AGY_PLACE))),
    ).toBe('root:sign_in_not_plain');
    await rm(folder, { recursive: true });
    await mkdir(`${w.parent}/outside`);
    await symlink(`${w.parent}/outside`, folder);
    expect(
      await refusalOf(home.linkCredential(await logins.shareCredential(agySource), resolved(home, AGY_PLACE))),
    ).toStartWith('root:');
    await expect(lstat(`${w.parent}/outside/${AGY_FILE}`)).rejects.toThrow();
  });

  test('only the existing host onboarding record is linked, with no generated consent', async () => {
    const w = await world();
    const logins = w.port('logins', ['credentials'], { shareCredentials: [AGY_FILE, 'onboarding.json'] });
    const home = w.homeOf(w.port('antigravity', ['agent-homes']));
    const source = { ...agySource, file: 'onboarding.json' };
    expect(await refusalOf(logins.shareCredential(source))).toBe('absent');
    const parent = w.hostAntigravityFile.slice(0, w.hostAntigravityFile.lastIndexOf('/'));
    await mkdir(`${parent}/cache`, { mode: 0o700 });
    expect(await refusalOf(logins.shareCredential(source))).toBe('absent');
    await writeFile(`${parent}/cache/onboarding.json`, '{"onboardingComplete":false}');
    await home.makeDirectory(resolved(home, 'home/.gemini/antigravity-cli/cache'), { mode: 0o700 });
    const placement = 'home/.gemini/antigravity-cli/cache/onboarding.json';
    await home.linkCredential(await logins.shareCredential(source), resolved(home, placement));
    expect(await readlink(`${w.homePath('antigravity')}/${placement}`)).toBe(`${parent}/cache/onboarding.json`);
    await home.linkCredential(await logins.shareCredential(source), resolved(home, placement));
    expect(await refusalOf(home.readText(resolved(home, placement)))).toBe('root:link_escape');
    expect(await refusalOf(logins.shareCredential({ ...source, file: 'settings.json' }))).toBe('not_permitted');
  });

  test('a source swapped during reuse fails its proof and takes back only the matching link', async () => {
    const w = await world();
    const { logins, home } = agy(w);
    await home.makeDirectory(resolved(home, 'home/.gemini/antigravity-cli'), { mode: 0o700 });
    const place = resolved(home, AGY_PLACE);
    await home.linkCredential(await logins.shareCredential(agySource), place);
    const credential = await logins.shareCredential(agySource);
    beforeReadlink = async () => {
      beforeReadlink = undefined;
      await writeFile(`${w.hostAntigravityFile}.new`, 'fake new identity');
      await rename(`${w.hostAntigravityFile}.new`, w.hostAntigravityFile);
    };
    expect(await refusalOf(home.linkCredential(credential, place))).toBe('root:changed');
    await expect(lstat(`${w.homePath('antigravity')}/${AGY_PLACE}`)).rejects.toThrow();
    expect((await stat(w.hostAntigravityFile)).isFile()).toBe(true);
    await home.linkCredential(await logins.shareCredential(agySource), place);
    expect(await readlink(`${w.homePath('antigravity')}/${AGY_PLACE}`)).toBe(w.hostAntigravityFile);
  });
});

const resolved = (root: RootHandle, path: string): FencedPath => {
  const answer = root.resolve(path);
  if (!answer.ok) throw new Error(answer.error);
  return answer.value;
};

const mint = async (w: World, over: Partial<{ folder: string; file: string; receiver: string }> = {}) =>
  await w.logins.shareCredential({ folder: 'work', file: 'auth.json', receiver: 'codex', ...over });

const refusalOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return 'none';
  } catch (error) {
    if (error instanceof SharedTreeError) return error.refusal;
    if (error instanceof RootError) return `root:${error.refusal}`;
    throw error;
  }
};

describe('RootsPort.shareCredential: who may mint, from what', () => {
  test('1: a plugin other than logins that declares shareCredentials and credentials mints nothing', async () => {
    const w = await world();
    const impostor = w.port('skills', ['credentials'], { shareCredentials: ['auth.json'] });
    expect(await refusalOf(impostor.shareCredential({ folder: 'work', file: 'auth.json', receiver: 'codex' }))).toBe(
      'not_permitted',
    );
    // and its credentials root is not even holdable
    expect(() => impostor.root('credentials')).toThrow();
  });

  test('2: logins without shareCredentials, or a file the list does not name, mints nothing', async () => {
    const w = await world();
    const none = w.port('logins', ['credentials']);
    expect(await refusalOf(none.shareCredential({ folder: 'work', file: 'auth.json', receiver: 'codex' }))).toBe(
      'not_permitted',
    );
    const listed = w.port('logins', ['credentials'], { shareCredentials: ['auth.json'] });
    await writeFile(`${w.home}/state/logins/credentials/work/other.json`, '{}', { mode: 0o600 });
    for (const file of ['other.json', '*', '', 'auth.json/..', '../auth.json'])
      expect(await refusalOf(listed.shareCredential({ folder: 'work', file, receiver: 'codex' }))).toBe(
        'not_permitted',
      );
    // a star in the list matches nothing
    const star = w.port('logins', ['credentials'], { shareCredentials: ['*'] });
    expect(await refusalOf(star.shareCredential({ folder: 'work', file: 'auth.json', receiver: 'codex' }))).toBe(
      'not_permitted',
    );
    // logins must also have declared the credentials root
    const undeclared = w.port('logins', ['agent-homes'], { shareCredentials: ['auth.json'] });
    expect(await refusalOf(undeclared.shareCredential({ folder: 'work', file: 'auth.json', receiver: 'codex' }))).toBe(
      'not_permitted',
    );
  });

  test('3: a folder that is not one plain segment, or a file that is a link, a folder or has two names, is refused', async () => {
    const w = await world();
    for (const folder of ['..', 'a/b', '', '.', '/work']) expect(await refusalOf(mint(w, { folder }))).toBe('not_own');
    for (const receiver of ['', 'a/b', '..']) expect(await refusalOf(mint(w, { receiver }))).toBe('not_own');
    expect(await refusalOf(mint(w, { folder: 'missing' }))).toBe('absent');
    // a symlink at the file's name
    await mkdir(`${w.home}/state/logins/credentials/linked`, { mode: 0o700 });
    await symlink(w.canonical, `${w.home}/state/logins/credentials/linked/auth.json`);
    expect(await refusalOf(mint(w, { folder: 'linked' }))).toBe('not_own');
    // a directory at the file's name
    await mkdir(`${w.home}/state/logins/credentials/dir/auth.json`, { recursive: true, mode: 0o700 });
    expect(await refusalOf(mint(w, { folder: 'dir' }))).toBe('not_own');
    // a file with a second hard link
    await mkdir(`${w.home}/state/logins/credentials/twice`, { mode: 0o700 });
    await link(w.canonical, `${w.home}/state/logins/credentials/twice/auth.json`);
    expect(await refusalOf(mint(w, { folder: 'twice' }))).toBe('not_own');
    // a login folder that is itself a link
    await symlink(`${w.home}/state/logins/credentials/work`, `${w.home}/state/logins/credentials/alias`);
    expect(await refusalOf(mint(w, { folder: 'alias' }))).toBe('not_own');
    // a file that is not there
    await mkdir(`${w.home}/state/logins/credentials/empty`, { mode: 0o700 });
    expect(await refusalOf(mint(w, { folder: 'empty' }))).toBe('absent');
  });
});

describe('a shared credential is unforgeable, bound to its receiver, and lives as long as its minter', () => {
  test('4: a forged object, a spread copy and a JSON round trip open nothing, and the JSON names only the file', async () => {
    const w = await world();
    const credential = await mint(w);
    const home = w.homeOf(w.codex);
    expect(JSON.stringify(credential)).toBe('{"credential":"auth.json"}');
    expect(Object.keys(credential)).toEqual([]);
    expect(Object.isFrozen(credential)).toBe(true);
    expect(JSON.stringify(credential)).not.toContain(w.home);
    expect(JSON.stringify(credential)).not.toContain('work');
    for (const fake of [
      {},
      { ...credential },
      JSON.parse(JSON.stringify(credential)),
      null,
      'auth.json',
    ] as unknown as SharedCredential[])
      expect(await refusalOf(home.linkCredential(fake, resolved(home, 'auth.json')))).toBe('not_shared');
    await expect(lstat(`${w.homePath('codex')}/auth.json`)).rejects.toThrow();
  });

  test('4: the minter’s stop revokes every credential it minted', async () => {
    const w = await world();
    const credential = await mint(w);
    const home = w.homeOf(w.codex);
    w.stopLogins();
    expect(await refusalOf(home.linkCredential(credential, resolved(home, 'auth.json')))).toBe('not_shared');
  });

  test('5: another plugin’s agent-homes handle given a credential bound to codex is refused not_receiver', async () => {
    const w = await world();
    const credential = await mint(w);
    for (const other of [w.skills, w.port('claude-code', ['agent-homes']), w.logins]) {
      const home = w.homeOf(other);
      expect(await refusalOf(home.linkCredential(credential, resolved(home, 'auth.json')))).toBe('not_receiver');
    }
    await expect(lstat(`${w.homePath('skills')}/auth.json`)).rejects.toThrow();
  });

  test('a destination that is not agent-homes is refused before the credential is opened', async () => {
    const w = await world();
    const credential = await mint(w);
    const creds = w.logins.root('credentials');
    expect(await refusalOf(creds.linkCredential(credential, resolved(creds, 'work/auth2.json')))).toBe('not_internal');
    expect(await refusalOf(creds.linkCredential({} as SharedCredential, resolved(creds, 'x')))).toBe('not_internal');
  });
});

describe('RootHandle.linkCredential: where it may land', () => {
  for (const source of ['owned', 'host'] as const)
    test(`R2 compatibility: Codex ${source} placement and revive keep the checked-path fallback`, async () => {
      const w = await world();
      const home = w.homeOf(w.codex);
      const fresh = async () =>
        source === 'owned'
          ? await mint(w)
          : await w.logins.shareCredential({ host: 'codex', file: 'auth.json', receiver: 'codex' });
      const expected = source === 'owned' ? w.canonical : w.hostFile;
      await home.makeDirectory(resolved(home, '.'), { mode: 0o700 });
      withoutDescriptor = true;
      await home.linkCredential(await fresh(), resolved(home, 'auth.json'));
      const at = `${w.homePath('codex')}/auth.json`;
      expect(await readlink(at)).toBe(expected);
      // Codex clears its previous auth link before placing a freshly minted credential on revive.
      await home.unlink(resolved(home, 'auth.json'));
      await home.linkCredential(await fresh(), resolved(home, 'auth.json'));
      expect(await readlink(at)).toBe(expected);
    });

  test('6: a handle not scoped to a subfolder, a nested path or another name is refused outside', async () => {
    const w = await world();
    const credential = await mint(w);
    const unscoped = w.codex.root('agent-homes');
    expect(await refusalOf(unscoped.linkCredential(credential, resolved(unscoped, 'auth.json')))).toBe('root:outside');
    expect(await refusalOf(unscoped.linkCredential(credential, resolved(unscoped, 'f1/auth.json')))).toBe(
      'root:outside',
    );
    const home = w.homeOf(w.codex);
    expect(await refusalOf(home.linkCredential(credential, resolved(home, 'sub/auth.json')))).toBe('root:outside');
    expect(await refusalOf(home.linkCredential(credential, resolved(home, 'other.json')))).toBe('root:outside');
    expect(await refusalOf(home.linkCredential(credential, resolved(home, '.')))).toBe('root:outside');
    // a path that tries to climb out of the home
    expect(await refusalOf(home.linkCredential(credential, '../g/auth.json' as FencedPath))).toStartWith('root:');
    await expect(lstat(`${w.homePath('codex')}/auth.json`)).rejects.toThrow();
    await expect(lstat(`${w.homePath('codex')}/sub`)).rejects.toThrow();
  });

  test('6: an existing leaf (a file, a link, a folder) is refused and left as it was', async () => {
    const w = await world();
    const credential = await mint(w);
    const home = w.homeOf(w.codex);
    await mkdir(w.homePath('codex'), { recursive: true, mode: 0o700 });
    await writeFile(`${w.homePath('codex')}/auth.json`, 'stale');
    expect(await refusalOf(home.linkCredential(credential, resolved(home, 'auth.json')))).toBe('root:outside');
    expect(await readFile(`${w.homePath('codex')}/auth.json`, 'utf8')).toBe('stale');
    await rm(`${w.homePath('codex')}/auth.json`);
    await symlink(`${w.parent}/elsewhere`, `${w.homePath('codex')}/auth.json`);
    expect(await refusalOf(home.linkCredential(credential, resolved(home, 'auth.json')))).toBe('root:outside');
    expect(await readlink(`${w.homePath('codex')}/auth.json`)).toBe(`${w.parent}/elsewhere`);
  });

  test('a home that is itself a link is refused, and nothing is written through it', async () => {
    const w = await world();
    const credential = await mint(w);
    await mkdir(`${w.parent}/elsewhere`);
    await symlink(`${w.parent}/elsewhere`, w.homePath('codex'));
    const home = w.homeOf(w.codex);
    expect(await refusalOf(home.linkCredential(credential, resolved(home, 'auth.json')))).toStartWith('root:');
    await expect(lstat(`${w.parent}/elsewhere/auth.json`)).rejects.toThrow();
  });

  test('7: the happy path makes one symlink to the canonical file, which no plugin can read through', async () => {
    const w = await world();
    const credential = await mint(w);
    const home = w.homeOf(w.codex);
    await home.linkCredential(credential, resolved(home, 'auth.json'));
    const at = `${w.homePath('codex')}/auth.json`;
    expect((await lstat(at)).isSymbolicLink()).toBe(true);
    expect(await readlink(at)).toBe(w.canonical);
    // the OS (the harness child) reads the sign-in through it...
    expect(await readFile(at, 'utf8')).toBe('{"fake":"tokens"}\n');
    // ...no plugin does: the link resolves outside agent-homes
    const path = resolved(home, 'auth.json');
    expect(await refusalOf(home.readText(path))).toBe('root:link_escape');
    expect(await refusalOf(home.readBytes(path))).toBe('root:link_escape');
    expect(await refusalOf(home.stat(path))).toBe('root:link_escape');
  });

  test('7: unlink removes only the link, and removing the whole home leaves the canonical file byte-identical', async () => {
    const w = await world();
    const home = w.homeOf(w.codex);
    const before = await stat(w.canonical);
    await home.linkCredential(await mint(w), resolved(home, 'auth.json'));
    await home.unlink(resolved(home, 'auth.json'));
    await expect(lstat(`${w.homePath('codex')}/auth.json`)).rejects.toThrow();
    expect(await readFile(w.canonical, 'utf8')).toBe('{"fake":"tokens"}\n');
    // a fresh mint links again, then the whole ferret home goes
    await home.linkCredential(await mint(w), resolved(home, 'auth.json'));
    const all = w.codex.root('agent-homes');
    await all.remove(resolved(all, 'f1'));
    await expect(lstat(w.homePath('codex'))).rejects.toThrow();
    expect(await readFile(w.canonical, 'utf8')).toBe('{"fake":"tokens"}\n');
    const after = await stat(w.canonical);
    expect([after.ino, after.nlink, after.mode]).toEqual([before.ino, before.nlink, before.mode]);
  });

  test('7: the home’s other files and folders are made by the receiver as ever, beside the link', async () => {
    const w = await world();
    const home = w.homeOf(w.codex);
    await home.writeText(resolved(home, 'config.toml'), 'x = 1\n');
    await home.linkCredential(await mint(w), resolved(home, 'auth.json'));
    expect(await readFile(`${w.homePath('codex')}/config.toml`, 'utf8')).toBe('x = 1\n');
    expect((await lstat(`${w.homePath('codex')}/auth.json`)).isSymbolicLink()).toBe(true);
  });
});

describe('F5: only a list names a listed file', () => {
  test('a malformed (non-array) manifest value matches nothing, not by substring', () => {
    expect(credentialFileListed(['auth.json'], 'auth.json')).toBe(true);
    expect(credentialFileListed('auth.json' as unknown as readonly string[], 'auth.json')).toBe(false);
    expect(credentialFileListed('auth.json' as unknown as readonly string[], 'auth')).toBe(false);
    expect(credentialFileListed(undefined, 'auth.json')).toBe(false);
    expect(credentialFileListed(['*'], 'auth.json')).toBe(false);
  });
});

describe('F1: a credential is single-use', () => {
  test('a second link of the same credential is refused not_shared, and nothing more is made', async () => {
    const w = await world();
    const credential = await mint(w);
    const home = w.homeOf(w.codex);
    await home.linkCredential(credential, resolved(home, 'auth.json'));
    await home.unlink(resolved(home, 'auth.json'));
    expect(await refusalOf(home.linkCredential(credential, resolved(home, 'auth.json')))).toBe('not_shared');
    await expect(lstat(`${w.homePath('codex')}/auth.json`)).rejects.toThrow();
  });

  test('the same credential cannot be linked into another ferret’s home after the first', async () => {
    const w = await world();
    const credential = await mint(w);
    const first = w.homeOf(w.codex, 'f1');
    const second = w.homeOf(w.codex, 'f2');
    await first.linkCredential(credential, resolved(first, 'auth.json'));
    expect(await refusalOf(second.linkCredential(credential, resolved(second, 'auth.json')))).toBe('not_shared');
    await expect(lstat(`${w.homePath('codex', 'f2')}/auth.json`)).rejects.toThrow();
  });

  test('two links started together make exactly one', async () => {
    const w = await world();
    const credential = await mint(w);
    const first = w.homeOf(w.codex, 'f1');
    const second = w.homeOf(w.codex, 'f2');
    const answers = await Promise.all([
      refusalOf(first.linkCredential(credential, resolved(first, 'auth.json'))),
      refusalOf(second.linkCredential(credential, resolved(second, 'auth.json'))),
    ]);
    expect(answers.filter(answer => answer === 'none')).toHaveLength(1);
    expect(answers.filter(answer => answer === 'not_shared')).toHaveLength(1);
  });

  test('an attempt that makes no link does not spend it', async () => {
    const w = await world();
    const credential = await mint(w);
    const home = w.homeOf(w.codex);
    expect(await refusalOf(home.linkCredential(credential, resolved(home, 'other.json')))).toBe('root:outside');
    await mkdir(w.homePath('codex'), { recursive: true, mode: 0o700 });
    await writeFile(`${w.homePath('codex')}/auth.json`, 'stale');
    expect(await refusalOf(home.linkCredential(credential, resolved(home, 'auth.json')))).toBe('root:outside');
    await rm(`${w.homePath('codex')}/auth.json`);
    // refused twice and nothing made, so it still links where it should
    await home.linkCredential(credential, resolved(home, 'auth.json'));
    expect((await lstat(`${w.homePath('codex')}/auth.json`)).isSymbolicLink()).toBe(true);
  });
});

describe('the file must still be the one minted', () => {
  test('8: replaced by a rename between mint and link, it is refused changed and nothing is linked', async () => {
    const w = await world();
    const credential = await mint(w);
    await writeFile(`${w.canonical}.new`, '{"fake":"new"}\n', { mode: 0o600 });
    await rename(`${w.canonical}.new`, w.canonical);
    const home = w.homeOf(w.codex);
    expect(await refusalOf(home.linkCredential(credential, resolved(home, 'auth.json')))).toBe('root:changed');
    await expect(lstat(`${w.homePath('codex')}/auth.json`)).rejects.toThrow();
    // the next launch mints afresh and links
    await home.linkCredential(await mint(w), resolved(home, 'auth.json'));
    expect(await readFile(`${w.homePath('codex')}/auth.json`, 'utf8')).toBe('{"fake":"new"}\n');
  });

  test('8: rewritten in place (Codex’s refresh) keeps the identity, so the link is still made', async () => {
    const w = await world();
    const credential = await mint(w);
    await writeFile(w.canonical, '{"fake":"rotated"}\n');
    const home = w.homeOf(w.codex);
    await home.linkCredential(credential, resolved(home, 'auth.json'));
    expect(await readFile(`${w.homePath('codex')}/auth.json`, 'utf8')).toBe('{"fake":"rotated"}\n');
  });

  test('8: removed, swapped for a link, or given a second name after the mint, it is refused changed', async () => {
    const w = await world();
    const home = w.homeOf(w.codex);
    const gone = await mint(w);
    await rm(w.canonical);
    expect(await refusalOf(home.linkCredential(gone, resolved(home, 'auth.json')))).toBe('root:changed');
    await writeFile(w.canonical, '{"fake":"tokens"}\n', { mode: 0o600 });
    const twice = await mint(w);
    await link(w.canonical, `${w.parent}/second-name`);
    expect(await refusalOf(home.linkCredential(twice, resolved(home, 'auth.json')))).toBe('root:changed');
    await rm(`${w.parent}/second-name`);
    const swapped = await mint(w);
    await rm(w.canonical);
    await writeFile(`${w.parent}/target.json`, '{}');
    await symlink(`${w.parent}/target.json`, w.canonical);
    expect(await refusalOf(home.linkCredential(swapped, resolved(home, 'auth.json')))).toBe('root:changed');
    await expect(lstat(`${w.homePath('codex')}/auth.json`)).rejects.toThrow();
  });
});

describe('9: the fence is not widened', () => {
  test('linkTo and copyShared toward credentials/<id>/auth.json are still refused, and share of credentials/* is still not_own', async () => {
    const w = await world();
    const creds = w.logins.root('credentials');
    const agent = w.codex.root('agent-homes', { subfolder: 'f1' });
    const target = { root: creds, path: resolved(creds, 'work/auth.json') };
    // the receiver (or any plugin) cannot link the sign-in file through `linkTo`: the target handle is not its own
    expect(await refusalOf(agent.linkTo(resolved(agent, 'auth.json'), target))).toBe('root:not_declared');
    await expect(lstat(`${w.homePath('codex')}/auth.json`)).rejects.toThrow();
    // and no plugin but the owner can hold the credentials root at all
    expect(() => w.port('codex', ['credentials']).root('credentials')).toThrow();
    // a copy of the credentials folder as a shared tree is not shareable
    const sharing = w.port('logins', ['credentials'], { shareCredentials: ['auth.json'] });
    expect(await refusalOf(sharing.share({ state: CREDENTIALS, name: 'work' }))).toBe('not_permitted');
    const trees = rootsPortFor(
      fs,
      { home: w.home, plugin: 'logins', worktrees: `${w.home}-worktrees` },
      ['credentials'],
      () => undefined,
      { shareTrees: true, stateFiles: [CREDENTIALS], privateFiles: PRIVATE },
    );
    expect(await refusalOf(trees.share({ state: CREDENTIALS, name: 'work' }))).toBe('not_own');
    // a shared credential gives the receiver no copyTree/copyShared door either: only the one link
    const credential = await mint(w);
    const home = w.homeOf(w.codex);
    expect(await refusalOf(home.copyShared(credential as never, resolved(home, 'copied')))).toBe('not_shared');
  });
});

describe('round 1 review: the source is re-judged by descriptor and the link is proved before it stays', () => {
  test('R1: a symlink swapped in at the source after the check is refused changed, and nothing stays linked', async () => {
    const w = await world();
    const credential = await mint(w);
    const home = w.homeOf(w.codex);
    const unminted = `${w.parent}/unminted.json`;
    await writeFile(unminted, '{"fake":"UNMINTED"}\n');
    w.swapBeforeLink(async () => {
      await rename(w.canonical, `${w.canonical}.saved`);
      await symlink(unminted, w.canonical);
    });
    expect(await refusalOf(home.linkCredential(credential, resolved(home, 'auth.json')))).toBe('root:changed');
    await expect(lstat(`${w.homePath('codex')}/auth.json`)).rejects.toThrow();
  });

  test('R1: the login folder swapped for a link to a look-alike folder after the check is refused changed', async () => {
    const w = await world();
    const credential = await mint(w);
    const home = w.homeOf(w.codex);
    const folder = `${w.home}/state/logins/credentials/work`;
    await mkdir(`${w.parent}/lookalike`, { mode: 0o700 });
    await writeFile(`${w.parent}/lookalike/auth.json`, '{"fake":"UNMINTED"}\n');
    w.swapBeforeLink(async () => {
      await rename(folder, `${folder}.saved`);
      await symlink(`${w.parent}/lookalike`, folder);
    });
    expect(await refusalOf(home.linkCredential(credential, resolved(home, 'auth.json')))).toBe('root:changed');
    await expect(lstat(`${w.homePath('codex')}/auth.json`)).rejects.toThrow();
  });

  test('R2: a replacement inode put at the name after the check is refused changed, and the link is taken back', async () => {
    const w = await world();
    const credential = await mint(w);
    const home = w.homeOf(w.codex);
    w.swapBeforeLink(async () => {
      await rename(w.canonical, `${w.canonical}.saved`);
      await writeFile(w.canonical, '{"fake":"REPLACEMENT"}\n', { mode: 0o600 });
    });
    expect(await refusalOf(home.linkCredential(credential, resolved(home, 'auth.json')))).toBe('root:changed');
    await expect(lstat(`${w.homePath('codex')}/auth.json`)).rejects.toThrow();
  });

  test('R2: a link made, then its inode replaced: the same credential links nothing more (spent), and a fresh mint is the way on', async () => {
    const w = await world();
    const credential = await mint(w);
    const home = w.homeOf(w.codex);
    await home.linkCredential(credential, resolved(home, 'auth.json'));
    await rename(w.canonical, `${w.canonical}.saved`);
    await writeFile(w.canonical, '{"fake":"REPLACEMENT"}\n', { mode: 0o600 });
    // The OS follows the name (declared GAP: a symlink cannot pin an inode); the kernel never re-vouches for it.
    expect(await refusalOf(home.linkCredential(credential, resolved(home, 'auth.json')))).toBe('not_shared');
    await home.unlink(resolved(home, 'auth.json'));
    expect(await refusalOf(home.linkCredential(credential, resolved(home, 'auth.json')))).toBe('not_shared');
    await home.linkCredential(await mint(w), resolved(home, 'auth.json'));
    expect(await readFile(`${w.homePath('codex')}/auth.json`, 'utf8')).toBe('{"fake":"REPLACEMENT"}\n');
  });

  test('R4: reading or stat-ing through the placed link answers link_escape for every read', async () => {
    const w = await world();
    const home = w.homeOf(w.codex);
    await home.linkCredential(await mint(w), resolved(home, 'auth.json'));
    const path = resolved(home, 'auth.json');
    for (const call of [
      () => home.readText(path),
      () => home.readBytes(path),
      () => home.readBytes(path, 4),
      () => home.readTail(path, 4),
      () => home.stat(path),
    ])
      expect(await refusalOf(call())).toBe('root:link_escape');
  });
});

describe('placed credential links (the pure move rule)', () => {
  test('a move carries a recorded link when it is the link or a folder above it, never a sibling or a longer name', () => {
    const placed = new PlacedCredentialLinks();
    placed.place('/h/f1/auth.json', '1:2');
    expect(placed.affected('/h/f1/auth.json')).toEqual([['/h/f1/auth.json', '1:2']]);
    expect(placed.affected('/h/f1')).toEqual([['/h/f1/auth.json', '1:2']]);
    expect(placed.affected('/h')).toEqual([['/h/f1/auth.json', '1:2']]);
    expect(placed.affected('/h/f1/auth.json.bak')).toEqual([]);
    expect(placed.affected('/h/f10')).toEqual([]);
    expect(placed.affected('/h/f1/other')).toEqual([]);
  });

  test('forgetting a link, or a folder above it, ends the refusal', () => {
    const placed = new PlacedCredentialLinks();
    placed.place('/h/f1/auth.json', '1:2');
    placed.place('/h/f2/auth.json', '1:3');
    placed.forgetUnder('/h/f1/auth.json');
    expect(placed.affected('/h/f1')).toEqual([]);
    placed.forgetUnder('/h');
    expect(placed.affected('/h/f2')).toEqual([]);
  });

  test('the verdict is link_escape whenever a placed link would be carried, and silent otherwise', () => {
    expect(placedLinkMoveVerdict([])).toBeUndefined();
    expect(placedLinkMoveVerdict(['/h/f1/auth.json'])).toBe('link_escape');
  });
});

describe('the credential-home link rule', () => {
  test('a link whose place or source is in agent-homes or credentials is link_escape, any other pair is silent', () => {
    for (const home of ['agent-homes', 'credentials'] as const) {
      expect(credentialHomeLinkVerdict({ source: home, target: 'fleet' })).toBe('link_escape');
      expect(credentialHomeLinkVerdict({ source: 'fleet', target: home })).toBe('link_escape');
      expect(credentialHomeLinkVerdict({ source: home, target: home })).toBe('link_escape');
    }
    expect(credentialHomeLinkVerdict({ source: 'fleet', target: 'fleet' })).toBeUndefined();
    expect(credentialHomeLinkVerdict({ source: 'harness-home', target: 'fleet' })).toBeUndefined();
    expect(credentialHomeLinkVerdict({ source: undefined, target: 'fleet' })).toBeUndefined();
  });

  test('inCredentialHome names exactly the two roots', () => {
    expect(inCredentialHome('agent-homes')).toBe(true);
    expect(inCredentialHome('credentials')).toBe(true);
    expect(inCredentialHome('fleet')).toBe(false);
    expect(inCredentialHome(undefined)).toBe(false);
  });
});

/**
 * A HOST sign-in (`{ host: 'codex' }`): the person's own `auth.json`, in the Codex home the KERNEL names. It is linked into the
 * receiver's home and never opened for its contents; the same proofs as an owned one decide whether it may be shared.
 */
describe('RootsPort.shareCredential: a host sign-in', () => {
  const mintHost = async (w: World, over: Partial<{ file: string; receiver: string }> = {}) =>
    await w.logins.shareCredential({ host: 'codex', file: 'auth.json', receiver: 'codex', ...over });

  test('H1: the receiver links the person’s own file in place, and a write through the link is the person’s file', async () => {
    const w = await world();
    const home = w.homeOf(w.codex);
    await home.linkCredential(await mintHost(w), resolved(home, 'auth.json'));
    const placed = `${w.homePath('codex')}/auth.json`;
    expect((await lstat(placed)).isSymbolicLink()).toBe(true);
    expect(await readlink(placed)).toBe(await realpath(w.hostFile));
    await writeFile(placed, 'refreshed');
    expect(await readFile(w.hostFile, 'utf8')).toBe('refreshed');
  });

  test('H2: it is single use, and bound to the one receiver, like an owned one', async () => {
    const w = await world();
    const credential = await mintHost(w);
    expect(
      await refusalOf(w.homeOf(w.skills).linkCredential(credential, resolved(w.homeOf(w.skills), 'auth.json'))),
    ).toBe('not_receiver');
    const home = w.homeOf(w.codex);
    await home.linkCredential(credential, resolved(home, 'auth.json'));
    const second = w.homeOf(w.codex, 'f2');
    expect(await refusalOf(second.linkCredential(credential, resolved(second, 'auth.json')))).toBe('not_shared');
  });

  test('H3: only Logins, only a listed basename, only auth.json, only for codex', async () => {
    const w = await world();
    const impostor = w.port('skills', ['credentials'], { shareCredentials: ['auth.json'] });
    expect(await refusalOf(impostor.shareCredential({ host: 'codex', file: 'auth.json', receiver: 'codex' }))).toBe(
      'not_permitted',
    );
    const unlisted = w.port('logins', ['credentials'], { shareCredentials: ['other.json'] });
    expect(await refusalOf(unlisted.shareCredential({ host: 'codex', file: 'other.json', receiver: 'codex' }))).toBe(
      'not_own',
    );
    expect(await refusalOf(mintHost(w, { file: 'config.toml' }))).toBe('not_permitted');
    expect(await refusalOf(mintHost(w, { receiver: 'skills' }))).toBe('not_own');
    expect(
      await refusalOf(w.logins.shareCredential({ host: 'claude' as 'codex', file: 'auth.json', receiver: 'codex' })),
    ).toBe('not_own');
  });

  test('H4: a Codex home that is not named, or has no file, is absent; a relative or state-home one is refused', async () => {
    const w = await world();
    const unnamed = w.port('logins', ['credentials'], { shareCredentials: ['auth.json'], hostCodexHome: null });
    expect(await refusalOf(unnamed.shareCredential({ host: 'codex', file: 'auth.json', receiver: 'codex' }))).toBe(
      'absent',
    );
    await rm(w.hostFile);
    expect(await refusalOf(mintHost(w))).toBe('absent');
    // a Codex home that is inside the state home is the daemon's own fenced place, not the person's
    const inside = w.port('logins', ['credentials'], {
      shareCredentials: ['auth.json'],
      hostCodexHome: `${w.home}/state/logins/credentials/work`,
    });
    expect(await refusalOf(inside.shareCredential({ host: 'codex', file: 'auth.json', receiver: 'codex' }))).toBe(
      'not_own',
    );
  });

  test('H5: a link in the file’s place, or a second name for it, is not shared', async () => {
    const w = await world();
    await rename(w.hostFile, `${w.hostFile}.saved`);
    await symlink(`${w.hostFile}.saved`, w.hostFile);
    expect(await refusalOf(mintHost(w))).toBe('not_own');
    await rm(w.hostFile);
    await rename(`${w.hostFile}.saved`, w.hostFile);
    await link(w.hostFile, `${w.hostHome}/second-name`);
    expect(await refusalOf(mintHost(w))).toBe('not_own');
  });

  test('H6: a Codex home that is itself a link (a dotfiles manager) is followed, and a file swapped after the mint is changed', async () => {
    const w = await world();
    const moved = `${w.parent}/dotfiles-codex`;
    await rename(w.hostHome, moved);
    await symlink(moved, w.hostHome);
    const credential = await mintHost(w);
    await rename(`${moved}/auth.json`, `${moved}/auth.json.saved`);
    await writeFile(`${moved}/auth.json`, '{"fake":"swapped"}\n', { mode: 0o600 });
    const home = w.homeOf(w.codex);
    expect(await refusalOf(home.linkCredential(credential, resolved(home, 'auth.json')))).toBe('root:changed');
    // and the unswapped file links to the real path behind the link
    await rm(`${moved}/auth.json`);
    await rename(`${moved}/auth.json.saved`, `${moved}/auth.json`);
    const again = await mintHost(w);
    await home.linkCredential(again, resolved(home, 'auth.json'));
    expect(await readlink(`${w.homePath('codex')}/auth.json`)).toBe(await realpath(`${moved}/auth.json`));
  });

  test('H7: a plugin cannot swap the port’s `root` to borrow the kernel’s own harness-home ask', async () => {
    const w = await world();
    // A folder OUTSIDE the state home that Logins never declared and may not hold (the reviewer's proof used a temp dir).
    const outside = `${w.parent}/outside`;
    await mkdir(outside, { recursive: true, mode: 0o700 });
    await writeFile(`${outside}/secret.txt`, 'TOPSECRET');
    const logins = w.port('logins', ['credentials', 'agent-homes'], { shareCredentials: ['auth.json'] });
    // Logins is refused the root directly...
    expect(() => logins.root('harness-home', { subfolder: outside })).toThrow(RootError);
    // ...and tries to swap `root` for a function that borrows the original with an undeclared root.
    const original = logins.root.bind(logins);
    const stolen: RootHandle[] = [];
    const replacement: RootsPort['root'] = name => {
      // the attack: reuse the kernel's own, internal call to get past the declaration check
      const handle = original(name, { subfolder: outside });
      stolen.push(handle);
      return handle;
    };
    try {
      (logins as { root: RootsPort['root'] }).root = replacement;
    } catch {
      // a frozen object refuses the write in strict mode
    }
    // ...and the kernel's own mint no longer goes through any property a plugin holds
    await logins.shareCredential({ host: 'codex', file: 'auth.json', receiver: 'codex' });
    expect(logins.root).not.toBe(replacement);
    expect(stolen).toEqual([]);
    // the port itself is sealed, so there was nothing to swap
    expect(Object.isFrozen(logins)).toBe(true);
    // the one declared route still refuses an undeclared root, so nothing outside the state home is readable
    expect(() => logins.root('harness-home', { subfolder: outside })).toThrow(RootError);
  });
});

describe('hostCodexHomeOf: the kernel names the person’s Codex home', () => {
  test('CODEX_HOME when absolute, else <home>/.codex; a relative one names nothing', () => {
    expect(hostCodexHomeOf(undefined, '/home/p')).toBe('/home/p/.codex');
    expect(hostCodexHomeOf('  ', '/home/p')).toBe('/home/p/.codex');
    expect(hostCodexHomeOf('/srv/codex/', '/home/p')).toBe('/srv/codex');
    expect(hostCodexHomeOf('/srv/./codex', '/home/p')).toBe('/srv/codex');
    expect(hostCodexHomeOf('rel/codex', '/home/p')).toBeUndefined();
  });
});
