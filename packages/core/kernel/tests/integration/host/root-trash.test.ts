import { afterEach, expect, test as bunTest } from 'bun:test';
import { mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { ok } from '@ferretry/std';
import type { FencedPath, FerretId, RootHandle, RootIdentity, RootName } from '../../../contract/index.ts';
import { type HostFs, nodeFs, type OpenedDirectory } from '../../../host/adapters/node-fs.ts';
import { loadDescriptorCalls } from '../../../host/adapters/pinned/descriptor-calls.ts';
import { loadProcessBracket } from '../../../host/adapters/pinned/descriptor-bracket.ts';
import { rootsPortFor } from '../../../host/roots.ts';
import { rootTrash } from '../../../host/root-trash.ts';
import { RootError } from '../../../host/root-reads.ts';

// These disk fixtures use Linux descriptor paths, including their injected descriptor-failure cases.
// The native no-descriptor refusal is covered here too; macOS must not pretend this is its backend.
const test = bunTest.skipIf(process.platform !== 'linux');

const cleanup: string[] = [];
afterEach(async () => {
  for (const folder of cleanup.splice(0)) await rm(folder, { recursive: true, force: true });
});
const batch = '.fy-trash/1800000000000-0123456789abcdef0123456789abcdef';
async function fresh(fs: HostFs = nodeFs(() => crypto.randomUUID())) {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-trash-`));
  cleanup.push(parent);
  const work = `${parent}/work`;
  const home = `${parent}/home`;
  await mkdir(home, { mode: 0o700 });
  await mkdir(`${work}/${batch}/sub`, { recursive: true });
  await mkdir(`${work}/sub`, { recursive: true });
  await writeFile(`${work}/sub/file`, 'keep');
  const roots = rootsPortFor(
    fs,
    { home, worktrees: `${parent}/worktrees`, plugin: 'ferrets' },
    ['work', 'agent-homes'],
    () => ({
      folderOf: () => work as FencedPath,
      check: (_ferret, path) => ok(path as FencedPath),
    }),
  );
  const root = roots.root('work', { ferret: 'f1' as FerretId });
  const at = (name: string) => `${work}/${name}` as FencedPath;
  const identity = (await root.fileIdentity(at('sub/file'))) as RootIdentity;
  return { root, roots, work, home, at, identity, target: at(`${batch}/sub/file`) };
}
const refused = (result: Promise<void>, refusal: string) => expect(result).rejects.toMatchObject({ refusal });

for (const descriptorPath of [true, false]) {
  test(`trash moves a file, folder and outward link as entries (descriptor path ${descriptorPath})`, async () => {
    const f = await fresh(
      nodeFs(
        () => crypto.randomUUID(),
        descriptorPath
          ? {}
          : {
              descriptorFolder: '/nonexistent-descriptor-folder',
              descriptorCalls: loadDescriptorCalls,
              bracket: loadProcessBracket,
            },
      ),
    );
    if (!descriptorPath) {
      await refused(f.root.trashRename!(f.at('sub/file'), f.target, f.identity), 'no_descriptor_reach');
      expect(await readFile(`${f.work}/sub/file`, 'utf8')).toBe('keep');
      return;
    }
    await f.root.trashRename!(f.at('sub/file'), f.target, f.identity);
    expect(await readFile(f.target, 'utf8')).toBe('keep');
    expect(await f.root.lstat(f.at('sub/file'))).toBeUndefined();
    const outside = `${f.work}-outside`;
    await writeFile(outside, 'outside');
    await symlink(outside, `${f.work}/alias`);
    const link = (await f.root.fileIdentity(f.at('alias'))) as RootIdentity;
    await f.root.trashRename!(f.at('alias'), f.at(`${batch}/alias`), link);
    expect(await readlink(`${f.work}/${batch}/alias`)).toBe(outside);
    expect(await readFile(outside, 'utf8')).toBe('outside');
    const directory = (await f.root.fileIdentity(f.at('sub'))) as RootIdentity;
    // The earlier file destination's parent is occupied: a directory must not replace it.
    await refused(f.root.trashRename!(f.at('sub'), f.at(`${batch}/sub`), directory), 'changed');
    await mkdir(`${f.work}/whole`);
    await writeFile(`${f.work}/whole/keep`, 'whole');
    const whole = (await f.root.fileIdentity(f.at('whole'))) as RootIdentity;
    await f.root.trashRename!(f.at('whole'), f.at(`${batch}/whole`), whole);
    expect(await readFile(`${f.work}/${batch}/whole/keep`, 'utf8')).toBe('whole');
  });
}

test('work and worktrees can trash; other internal roots remain unchanged', async () => {
  const f = await fresh();
  const other: RootHandle = f.roots.root('agent-homes');
  await refused(other.trashRename!(f.at('sub/file'), f.target, f.identity), 'read_only');
  const fleet = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home: f.home, worktrees: `${f.work}-worktrees`, plugin: 'runtimes' },
    ['fleet'],
    () => undefined,
  ).root('fleet');
  await refused(fleet.trashRename!(f.at('sub/file'), f.target, f.identity), 'read_only');
  expect(await readFile(`${f.work}/sub/file`, 'utf8')).toBe('keep');
});

for (const name of [
  'harness-history',
  'imports',
  'downloads',
  'credentials',
  'sessions',
  'plugin-sources',
  'harness-home',
  'project-files',
] as const)
  test(`${name} also exposes no usable trash authority`, async () => {
    const f = await fresh();
    const plugin =
      name === 'credentials'
        ? 'logins'
        : name === 'plugin-sources'
          ? 'plugin-host'
          : name === 'harness-home'
            ? 'runtimes'
            : 'ferrets';
    const root = rootsPortFor(
      nodeFs(() => crypto.randomUUID()),
      { home: f.home, worktrees: `${f.work}-worktrees`, plugin },
      [name as RootName],
      () => undefined,
      { projectFiles: ['**'] },
    ).root(name, { subfolder: f.work });
    await refused(root.trashRename!(f.at('sub/file'), f.target, f.identity), 'read_only');
    expect(await readFile(`${f.work}/sub/file`, 'utf8')).toBe('keep');
  });

test('worktrees moves scratch to the same original relative name without replacing a destination', async () => {
  const f = await fresh();
  const worktrees = `${f.work}-worktrees`;
  await mkdir(`${worktrees}/${batch}/f1`, { recursive: true });
  await mkdir(`${worktrees}/f1`);
  await writeFile(`${worktrees}/f1/child`, 'scratch');
  const root = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home: f.home, worktrees, plugin: 'tidy' },
    ['worktrees'],
    () => undefined,
  ).root('worktrees');
  const from = `${worktrees}/f1/child` as FencedPath,
    to = `${worktrees}/${batch}/f1/child` as FencedPath;
  const identity = (await root.fileIdentity(from))!;
  await root.trashRename!(from, to, identity);
  expect(await readFile(to, 'utf8')).toBe('scratch');
  await writeFile(from, 'new incarnation');
  await refused(root.trashRename!(from, to, (await root.fileIdentity(from))!), 'changed');
  expect(await readFile(to, 'utf8')).toBe('scratch');
  expect(await readFile(from, 'utf8')).toBe('new incarnation');
});

test('a forged receiver cannot make a work method reach another folder', async () => {
  const first = await fresh();
  const other = await fresh();
  await refused(
    first.root.trashRename!.call({ ...other.root, root: 'work' }, other.at('sub/file'), other.target, other.identity),
    'outside',
  );
  expect(await readFile(`${other.work}/sub/file`, 'utf8')).toBe('keep');
});

for (const [from, to] of [
  ['sub/../sub/file', `${batch}/sub/file`],
  ['sub/./file', `${batch}/sub/file`],
  ['sub//file', `${batch}/sub/file`],
  ['sub/file', `${batch}/sub/../sub/file`],
  ['sub/file', `${batch}/sub//file`],
] as const)
  test(`raw spelling is refused rather than normalized: ${from} -> ${to}`, async () => {
    const f = await fresh();
    await refused(
      f.root.trashRename!(f.at(from), f.at(to), f.identity),
      from.includes('..') || to.includes('..') ? 'outside' : 'link_escape',
    );
    expect(await readFile(`${f.work}/sub/file`, 'utf8')).toBe('keep');
  });

