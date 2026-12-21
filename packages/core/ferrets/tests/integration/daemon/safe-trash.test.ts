import { afterEach, expect, test } from 'bun:test';
import {
  mkdir,
  lstat,
  chmod,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { ok } from '@ferretry/std';
import type { FencedPath, FerretId, RootHandle, SpawnPort } from '@ferretry/kernel/contract';
import { nodeFs } from '../../../../kernel/host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../../kernel/host/roots.ts';
import { PinRegistry } from '../../../../kernel/host/pins.ts';
import { platformRootPinner } from '../../../../kernel/host/adapters/pinned/index.ts';
import { restrictSpawn } from '../../../../kernel/host/permissions.ts';
import { bunSpawn } from '../../../../kernel/host/adapters/process.ts';
import manifest from '../../../manifest.ts';
import { kernelTrash } from '../../../daemon/adapters/safe-trash.ts';
import { trashPaths } from '../../../daemon/lib/trash-paths.ts';
import { parseWorktreeStatus } from '../../../daemon/lib/worktrees/parser.ts';
import type { ManagedWorktree } from '../../../daemon/lib/worktrees/types.ts';
import { TRASH_MAX_AGE_MS } from '../../../daemon/lib/safe-trash.ts';
import { setupGit } from './support/repository.ts';
import trashFeature from '../../../daemon/features/trash.feature.ts';
import { WorktreesFile } from '../../../contract/index.ts';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { TrashPathsAnswerSchema } from '../../../contract/trash.ts';

const cleanup: string[] = [];
afterEach(async () => {
  for (const path of cleanup.splice(0)) await rm(path, { recursive: true, force: true });
});
const made = 1800000000000;
const batch = `${made}-0123456789abcdef0123456789abcdef`;

async function fresh() {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-rm-`));
  cleanup.push(parent);
  const source = `${parent}/source`;
  const folder = `${parent}/work`;
  await mkdir(source);
  await setupGit(source, 'init', '-b', 'main', '--quiet');
  await writeFile(`${source}/clean`, 'committed');
  await writeFile(`${source}/.gitignore`, 'ignored\n');
  await setupGit(source, 'add', '.');
  await setupGit(source, 'commit', '-qm', 'seed');
  await setupGit(source, 'worktree', 'add', '-qb', 'work', folder);
  const gitDir = (await setupGit(folder, 'rev-parse', '--absolute-git-dir')).trim();
  const commonDir = `${source}/.git`;
  await mkdir(`${parent}/home`, { mode: 0o700 });
  const pins = new PinRegistry(() => platformRootPinner());
  const roots = rootsPortFor(
    nodeFs(() => 'x'),
    { home: `${parent}/home`, plugin: 'ferrets', worktrees: `${parent}/worktrees` },
    ['work', 'imports'],
    () => ({ folderOf: () => folder as FencedPath, check: (_id, path) => ok(path as FencedPath) }),
    { pins },
  );
  const root = roots.root('work', { ferret: 'f1' as FerretId });
  const spawn = restrictSpawn(
    'ferrets',
    ['git'],
    bunSpawn({ PATH: process.env.PATH ?? '', HOME: parent }),
    undefined,
    pins,
    undefined,
    manifest.permissions.readOnlySpawn,
  );
  const managed: ManagedWorktree = {
    version: 1,
    path: folder,
    branch: 'work',
    repositoryRoot: source,
    commonDir,
    gitDir,
    ownershipToken: 'fixture',
    createdAt: '2026-12-01T00:00:00.000Z',
    initialHead: (await setupGit(folder, 'rev-parse', 'HEAD')).trim(),
    branchPreexisted: false,
    sourceCwd: source,
    relativeCwd: '',
  };
  const input = {
    root,
    imports: (path: string) => roots.root('imports', { subfolder: path }),
    managed,
    spawn,
    current: async () => {},
    nowMs: () => made,
    batch: () => batch,
    pause: async () => {},
    stopping: () => false,
  };
  return { ...input, input, folder, source, parent };
}
async function withPorts<T>(
  f: Awaited<ReturnType<typeof fresh>>,
  run: (ports: Awaited<ReturnType<typeof kernelTrash>>) => Promise<T>,
  patch: Partial<Parameters<typeof kernelTrash>[0]> = {},
): Promise<T> {
  const ports = await kernelTrash({ ...f.input, ...patch });
  try {
    return await run(ports);
  } finally {
    await ports.close();
  }
}

test('clean tracked, untracked, ignored and linked paths retain their bytes and hierarchy in one batch', async () => {
  const f = await fresh();
  await mkdir(`${f.folder}/nested`);
  await writeFile(`${f.folder}/nested/new`, 'new');
  await writeFile(`${f.folder}/ignored`, 'ignored');
  await writeFile(`${f.parent}/outside`, 'outside');
  await symlink(`${f.parent}/outside`, `${f.folder}/alias`);
  const answer = await withPorts(f, async ports => await trashPaths(ports, ['clean', 'nested', 'ignored', 'alias']));
  expect(answer.refused).toEqual([]);
  expect(answer.moved).toHaveLength(4);
  expect(await readFile(`${f.folder}/.fy-trash/${batch}/clean`, 'utf8')).toBe('committed');
  expect(await readFile(`${f.folder}/.fy-trash/${batch}/nested/new`, 'utf8')).toBe('new');
  expect(await readFile(`${f.folder}/.fy-trash/${batch}/ignored`, 'utf8')).toBe('ignored');
  expect(await readlink(`${f.folder}/.fy-trash/${batch}/alias`)).toBe(`${f.parent}/outside`);
  expect(await readFile(`${f.parent}/outside`, 'utf8')).toBe('outside');
  expect(await readFile(`${f.folder}/.fy-trash/.gitignore`, 'utf8')).toBe('*\n');
  expect((await lstat(`${f.folder}/.fy-trash`)).mode & 0o7777).toBe(0o700);
  expect((await lstat(`${f.folder}/.fy-trash/${batch}`)).mode & 0o7777).toBe(0o700);
});
for (const change of ['worktree', 'index'])
  test(`a tracked file with ${change} refuses`, async () => {
    const f = await fresh();
    await writeFile(`${f.folder}/clean`, 'uncommitted');
    if (change === 'index') await setupGit(f.folder, 'add', 'clean');
    const answer = await withPorts(f, async ports => await trashPaths(ports, ['clean']));
    expect(answer.moved).toEqual([]);
    expect(answer.refused[0]?.reason).toContain('commit or stash');
    expect(await readFile(`${f.folder}/clean`, 'utf8')).toBe('uncommitted');
  });
for (const flag of ['--assume-unchanged', '--skip-worktree'])
  test(`a change hidden by ${flag} is retained with its exact bytes in trash`, async () => {
    const f = await fresh();
    await setupGit(f.folder, 'update-index', flag, 'clean');
    await writeFile(`${f.folder}/clean`, 'hidden changes retained');
    const answer = await withPorts(f, async ports => await trashPaths(ports, ['clean']));
    expect(answer.refused).toEqual([]);
    expect(answer.moved).toHaveLength(1);
    expect(await readFile(answer.moved[0]!.trash, 'utf8')).toBe('hidden changes retained');
  });
test('a folder with one dirty child or a nested repository is refused as a whole', async () => {
  const f = await fresh();
  await mkdir(`${f.folder}/tree`);
  await writeFile(`${f.folder}/tree/tracked`, 'seed');
  await setupGit(f.folder, 'add', 'tree');
  await setupGit(f.folder, 'commit', '-qm', 'tree');
  await writeFile(`${f.folder}/tree/tracked`, 'dirty');
  let answer = await withPorts(f, async ports => await trashPaths(ports, ['tree']));
  expect(answer.moved).toEqual([]);
  await setupGit(f.folder, 'checkout', '--', 'tree/tracked');
  await mkdir(`${f.folder}/tree/.git`);
  answer = await withPorts(f, async ports => await trashPaths(ports, ['tree']));
  expect(answer.refused[0]?.reason).toContain('repository');
  expect(await readFile(`${f.folder}/tree/tracked`, 'utf8')).toBe('seed');
});
test('a linked parent and a missing file refuse before any preparation', async () => {
  const f = await fresh();
  await mkdir(`${f.folder}/real`);
  await writeFile(`${f.folder}/real/new`, 'new');
  await symlink(`${f.folder}/real`, `${f.folder}/link`);
  const answer = await withPorts(f, async ports => await trashPaths(ports, ['link/new', 'missing']));
  expect(answer.refused).toHaveLength(2);
  expect(answer.refused[0]?.reason).toContain('parent');
  expect(await readFile(`${f.folder}/real/new`, 'utf8')).toBe('new');
});
for (const variant of ['link', 'file', 'ignore', 'linked-ignore', 'batch'])
  test(`a planted trash ${variant} is refused`, async () => {
    const f = await fresh();
    if (variant === 'link') await symlink(f.source, `${f.folder}/.fy-trash`);
    else if (variant === 'file') await writeFile(`${f.folder}/.fy-trash`, 'keep');
    else {
      await mkdir(`${f.folder}/.fy-trash`, { mode: 0o700 });
      if (variant === 'ignore') await writeFile(`${f.folder}/.fy-trash/.gitignore`, 'not ours');
      if (variant === 'linked-ignore') await symlink(`${f.folder}/clean`, `${f.folder}/.fy-trash/.gitignore`);
      if (variant === 'batch') await mkdir(`${f.folder}/.fy-trash/${batch}`);
    }
    await expect(withPorts(f, async ports => await trashPaths(ports, ['clean']))).rejects.toThrow(
      variant === 'ignore'
        ? 'command’s own'
        : variant === 'linked-ignore'
          ? 'plain file'
          : variant === 'batch'
            ? 'already exists'
            : 'plain folder',
    );
    expect(await readFile(`${f.folder}/clean`, 'utf8')).toBe('committed');
  });
test('collection clears only old command batches, without following links or deleting fresh names', async () => {
  const f = await fresh();
  await mkdir(`${f.folder}/.fy-trash/${batch}/nested`, { recursive: true, mode: 0o700 });
  await writeFile(`${f.folder}/.fy-trash/${batch}/nested/a`, 'old');
  await symlink(`${f.folder}/clean`, `${f.folder}/.fy-trash/${batch}/alias`);
  await mkdir(`${f.folder}/.fy-trash/unknown`);
  await writeFile(`${f.folder}/.fy-trash/unknown/a`, 'keep');
  const freshBatch = `${made + 1}-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`;
  await mkdir(`${f.folder}/.fy-trash/${freshBatch}`);
  await symlink(f.source, `${f.folder}/.fy-trash/${made}-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`);
  await withPorts(f, async ports => await ports.collect(), { nowMs: () => made + TRASH_MAX_AGE_MS + 1 });
  expect(await Bun.file(`${f.folder}/.fy-trash/${batch}/nested/a`).exists()).toBe(false);
  expect(await readFile(`${f.folder}/.fy-trash/unknown/a`, 'utf8')).toBe('keep');
  expect(await Bun.file(`${f.folder}/.fy-trash/${freshBatch}`).stat()).toBeDefined();
  expect(await readFile(`${f.folder}/clean`, 'utf8')).toBe('committed');
});
test('a stale source, changed ferret, and host without atomic moves preserve the source', async () => {
  const f = await fresh();
  await writeFile(`${f.folder}/new`, 'untracked');
  await withPorts(f, async ports => {
    const proof = await ports.inspect('new');
    await ports.prepare(batch);
    await writeFile(`${f.folder}/new`, 'changed after inspection');
    await expect(ports.move('new', batch, proof)).rejects.toThrow('changed');
  });
  await setupGit(f.folder, 'checkout', '--', 'clean');
  await withPorts(f, async ports => await expect(ports.inspect('clean')).rejects.toThrow('held'), {
    current: async () => {
      throw new Error('held');
    },
  });
  await withPorts(
    f,
    async ports => {
      const proof = await ports.inspect('clean');
      await expect(ports.move('clean', batch, proof)).rejects.toThrow('unavailable');
    },
    { root: { ...f.root, trashRename: undefined } },
  );
  expect(await readFile(`${f.folder}/clean`, 'utf8')).toBe('committed');
});
test('any Git error, truncation or unknown syntax refuses and preserves the entry', async () => {
  const f = await fresh();
  for (const change of [
    { exitCode: 1 },
    { stdoutTruncated: true },
    { stderrTruncated: true },
    { stdout: new TextEncoder().encode('unknown\0') },
  ]) {
    const spawn = {
      ...f.spawn,
      runBytes: async (...args: Parameters<SpawnPort['runBytes']>) => ({
        ...(await f.spawn.runBytes(...args)),
        ...change,
      }),
    };
    await withPorts(f, async ports => await expect(ports.inspect('clean')).rejects.toThrow('Git'), { spawn });
  }
  expect(await readFile(`${f.folder}/clean`, 'utf8')).toBe('committed');
});

for (const refusal of ['no_descriptor_reach', 'cross_device'])
  test(`native ${refusal} gives a plain alternative and preserves the source`, async () => {
    const f = await fresh();
    const answer = await withPorts(f, async ports => await trashPaths(ports, ['clean']), {
      root: {
        ...f.root,
        trashRename: async () => {
          throw { refusal };
        },
      },
    });
    expect(answer.moved).toEqual([]);
    expect(answer.refused[0]?.reason).toContain('mv <path> somewhere inside the work folder, or ask your lead');
    expect(await readFile(`${f.folder}/clean`, 'utf8')).toBe('committed');
  });

test('an unknown Git metadata path is refused, and an initialization failure releases its held pins', async () => {
  const f = await fresh();
  await expect(
    kernelTrash({
      ...f.input,
      root: {
        ...f.root,
        pin: async () => {
          throw new Error('pin failed');
        },
      },
    }),
  ).rejects.toThrow('pin failed');
  await expect(
    kernelTrash({
      ...f.input,
      root: {
        ...f.root,
        pin: async (...args) => {
          const pin = await f.root.pin(...args);
          return {
            ...pin,
            open: async (...open) => {
              const self = await pin.open(...open);
              return Object.assign(self, { identities: [] });
            },
          };
        },
      },
    }),
  ).rejects.toThrow('identified');
  await writeFile(`${f.folder}/.git`, `gitdir: ${f.parent}/unrecorded\n`);
  await expect(kernelTrash(f.input)).rejects.toThrow('metadata');
  expect(await readFile(`${f.folder}/clean`, 'utf8')).toBe('committed');
});
test('unknown roots, changed roots and unreadable recorded metadata refuse without a move', async () => {
  const f = await fresh();
  await expect(
    kernelTrash({ ...f.input, root: { ...f.root, resolve: () => ({ ok: false, error: 'outside' }) } }),
  ).rejects.toThrow('outside');
  await expect(
    kernelTrash({ ...f.input, root: { ...f.root, realPath: async () => f.source as FencedPath } }),
  ).rejects.toThrow('changed');
  await expect(
    kernelTrash({
      ...f.input,
      imports: folder => ({ ...f.imports(folder), resolve: () => ({ ok: false, error: 'outside' }) }),
    }),
  ).rejects.toThrow('metadata');
});
test('a mount, special entry, vanished identity or unreadable folder refuses', async () => {
  const f = await fresh();
  const identity = (await f.root.fileIdentity(`${f.folder}/clean` as FencedPath))!;
  const stat = (await f.root.lstat(`${f.folder}/clean` as FencedPath))!;
  for (const [root, reason] of [
    [{ ...f.root, fileIdentity: async () => ({ ...identity, device: -1n }) }, 'mount'],
    [{ ...f.root, fileIdentity: async () => undefined }, 'identified'],
    [{ ...f.root, lstat: async () => ({ ...stat, kind: 'other' as const }) }, 'not a file'],
  ] as const)
    await withPorts(f, async ports => await expect(ports.inspect('clean')).rejects.toThrow(reason), { root });
  await mkdir(`${f.folder}/tree`);
  await withPorts(f, async ports => await expect(ports.inspect('tree')).rejects.toThrow('unreadable'), {
    root: {
      ...f.root,
      entries: async () => {
        throw new Error('unreadable');
      },
    },
  });
  expect(await readFile(`${f.folder}/clean`, 'utf8')).toBe('committed');
});
test('wide non-ignored selections refuse plainly but collection has no entry limit', async () => {
  const f = await fresh();
  await mkdir(`${f.folder}/tree`);
  await mkdir(`${f.folder}/.fy-trash`, { mode: 0o700 });
  const stat = (await f.root.lstat(`${f.folder}/clean` as FencedPath))!;
  const root = {
    ...f.root,
    entries: async () => Array.from({ length: 2001 }, (_, index) => ({ ...stat, name: String(index) })),
  };
  await withPorts(
    f,
    async ports => {
      await expect(ports.inspect('tree')).rejects.toThrow('too many');
      await ports.collect();
    },
    { root },
  );
});
test('a changed old batch is skipped at the deletion guard without failing the command', async () => {
  const f = await fresh();
  await mkdir(`${f.folder}/.fy-trash/${batch}`, { recursive: true, mode: 0o700 });
  await writeFile(`${f.folder}/.fy-trash/${batch}/a`, 'keep');
  let deleting = false;
  const root: RootHandle = {
    ...f.root,
    fileIdentity: async path => (deleting ? undefined : await f.root.fileIdentity(path)),
    remove: async (_path, options) => {
      deleting = true;
      await options?.beforeDelete?.();
    },
  };
  let skipped = 0;
  await withPorts(f, async ports => await ports.collect(), {
    root,
    nowMs: () => made + TRASH_MAX_AGE_MS + 1,
    skippedCollection: () => {
      skipped++;
    },
  });
  expect(skipped).toBe(1);
  expect(await readFile(`${f.folder}/.fy-trash/${batch}/a`, 'utf8')).toBe('keep');
});

test('a whole ignored folder with 20,000 files is moved without walking it; expired repository bytes clear afterward', async () => {
  const f = await fresh();
  await writeFile(`${f.folder}/.gitignore`, 'bulk/\n');
  await setupGit(f.folder, 'add', '.gitignore');
  await setupGit(f.folder, 'commit', '-qm', 'ignore build files');
  await mkdir(`${f.folder}/bulk`);
  for (let at = 0; at < 20_000; at += 64)
    await Promise.all(
      Array.from({ length: Math.min(64, 20_000 - at) }, (_, n) =>
        writeFile(`${f.folder}/bulk/${at + n}`, `bytes-${at + n}`),
      ),
    );
  const old = `${made - TRASH_MAX_AGE_MS - 1}-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`;
  await mkdir(`${f.folder}/.fy-trash/${old}/.git`, { recursive: true, mode: 0o700 });
  await writeFile(`${f.folder}/.fy-trash/${old}/.git/marker`, 'old retained bytes');
  const root: RootHandle = {
    ...f.root,
    entries: async (path, options) => {
      if (String(path) === `${f.folder}/bulk`) throw new Error('ignored folder must not be walked');
      return await f.root.entries(path, options);
    },
  };
  const started = performance.now();
  const answer = await withPorts(
    f,
    async ports => {
      const moved = await trashPaths(ports, ['bulk']);
      await ports.collect();
      return moved;
    },
    { root },
  );
  const elapsedMs = performance.now() - started;
  expect(answer.refused).toEqual([]);
  expect(await readdir(answer.moved[0]!.trash)).toHaveLength(20_000);
  expect(await readFile(`${answer.moved[0]!.trash}/19999`, 'utf8')).toBe('bytes-19999');
  await expect(readdir(`${f.folder}/.fy-trash/${old}`)).rejects.toMatchObject({ code: 'ENOENT' });
  console.info(`fy rm ignored folder: 20000 entries, command ${elapsedMs.toFixed(1)}ms`);
});

test('one failed expired batch does not block a move or the next expired batch; failed logging is harmless', async () => {
  const f = await fresh();
  const old = `${made - TRASH_MAX_AGE_MS - 1}-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`;
  const other = `${made - TRASH_MAX_AGE_MS - 2}-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`;
  await mkdir(`${f.folder}/.fy-trash/${old}`, { recursive: true, mode: 0o700 });
  await mkdir(`${f.folder}/.fy-trash/${other}`);
  await writeFile(`${f.folder}/.fy-trash/${old}/a`, 'retained');
  let skipped = 0;
  const root: RootHandle = {
    ...f.root,
    remove: async (path, options) => {
      expect(await Bun.file(`${f.folder}/clean`).exists()).toBe(false);
      if (String(path).endsWith(`${old}/a`)) throw new Error('unreadable old batch');
      await f.root.remove(path, options);
    },
  };
  const answer = await withPorts(
    f,
    async ports => {
      const moved = await trashPaths(ports, ['clean']);
      await ports.collect();
      return moved;
    },
    {
      root,
      skippedCollection: () => {
        skipped++;
        throw new Error('logger off');
      },
    },
  );
  expect(answer.moved).toHaveLength(1);
  expect(skipped).toBe(1);
  expect(await readFile(`${f.folder}/.fy-trash/${old}/a`, 'utf8')).toBe('retained');
  await expect(readdir(`${f.folder}/.fy-trash/${other}`)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('a failed trash listing is logged once and never breaks a successful move', async () => {
  const f = await fresh();
  let skipped = 0;
  const root: RootHandle = {
    ...f.root,
    pin: async (...args) => {
      const pin = await f.root.pin(...args);
      return {
        ...pin,
        open: async (path, options) => {
          if (path === '.fy-trash') throw new Error('listing failed');
          return await pin.open(path, options);
        },
      };
    },
  };
  const answer = await withPorts(
    f,
    async ports => {
      const moved = await trashPaths(ports, ['clean']);
      await ports.collect();
      return moved;
    },
    {
      root,
      skippedCollection: () => {
        skipped++;
      },
    },
  );
  expect(answer.moved).toHaveLength(1);
  expect(skipped).toBe(1);
});

for (const outcome of ['retained', 'missing', 'unreadable'] as const)
  test(`a post-rename proof or sync error reports ${outcome} honestly`, async () => {
    const f = await fresh();
    let moved = false;
    const root: RootHandle = {
      ...f.root,
      trashRename: async (...args) => {
        await f.root.trashRename!(...args);
        moved = true;
        if (outcome === 'missing') await rename(String(args[1]), `${String(args[1])}.elsewhere`);
        throw new Error('sync or second look failed');
      },
      fileIdentity: async path => {
        if (moved && outcome === 'unreadable') throw new Error('proof unreadable');
        return await f.root.fileIdentity(path);
      },
    };
    const answer = await withPorts(f, async ports => await trashPaths(ports, ['clean']), { root });
    expect(answer.refused).toEqual([]);
    if (outcome === 'retained') {
      expect(answer.moved[0]?.trash).toBe(`${f.folder}/.fy-trash/${batch}/clean`);
      expect(await readFile(answer.moved[0]!.trash, 'utf8')).toBe('committed');
    } else {
      expect(answer.moved).toEqual([]);
      expect(answer.uncertain?.[0]?.reason).toContain(`${f.folder}/.fy-trash/${batch}`);
      if (outcome === 'missing') expect(answer.uncertain?.[0]?.reason).toContain('source is gone');
      expect(
        await readFile(`${f.folder}/.fy-trash/${batch}/clean${outcome === 'missing' ? '.elsewhere' : ''}`, 'utf8'),
      ).toBe('committed');
    }
  });

test('the real route gets its work folder only from the session credential and runs with Warden absent', async () => {
  const f = await fresh();
  const state = new MemoryStateFolder().port([WorktreesFile]);
  await state.write(WorktreesFile, { worktrees: [f.managed], intents: [] });
  const id = 'f1' as FerretId;
  let live = true;
  let currentFolder = f.folder;
  let workRoot = f.root;
  const stops: (() => Promise<void>)[] = [];
  const served = trashFeature.register({
    ready: async () => {},
    registry: {
      get: (asked: string) => (asked === id && live ? { id, folder: currentFolder, state: 'working' } : undefined),
    },
    kernel: {
      state,
      roots: {
        root: (kind: string, scope: { subfolder?: string }) =>
          kind === 'work' ? workRoot : f.imports(scope.subfolder!),
      },
      spawn: f.spawn,
      clock: { nowMs: () => made, sleep: async () => {} },
      lifecycle: { onStop: (fn: () => Promise<void>) => stops.push(fn), stopping: () => false },
    },
  } as never);
  const route = served.routes['POST /v1/worktrees/trash'];
  const call = (body: unknown, standing = ferretStanding(id)) =>
    route({
      ...standing,
      params: {},
      request: {
        method: 'POST',
        path: '/v1/worktrees/trash',
        query: new Map(),
        headers: new Map(),
        arrival: { kind: 'local' },
        text: async () => JSON.stringify(body),
      },
    } as never);
  await expect(call({ paths: ['clean'] }, ownerStanding())).rejects.toMatchObject({ code: 'ferret_required' });
  await expect(call({ paths: ['clean'], ferret: 'someone-else' })).rejects.toMatchObject({ code: 'invalid_request' });
  await expect(call({ paths: [] })).rejects.toMatchObject({ code: 'invalid_request' });
  const answer = await call({ paths: ['clean'] });
  const parsed = TrashPathsAnswerSchema.parse(JSON.parse(answer.body));
  expect(parsed.moved).toHaveLength(1);
  expect(await readFile(parsed.moved[0]!.trash, 'utf8')).toBe('committed');
  live = false;
  await expect(call({ paths: ['.gitignore'] })).rejects.toMatchObject({ code: 'trash_refused' });
  live = true;
  await mkdir(`${f.folder}/src`);
  await writeFile(`${f.folder}/src/new`, 'subfolder bytes');
  await state.write(WorktreesFile, { worktrees: [{ ...f.managed, relativeCwd: 'src' }], intents: [] });
  currentFolder = `${f.folder}/src`;
  const nested = TrashPathsAnswerSchema.parse(JSON.parse((await call({ paths: [`${f.folder}/src/new`] })).body));
  // A host that holds the whole work root retains paths in that root's trash, including the subfolder hierarchy.
  expect(nested.moved[0]?.trash).toContain(`${f.folder}/.fy-trash/`);
  expect(nested.moved[0]?.trash).toEndWith('/src/new');
  expect(await readFile(nested.moved[0]!.trash, 'utf8')).toBe('subfolder bytes');
  await writeFile(`${f.folder}/src/other`, 'keep');
  workRoot = { ...f.root, resolve: path => f.root.resolve(path === '' ? 'src' : path) };
  await expect(call({ paths: [`${f.folder}/src/other`] })).rejects.toThrow('whole work folder');
  expect(await readFile(`${f.folder}/src/other`, 'utf8')).toBe('keep');
  await stops[0]!();
});

test('the answer of fy rm comes before old trash is collected, and two requests share one collector', async () => {
  const f = await fresh();
  const state = new MemoryStateFolder().port([WorktreesFile]);
  await state.write(WorktreesFile, { worktrees: [f.managed], intents: [] });
  const id = 'f1' as FerretId;
  const old = `${made - TRASH_MAX_AGE_MS - 1}-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`;
  await mkdir(`${f.folder}/.fy-trash/${old}`, { recursive: true, mode: 0o700 });
  await writeFile(`${f.folder}/.fy-trash/${old}/a`, 'retained');
  await writeFile(`${f.folder}/other`, 'second');
  let open!: () => void;
  const gate = new Promise<void>(resolve => (open = resolve));
  let removes = 0;
  const workRoot: RootHandle = {
    ...f.root,
    remove: async (path, options) => {
      removes++;
      await gate;
      return await f.root.remove(path, options);
    },
  };
  const stops: (() => Promise<void>)[] = [];
  const served = trashFeature.register({
    ready: async () => {},
    registry: { get: (asked: string) => (asked === id ? { id, folder: f.folder, state: 'working' } : undefined) },
    kernel: {
      state,
      roots: {
        root: (kind: string, scope: { subfolder?: string }) =>
          kind === 'work' ? workRoot : f.imports(scope.subfolder!),
      },
      spawn: f.spawn,
      clock: { nowMs: () => made, sleep: async () => {} },
      lifecycle: { onStop: (fn: () => Promise<void>) => stops.push(fn), stopping: () => false },
    },
  } as never);
  const call = (paths: string[]) =>
    served.routes['POST /v1/worktrees/trash']!({
      ...ferretStanding(id),
      params: {},
      request: {
        method: 'POST',
        path: '/v1/worktrees/trash',
        query: new Map(),
        headers: new Map(),
        arrival: { kind: 'local' },
        text: async () => JSON.stringify({ paths }),
      },
    } as never);
  const first = TrashPathsAnswerSchema.parse(JSON.parse((await call(['clean'])).body));
  expect(first.moved).toHaveLength(1);
  expect(await readFile(`${f.folder}/.fy-trash/${old}/a`, 'utf8')).toBe('retained');
  const second = TrashPathsAnswerSchema.parse(JSON.parse((await call(['other'])).body));
  expect(second.moved).toHaveLength(1);
  open();
  await stops[0]!();
  expect(removes).toBe(2);
  await expect(readdir(`${f.folder}/.fy-trash/${old}`)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('an existing public trash directory is refused without changing its permissions or moving a file', async () => {
  const f = await fresh();
  await mkdir(`${f.folder}/.fy-trash`, { mode: 0o755 });
  await chmod(`${f.folder}/.fy-trash`, 0o755);
  await expect(withPorts(f, async ports => await trashPaths(ports, ['clean']))).rejects.toThrow('must be private');
  expect((await lstat(`${f.folder}/.fy-trash`)).mode & 0o7777).toBe(0o755);
  expect(await readFile(`${f.folder}/clean`, 'utf8')).toBe('committed');
});

test('a private trash folder whose batch cannot be created gives a plain refusal and leaves the source', async () => {
  const f = await fresh();
  await mkdir(`${f.folder}/.fy-trash`, { mode: 0o700 });
  await expect(
    withPorts(f, async ports => await trashPaths(ports, ['clean']), {
      root: {
        ...f.root,
        makeDirectory: async (path, options) => {
          if (path === `${f.folder}/.fy-trash/${batch}`) throw new Error('EACCES private host path');
          await f.root.makeDirectory(path, options);
        },
      },
    }),
  ).rejects.toThrow('the private trash batch could not be made; ask your lead');
  expect(await readFile(`${f.folder}/clean`, 'utf8')).toBe('committed');
});

// This case does real disk work, not a pause: it writes 1 200 files and then collects them over several runs. That takes a
// fraction of a second on a quiet disk and many seconds on a busy server, so it gets an honest ceiling instead of bun's 5 s default.
const COLLECTION_RUN_TIMEOUT_MS = 60_000;

test(
  'collection removes at most 500 entries a run, goes on where the disk stands and never lists children through the work root',
  async () => {
    const f = await fresh();
    await mkdir(`${f.folder}/.fy-trash/${batch}`, { recursive: true, mode: 0o700 });
    for (let at = 0; at < 1_200; at += 64)
      await Promise.all(
        Array.from({ length: Math.min(64, 1_200 - at) }, (_, n) =>
          writeFile(`${f.folder}/.fy-trash/${batch}/${at + n}`, 'retained'),
        ),
      );
    const root: RootHandle = {
      ...f.root,
      entries: async (path, options) => {
        if (path === `${f.folder}/.fy-trash/${batch}`) throw new Error('collection must not inspect children');
        return await f.root.entries(path, options);
      },
    };
    const left: number[] = [];
    for (let run = 0; run < 5; run++) {
      await withPorts(f, async ports => await ports.collect(), { root, nowMs: () => made + TRASH_MAX_AGE_MS + 1 });
      const rest = await readdir(`${f.folder}/.fy-trash/${batch}`).catch(() => undefined);
      if (rest === undefined) break;
      left.push(rest.length);
    }
    expect(left).toHaveLength(2);
    expect(left[0]!).toBeGreaterThanOrEqual(700);
    expect(left[0]!).toBeLessThan(1_200);
    expect(left[1]!).toBeLessThan(left[0]! - 400);
    await expect(readdir(`${f.folder}/.fy-trash/${batch}`)).rejects.toMatchObject({ code: 'ENOENT' });
  },
  COLLECTION_RUN_TIMEOUT_MS,
);

test('a stop in the middle ends collection cleanly between two entries and the next run goes on', async () => {
  const f = await fresh();
  await mkdir(`${f.folder}/.fy-trash/${batch}`, { recursive: true, mode: 0o700 });
  for (let n = 0; n < 40; n++) await writeFile(`${f.folder}/.fy-trash/${batch}/${n}`, 'retained');
  let pauses = 0;
  let skipped = 0;
  const old = { nowMs: () => made + TRASH_MAX_AGE_MS + 1 };
  await withPorts(f, async ports => await ports.collect(), {
    ...old,
    pause: async () => {
      pauses++;
    },
    stopping: () => pauses >= 10,
    skippedCollection: () => {
      skipped++;
    },
  });
  expect(pauses).toBe(10);
  expect(skipped).toBe(0);
  expect(await readdir(`${f.folder}/.fy-trash/${batch}`)).toHaveLength(30);
  await withPorts(f, async ports => await ports.collect(), old);
  await expect(readdir(`${f.folder}/.fy-trash/${batch}`)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('a link inside an old batch goes as a link; what it points at, in or out of the folder, is untouched', async () => {
  const f = await fresh();
  await mkdir(`${f.parent}/elsewhere`);
  await writeFile(`${f.parent}/elsewhere/keep`, 'outside');
  await mkdir(`${f.folder}/.fy-trash/${batch}`, { recursive: true, mode: 0o700 });
  await symlink(`${f.parent}/elsewhere`, `${f.folder}/.fy-trash/${batch}/out`);
  await symlink(`${f.folder}/clean`, `${f.folder}/.fy-trash/${batch}/in`);
  await withPorts(f, async ports => await ports.collect(), { nowMs: () => made + TRASH_MAX_AGE_MS + 1 });
  await expect(readdir(`${f.folder}/.fy-trash/${batch}`)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(`${f.parent}/elsewhere/keep`, 'utf8')).toBe('outside');
  expect(await readFile(`${f.folder}/clean`, 'utf8')).toBe('committed');
});

test('an unsafe name in an old batch is skipped, not followed', async () => {
  const f = await fresh();
  await mkdir(`${f.folder}/.fy-trash/${batch}`, { recursive: true, mode: 0o700 });
  await writeFile(`${f.folder}/.fy-trash/${batch}/a`, 'keep');
  let skipped = 0;
  await withPorts(f, async ports => await ports.collect(), {
    nowMs: () => made + TRASH_MAX_AGE_MS + 1,
    root: {
      ...f.root,
      pin: async (...args) => {
        const pin = await f.root.pin(...args);
        return {
          ...pin,
          open: async (path, options) => {
            const opened = await pin.open(path, options);
            return path === '.fy-trash'
              ? opened
              : Object.assign(opened, {
                  list: async () => ({ entries: [{ name: '..', type: 'dir' as const }], truncated: false }),
                });
          },
        };
      },
    },
    skippedCollection: () => {
      skipped++;
    },
  });
  expect(skipped).toBe(1);
  expect(await readFile(`${f.folder}/.fy-trash/${batch}/a`, 'utf8')).toBe('keep');
});

test('an entry on another device is never emptied or listed by collection', async () => {
  const f = await fresh();
  await mkdir(`${f.folder}/.fy-trash/${batch}`, { recursive: true, mode: 0o700 });
  await writeFile(`${f.folder}/.fy-trash/${batch}/a`, 'on another mount');
  let removed = 0;
  await withPorts(f, async ports => await ports.collect(), {
    nowMs: () => made + TRASH_MAX_AGE_MS + 1,
    root: {
      ...f.root,
      fileIdentity: async path => {
        const real = await f.root.fileIdentity(path);
        return String(path).endsWith(`${batch}/a`) && real !== undefined
          ? { ...real, device: `${String(real.device)}-other` as never }
          : real;
      },
      remove: async (path, options) => {
        if (String(path).endsWith(`${batch}/a`)) removed++;
        return await f.root.remove(path, options);
      },
    },
  });
  expect(removed).toBe(0);
  expect(await readFile(`${f.folder}/.fy-trash/${batch}/a`, 'utf8')).toBe('on another mount');
});

test("after fy rm, Git's own status shows the trash as Ferretry's, not as ignored content; other ignored and tracked files still count", async () => {
  const f = await fresh();
  await writeFile(`${f.folder}/new`, 'untracked');
  await withPorts(f, async ports => await trashPaths(ports, ['new']));
  const status = async () =>
    parseWorktreeStatus(
      await setupGit(
        f.folder,
        'status',
        '--porcelain=v2',
        '-z',
        '--untracked-files=all',
        '--ignored=matching',
        '--ignore-submodules=all',
      ),
    );
  expect(await readFile(`${f.folder}/.fy-trash/${batch}/new`, 'utf8')).toBe('untracked');
  expect(await status()).toMatchObject({ ignored: false, untracked: false, staged: false });
  await writeFile(`${f.folder}/.gitignore`, 'build/\n');
  await mkdir(`${f.folder}/build`);
  await writeFile(`${f.folder}/build/out`, 'x');
  expect(await status()).toMatchObject({ ignored: true });
  await rm(`${f.folder}/build`, { recursive: true });
  await setupGit(f.folder, 'add', '-f', `.fy-trash/${batch}/new`);
  expect(await status()).toMatchObject({ staged: true });
});
