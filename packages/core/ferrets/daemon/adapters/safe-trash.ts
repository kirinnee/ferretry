import { dirname, relative } from 'node:path';
import type { RootHandle, RootIdentity, SpawnPort } from '@ferretry/kernel/contract';
import type { ManagedWorktree } from '../lib/worktrees/types.ts';
import { KernelGitRunner } from './git/runner.ts';
import { createRepoWorktreeAccess } from './worktrees/repo-access.ts';
import { expiredTrash, TRASH_ENTRY_LIMIT, TRASH_FOLDER, trashGit, trashGitRefusal } from '../lib/safe-trash.ts';
import type { TrashPathsPorts } from '../lib/trash-paths.ts';

const fail = (why: string): never => {
  throw new Error(why);
};
const same = (a: RootIdentity | undefined, b: RootIdentity) => a?.device === b.device && a.inode === b.inode;

/** A managed checkout's Git metadata is read through its recorded roots, never a caller-supplied folder. */
export async function kernelTrash(input: {
  readonly root: RootHandle;
  readonly imports: (folder: string) => RootHandle;
  readonly managed: ManagedWorktree;
  readonly spawn: SpawnPort;
  readonly current: () => Promise<void>;
  readonly nowMs: () => number;
  readonly batch: () => string;
  readonly skippedCollection?: () => void;
}): Promise<TrashPathsPorts & { close(): Promise<void> }> {
  const { root, managed } = input;
  const at = (name: string) => {
    const resolved = root.resolve(name);
    return resolved.ok ? resolved.value : fail('path is outside the work folder');
  };
  const folder = at('');
  if (folder !== managed.path) fail('fy rm cannot reach the whole work folder from this subfolder; ask your lead');
  if ((await root.realPath(folder)) !== folder) fail('the work folder changed');
  const metadata = [managed.gitDir, managed.commonDir];
  const access = createRepoWorktreeAccess(path => {
    const handle =
      path === managed.path || path.startsWith(`${managed.path}/`)
        ? input.imports(managed.path)
        : metadata.includes(path)
          ? input.imports(path)
          : fail('repository metadata is not recorded for this work folder');
    const resolved = handle.resolve(path);
    return resolved.ok ? { root: handle, fenced: resolved.value } : fail('repository metadata is not readable');
  });
  const repository = await access.repository(managed.commonDir);
  let checkout: Awaited<ReturnType<typeof access.checkout>> | undefined;
  let held: Awaited<ReturnType<RootHandle['pin']>> | undefined;
  try {
    checkout = await access.checkout(managed.path, repository);
    held = await root.pin(folder);
    const self = await held.open('');
    const rootIdentity = self.identities.at(-1);
    await self.close();
    const own =
      rootIdentity === undefined
        ? fail('the work folder cannot be identified')
        : { device: rootIdentity.dev, inode: rootIdentity.ino };
    const pin = held;
    const checked = checkout;
    const git = new KernelGitRunner(
      {
        runBytes: async (program, args, options) =>
          await input.spawn.runBytes(program, args, { ...options, cwd: pin.policyCwd }),
      },
      { killOnOutputLimit: true },
    );
    const prefix = relative(managed.path, folder);
    const run = async (args: readonly string[]) => {
      await input.current();
      await checked.verify();
      const result = await git.run({ cwd: pin.policyCwd, gitMetadata: checked.gitMetadata, args });
      if (result.exitCode !== 0 || result.stdoutTruncated || result.stderrTruncated)
        fail('Git could not give a complete answer');
      return new TextDecoder('utf-8', { fatal: true }).decode(result.stdout);
    };
    const policy = async (path: string) => {
      const status = await run([
        'status',
        '--porcelain=v2',
        '-z',
        '--untracked-files=all',
        '--ignored=matching',
        '--ignore-submodules=all',
      ]);
      const stages = await run(['ls-files', '--stage', '-z']);
      const facts =
        trashGit(status, stages, prefix === '' ? '' : `${prefix}/`) ?? fail('Git returned an unknown answer');
      const refused = trashGitRefusal(facts, path);
      if (refused !== undefined) fail(refused);
      return facts.ignoredFolders.includes(path);
    };
    /** Never follow a link on the way; the move independently enforces this through held descriptors. */
    const parents = async (path: string) => {
      const parts = path.split('/').slice(0, -1);
      for (let index = 1; index <= parts.length; index++)
        if ((await root.lstat(at(parts.slice(0, index).join('/'))))?.kind !== 'directory')
          fail('a parent is missing or is a link');
    };
    const inspect = async (path: string): Promise<string> => {
      await input.current();
      await parents(path);
      const ignored = await policy(path);
      const entries: unknown[] = [];
      const walk = async (name: string): Promise<void> => {
        if (entries.length >= TRASH_ENTRY_LIMIT) fail('too many files to check: name smaller folders');
        const stat = (await root.lstat(at(name))) ?? fail('a path is missing or unreadable');
        const identity = (await root.fileIdentity(at(name))) ?? fail('a path cannot be identified');
        if (identity.device !== own.device)
          fail(
            'This path is on another disk or mount. Use mv <path> somewhere inside the work folder, or ask your lead.',
          );
        if (stat.kind === 'other') fail('not a file, folder or link');
        entries.push([name, stat, String(identity.device), String(identity.inode)]);
        if (stat.kind !== 'directory' || ignored) return;
        const children = await root.entries(at(name), { strict: true });
        if (children.length > TRASH_ENTRY_LIMIT - entries.length) fail('too many files to check: name smaller folders');
        for (const child of [...children].sort((a, b) => a.name.localeCompare(b.name))) {
          if (child.name.toLowerCase() === '.git' || child.name.toLowerCase() === TRASH_FOLDER)
            fail('another repository or a protected trash folder');
          await walk(`${name}/${child.name}`);
        }
      };
      await walk(path);
      return JSON.stringify(entries);
    };
    const trashFolder = async () => {
      const found = await root.lstat(at(TRASH_FOLDER));
      if (found === undefined) return false;
      if (found.kind !== 'directory' || (await root.realPath(at(TRASH_FOLDER))) !== `${folder}/${TRASH_FOLDER}`)
        fail('the trash folder is not a plain folder');
      if (found.mode !== 0o700) fail('the trash folder must be private (mode 0700); ask your lead');
      return true;
    };
    return {
      folder,
      batch: input.batch,
      inspect: async path => await inspect(path),
      collect: async () => {
        const skipped = () => {
          try {
            input.skippedCollection?.();
          } catch {
            /* Logging cannot block a move either. */
          }
        };
        try {
          if (!(await trashFolder())) return;
          const entries = await root.entries(at(TRASH_FOLDER), { strict: true });
          for (const entry of entries) {
            if (entry.kind !== 'directory' || !expiredTrash(entry.name, input.nowMs())) continue;
            try {
              const path = `${TRASH_FOLDER}/${entry.name}`;
              await parents(path);
              if ((await root.lstat(at(path)))?.kind !== 'directory') fail('the old trash changed');
              const identity = (await root.fileIdentity(at(path))) ?? fail('the old trash changed');
              await root.remove(at(path), {
                expectedIdentity: identity,
                beforeDelete: async () => {
                  // Each removal is identity-bound; parents must still be plain and inside this work folder.
                  await input.current();
                  if (!(await trashFolder()) || !same(await root.fileIdentity(at(path)), identity))
                    fail('the old trash changed');
                },
              });
            } catch {
              skipped();
            }
          }
        } catch {
          skipped();
        }
      },
      prepare: async batch => {
        // RootHandle.makeDirectory creates new folders with its owner-only 0700 default.
        // A non-root daemon able to create its batch in an existing 0700 folder is its owner;
        // another user's folder refuses creation itself. A daemon run as root is not covered.
        if (!(await trashFolder())) await root.makeDirectory(at(TRASH_FOLDER));
        await trashFolder();
        const ignore = at(`${TRASH_FOLDER}/.gitignore`);
        if ((await root.lstat(ignore)) === undefined) await root.writeText(ignore, '*\n', { exclusive: true });
        const ignoreStat = await root.lstat(ignore);
        if (ignoreStat?.kind !== 'file' || ignoreStat.links !== 1 || (await root.realPath(ignore)) !== ignore)
          fail('the trash .gitignore is not a plain file');
        if ((await root.readText(ignore, 10)) !== '*\n') fail('the trash .gitignore is not the command’s own');
        if ((await root.lstat(at(`${TRASH_FOLDER}/${batch}`))) !== undefined) fail('this trash batch already exists');
        await root
          .makeDirectory(at(`${TRASH_FOLDER}/${batch}`))
          .catch(() => fail('the private trash batch could not be made; ask your lead'));
      },
      move: async (path, batch, proof): Promise<void | 'missing' | 'uncertain'> => {
        const identity = (await root.fileIdentity(at(path))) ?? fail('the source changed');
        const target = `${TRASH_FOLDER}/${batch}/${path}`;
        await root.makeDirectory(at(dirname(target)));
        const trashMove =
          root.trashRename ??
          fail(
            'Atomic trash moves are unavailable here. Use mv <path> somewhere inside the work folder, or ask your lead.',
          );
        try {
          await trashMove(at(path), at(target), identity, async () => {
            if ((await inspect(path)) !== proof) fail('the source changed after it was checked');
            await trashFolder();
            await parents(target);
            await input.current();
          });
        } catch (error) {
          // A sync or second look can fail after rename. Report retained bytes as moved, never as refused.
          try {
            const source = await root.fileIdentity(at(path));
            const retained = await root.fileIdentity(at(target));
            if (!same(source, identity)) return same(retained, identity) ? undefined : 'missing';
          } catch {
            return 'uncertain';
          }
          const reason =
            typeof error === 'object' && error !== null ? (error as { readonly refusal?: unknown }).refusal : undefined;
          if (reason === 'no_descriptor_reach' || reason === 'cross_device')
            fail(
              'The move cannot be done on this disk. Use mv <path> somewhere inside the work folder, or ask your lead.',
            );
          throw error;
        }
      },
      close: async () => {
        await pin.close();
        await checked.close();
        await repository.close();
      },
    };
  } catch (error) {
    await held?.close();
    await checkout?.close();
    await repository.close();
    throw error;
  }
}