for (const location of ['home', 'linked config'] as const)
  test(`a folder carrying the configured ${location} is fenced without walking the selected tree`, async () => {
    const f = await fresh();
    await mkdir(`${f.work}/carry`);
    const home = location === 'home' ? `${f.work}/carry/home` : f.home;
    if (location === 'home') await mkdir(home);
    else {
      await mkdir(`${f.work}/carry/config`);
      await symlink(`${f.work}/carry/config`, `${f.home}/config`);
    }
    const root = rootsPortFor(
      nodeFs(() => crypto.randomUUID()),
      { home, worktrees: `${f.work}-worktrees`, plugin: 'ferrets' },
      ['work'],
      () => ({ folderOf: () => f.work as FencedPath, check: (_id, path) => ok(path as FencedPath) }),
    ).root('work', { ferret: 'f1' as FerretId });
    const identity = (await root.fileIdentity(f.at('carry')))!;
    await refused(root.trashRename!(f.at('carry'), f.at(`${batch}/carry`), identity), 'fenced');
    expect(await root.lstat(f.at('carry'))).toBeDefined();
  });

test('both parents must offer exclusive rename before a veto or move is attempted', async () => {
  let targetInode = -1n;
  const f = await fresh(
    wrapFs(folder => ({ ...folder, ...(folder.identity.inode === targetInode ? { renameNoReplace: undefined } : {}) })),
  );
  targetInode = (await f.root.fileIdentity(f.at(`${batch}/sub`)))!.inode;
  let attempts = 0;
  await refused(
    f.root.trashRename!(f.at('sub/file'), f.target, f.identity, async () => {
      attempts++;
    }),
    'no_descriptor_reach',
  );
  expect(attempts).toBe(0);
  expect(await readFile(`${f.work}/sub/file`, 'utf8')).toBe('keep');
});

