import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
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
      await mkdir(`${f.folder}/.fy-trash`);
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
  await mkdir(`${f.folder}/.fy-trash/${batch}/nested`, { recursive: true });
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
test('wide selections and overlarge trash listings refuse before any move or deletion', async () => {
  const f = await fresh();
  await mkdir(`${f.folder}/tree`);
  await mkdir(`${f.folder}/.fy-trash`);
  const stat = (await f.root.lstat(`${f.folder}/clean` as FencedPath))!;
  const root = {
    ...f.root,
    entries: async () => Array.from({ length: 2001 }, (_, index) => ({ ...stat, name: String(index) })),
  };
  await withPorts(
    f,
    async ports => {
      await expect(ports.inspect('tree')).rejects.toThrow('too many');
      await expect(ports.collect()).rejects.toThrow('too many');
    },
    { root },
  );
});
test('a changed old batch is refused at the deletion guard', async () => {
  const f = await fresh();
  await mkdir(`${f.folder}/.fy-trash/${batch}`, { recursive: true });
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
  await withPorts(f, async ports => await expect(ports.collect()).rejects.toThrow('old trash changed'), {
    root,
    nowMs: () => made + TRASH_MAX_AGE_MS + 1,
  });
  expect(await readFile(`${f.folder}/.fy-trash/${batch}/a`, 'utf8')).toBe('keep');
});

test('the real route gets its work folder only from the session credential and runs with Warden absent', async () => {
  const f = await fresh();
  const state = new MemoryStateFolder().port([WorktreesFile]);
  await state.write(WorktreesFile, { worktrees: [f.managed], intents: [] });
  const id = 'f1' as FerretId;
  let live = true;
  const served = trashFeature.register({
    ready: async () => {},
    registry: {
      get: (asked: string) => (asked === id && live ? { id, folder: f.folder, state: 'working' } : undefined),
    },
    kernel: {
      state,
      roots: {
        root: (kind: string, scope: { subfolder?: string }) => (kind === 'work' ? f.root : f.imports(scope.subfolder!)),
      },
      spawn: f.spawn,
      clock: { nowMs: () => made },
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
});