for (const code of ['ENOSYS', 'ENOTSUP', 'root refusal'])
  test(`an unsupported parent opener reports no_descriptor_reach (${code})`, async () => {
    let armed = false;
    const f = await fresh(
      wrapFs(folder => ({
        ...folder,
        openChild: async (...args) => {
          if (armed)
            throw code === 'root refusal'
              ? new RootError('no_descriptor_reach')
              : Object.assign(new Error('unsupported'), { code });
          return await folder.openChild(...args);
        },
      })),
    );
    armed = true;
    await refused(f.root.trashRename!(f.at('sub/file'), f.target, f.identity), 'no_descriptor_reach');
    expect(await readFile(`${f.work}/sub/file`, 'utf8')).toBe('keep');
  });

test('one failed close still closes every held parent after a move', async () => {
  let armed = false;
  const opened: bigint[] = [];
  const closed: bigint[] = [];
  let thrown = false;
  const f = await fresh(
    wrapFs(folder => {
      if (armed) opened.push(folder.identity.inode);
      return {
        ...folder,
        close: async () => {
          await folder.close();
          if (armed) {
            closed.push(folder.identity.inode);
            if (!thrown) {
              thrown = true;
              throw new Error('close failed');
            }
          }
        },
      };
    }),
  );
  armed = true;
  await expect(f.root.trashRename!(f.at('sub/file'), f.target, f.identity)).rejects.toThrow('close failed');
  expect(closed.toSorted()).toEqual(opened.toSorted());
  expect(await readFile(f.target, 'utf8')).toBe('keep');
});

test('a root opener is closed when its subsequent identity proof throws', async () => {
  const fs = nodeFs(() => crypto.randomUUID());
  let armed = false;
  let opened = false;
  let root = '';
  let closes = 0;
  const f = await fresh({
    ...fs,
    openDirectory: async path => {
      const folder = await fs.openDirectory(path);
      if (armed && path === root) opened = true;
      return {
        ...folder,
        close: async () => {
          closes++;
          await folder.close();
        },
      };
    },
    identity: async path => {
      if (armed && opened && path === root) throw new Error('root proof failed');
      return await fs.identity(path);
    },
  });
  root = f.work;
  closes = 0;
  armed = true;
  await expect(f.root.trashRename!(f.at('sub/file'), f.target, f.identity)).rejects.toThrow('root proof failed');
  expect(closes).toBe(1);
  expect(await readFile(`${f.work}/sub/file`, 'utf8')).toBe('keep');
});

for (const [from, to] of [
  ['', `${batch}/root`],
  ['../outside', `${batch}/../outside`],
  ['.git', `${batch}/.git`],
  ['sub/.git/config', `${batch}/sub/.git/config`],
  ['.GIT/config', `${batch}/.GIT/config`],
  ['.fy-trash/a', `${batch}/.fy-trash/a`],
  ['sub/file', 'ordinary'],
  ['sub/file', '.fy-trash/not-ours/sub/file'],
  ['sub/file', `${batch}/wrong`],
] as const)
  test(`trash refuses protected or malformed names: ${from} -> ${to}`, async () => {
    const f = await fresh();
    await refused(f.root.trashRename!(f.at(from), f.at(to), f.identity), 'outside');
    expect(await readFile(`${f.work}/sub/file`, 'utf8')).toBe('keep');
  });

test('a different or missing source identity is refused', async () => {
  const f = await fresh();
  await refused(f.root.trashRename!(f.at('sub/file'), f.target, { ...f.identity, inode: -1n }), 'changed');
  await rm(`${f.work}/sub/file`);
  await refused(f.root.trashRename!(f.at('sub/file'), f.target, f.identity), 'changed');
});

for (const side of ['source', 'trash'])
  test(`a link in the ${side} parent is never followed`, async () => {
    const f = await fresh();
    const replace = side === 'source' ? `${f.work}/sub` : `${f.work}/.fy-trash`;
    await rename(replace, `${replace}-original`);
    await symlink(`${replace}-original`, replace);
    await refused(f.root.trashRename!(f.at('sub/file'), f.target, f.identity), 'link_escape');
    expect(await readFile(`${f.work}/sub/file`, 'utf8')).toBe('keep');
  });

test('a late veto and a source changed by the veto preserve both names', async () => {
  const f = await fresh();
  await expect(
    f.root.trashRename!(f.at('sub/file'), f.target, f.identity, async () => {
      throw new Error('hold');
    }),
  ).rejects.toThrow('hold');
  await refused(
    f.root.trashRename!(f.at('sub/file'), f.target, f.identity, async () => {
      await rename(`${f.work}/sub/file`, `${f.work}/original`);
      await writeFile(`${f.work}/sub/file`, 'replacement');
    }),
    'changed',
  );
  expect(await readFile(`${f.work}/original`, 'utf8')).toBe('keep');
  expect(await readFile(`${f.work}/sub/file`, 'utf8')).toBe('replacement');
});

/** Wrap every held directory, including children reached by descriptor. */
function wrapFs(change: (folder: OpenedDirectory) => OpenedDirectory): HostFs {
  const fs = nodeFs(() => crypto.randomUUID());
  const wrap = (folder: OpenedDirectory): OpenedDirectory => {
    const openChild = folder.openChild;
    return Object.assign(
      folder,
      change({
        ...folder,
        openChild: async (...args) => {
          const child = await openChild(...args);
          return { ...child, folder: wrap(child.folder) };
        },
      }),
    );
  };
  return { ...fs, openDirectory: async path => wrap(await fs.openDirectory(path)) };
}

for (const code of ['unavailable', 'EINVAL', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EEXIST'])
  test(`exclusive move ${code} refuses without a fallback`, async () => {
    const f = await fresh(
      wrapFs(folder => ({
        ...folder,
        renameNoReplace:
          code === 'unavailable'
            ? undefined
            : async () => {
                throw Object.assign(new Error('synthetic'), { code });
              },
      })),
    );
    await refused(
      f.root.trashRename!(f.at('sub/file'), f.target, f.identity),
      code === 'EXDEV' ? 'cross_device' : code === 'EEXIST' ? 'changed' : 'no_descriptor_reach',
    );
    expect(await readFile(`${f.work}/sub/file`, 'utf8')).toBe('keep');
  });

for (const occupied of [false, true])
  test(`a source swapped inside rename is preserved (original name occupied ${occupied})`, async () => {
    let f: Awaited<ReturnType<typeof fresh>>;
    f = await fresh(
      wrapFs(folder => {
        const move = folder.renameNoReplace;
        return {
          ...folder,
          renameNoReplace:
            move === undefined
              ? undefined
              : async (leaf, into, target) => {
                  if (leaf === 'file' && target === 'file' && !fired) {
                    fired = true;
                    await rename(`${f.work}/sub/file`, `${f.work}/original`);
                    await writeFile(`${f.work}/sub/file`, 'replacement');
                    await move(leaf, into, target);
                    if (occupied) await writeFile(`${f.work}/sub/file`, 'arrival');
                  } else await move(leaf, into, target);
                },
        };
      }),
    );
    let fired = false;
    await refused(f.root.trashRename!(f.at('sub/file'), f.target, f.identity), 'changed');
    expect(await readFile(`${f.work}/original`, 'utf8')).toBe('keep');
    expect(await readFile(occupied ? f.target : `${f.work}/sub/file`, 'utf8')).toBe('replacement');
    if (occupied) expect(await readFile(`${f.work}/sub/file`, 'utf8')).toBe('arrival');
  });

for (const kind of ['parent_mount', 'leaf_mount', 'parent_fenced', 'leaf_fenced', 'special', 'no_read_reach'])
  test(`trash refuses ${kind} before moving anything`, async () => {
    const f = await fresh();
    const fs = nodeFs(() => crypto.randomUUID());
    const scope = { fs, base: { real: f.work } };
    const directory = async (path: string): Promise<OpenedDirectory> => {
      const folder = await fs.openDirectory(path);
      const child = folder.openChild;
      return Object.assign(folder, {
        openChild: async (leaf: string) => {
          const opened = await child(leaf);
          if (kind === 'no_read_reach') Object.assign(opened.folder, { entryPath: () => undefined, at: undefined });
          if (kind === 'parent_mount')
            Object.assign(opened.folder, { identity: { ...opened.folder.identity, device: -1n } });
          return opened;
        },
      });
    };
    const identity = fs.identity;
    scope.fs = {
      ...fs,
      identity: async path => {
        const found = await identity(path);
        if (found === undefined || !path.endsWith('/file')) return found;
        return {
          ...found,
          ...(kind === 'leaf_mount' ? { device: -1n } : {}),
          ...(kind === 'special' ? { kind: 'other' as const } : {}),
        };
      },
    };
    const move = rootTrash({
      openCheckedFolder: async () => await directory(f.work),
      heldMember: async (_scope, found) =>
        kind === 'parent_fenced' || (kind === 'leaf_fenced' && found.kind === 'file'),
      heldPlace: async () => false,
      refuse: reason => {
        throw { refusal: reason };
      },
    });
    const expected = kind === 'leaf_mount' ? { ...f.identity, device: -1n } : f.identity;
    await refused(
      move(scope, f.at('sub/file'), f.target, expected),
      kind.includes('mount')
        ? 'cross_device'
        : kind.includes('fenced')
          ? 'fenced'
          : kind === 'special'
            ? 'changed'
            : 'no_descriptor_reach',
    );
    expect(await readFile(`${f.work}/sub/file`, 'utf8')).toBe('keep');
  });
