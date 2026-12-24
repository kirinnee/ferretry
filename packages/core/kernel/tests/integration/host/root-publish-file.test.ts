import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  appendFile,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FencedPath, RootHandle, RootName, RootOpenedBytes } from '../../../contract/index.ts';
import { type HostFs, nodeFs } from '../../../host/index.ts';
import { type DescriptorCalls, loadDescriptorCalls } from '../../../host/adapters/pinned/descriptor-calls.ts';
import { type RootsOptions, rootsPortFor } from '../../../host/roots.ts';

/**
 * `RootHandle.publishFile` over the real disk: a file already in `downloads`, held open, is moved onto a name in one step. Every
 * row runs twice: with the host's own way to reach a held folder, and with none (macOS has no `/proc/self/fd`), where the C
 * library's descriptor calls do it (`root-rename-ffi.test.ts`). On Linux that second way is `libc`'s, not a Mac's.
 */
const parents: string[] = [];
const open: RootOpenedBytes[] = [];
afterEach(async () => {
  for (const held of open.splice(0)) await held.close();
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const NEW = 'the new program';
const OLD = 'the old program';

let descriptorCallsOnly = false;
/** Set by a row to make the one rename fail, whichever way it is made. */
let renameFails: Error | undefined;
beforeEach(() => {
  renameFails = undefined;
});
const hostFs = (): HostFs => {
  if (!descriptorCallsOnly) {
    const fs = nodeFs(() => crypto.randomUUID());
    return {
      ...fs,
      rename: async (from, to) => {
        if (renameFails !== undefined) throw renameFails;
        await fs.rename(from, to);
      },
    };
  }
  const calls = (): DescriptorCalls => {
    const real = loadDescriptorCalls();
    return {
      ...real,
      renameat: (from, fromName, to, toName) => {
        if (renameFails !== undefined) throw renameFails;
        real.renameat(from, fromName, to, toName);
      },
    };
  };
  return nodeFs(() => crypto.randomUUID(), {
    descriptorFolder: '/nonexistent-descriptor-folder',
    descriptorCalls: calls,
  });
};

async function world(
  wrap: (fs: HostFs) => HostFs = fs => fs,
  options: RootsOptions = {},
  name: RootName = 'downloads',
) {
  const parent = await mkdtemp(join(tmpdir(), 'fy-publish-file-'));
  parents.push(parent);
  const home = join(parent, 'home');
  const base = join(home, 'state/tool', name);
  await mkdir(join(base, 'stage'), { recursive: true, mode: 0o700 });
  await writeFile(join(base, 'stage/tool'), NEW, { mode: 0o644 });
  const roots = rootsPortFor(
    wrap(hostFs()),
    { home, plugin: 'tool', worktrees: `${home}-w` },
    [name],
    () => undefined,
    options,
  );
  const root = roots.root(name) as RootHandle & Required<Pick<RootHandle, 'openBytes' | 'publishFile'>>;
  const at = (relative: string): FencedPath => join(base, relative) as FencedPath;
  const held = async (relative = 'stage/tool'): Promise<RootOpenedBytes> => {
    const file = await root.openBytes(at(relative));
    if (file === undefined) throw new Error('nothing to hold');
    open.push(file);
    return file;
  };
  return { parent, base, roots, root, at, held };
}
const ready = { mode: 0o700, sha256: sha(NEW) };
const refusal = async (moving: Promise<unknown>): Promise<string> =>
  await moving.then(
    () => 'moved',
    (error: unknown) => (error as { refusal?: string }).refusal ?? String(error),
  );

describe.each([
  ['the host’s own way', false],
  ['descriptor calls only', true],
] as const)('publishFile (%s)', (_way, callsOnly) => {
  beforeAll(() => {
    descriptorCallsOnly = callsOnly;
  });

  describe('moves the held file', () => {
    test('to a new name in folders it makes (0700), with exactly the mode, and the held file answers for its new name', async () => {
      const w = await world();
      const file = await w.held();
      expect(await file.sha256?.()).toBe(sha(NEW));
      await w.root.publishFile(file, w.at('tool/1.0/bin/tool'), ready);
      expect(await readFile(w.at('tool/1.0/bin/tool'), 'utf8')).toBe(NEW);
      const made = await stat(w.at('tool/1.0/bin/tool'), { bigint: true });
      expect([made.dev, made.ino, made.mode & 0o777n]).toEqual([file.identity.device, file.identity.inode, 0o700n]);
      expect((await stat(w.at('tool/1.0'))).mode & 0o777).toBe(0o700);
      expect(await readdir(w.at('stage'))).toEqual([]);
      expect(await file.stillNames()).toBe(true);
      // Moved once more by the same held file: the candidate that was checked becomes the install.
      await w.root.publishFile(file, w.at('tool/current'), ready);
      expect(await readFile(w.at('tool/current'), 'utf8')).toBe(NEW);
      expect(await readdir(w.at('tool/1.0/bin'))).toEqual([]);
    });

    test('over a cut-off copy in one step, while a process still runs the old file: that process keeps its copy', async () => {
      const w = await world();
      const script = '#!/bin/sh\nread line\necho "old $line"\n';
      await writeFile(w.at('tool'), script, { mode: 0o700 });
      const running = Bun.spawn([w.at('tool')], { stdin: 'pipe', stdout: 'pipe' });
      await w.root.publishFile(await w.held(), w.at('tool'), ready);
      expect(await readFile(w.at('tool'), 'utf8')).toBe(NEW);
      running.stdin.write('still here\n');
      await running.stdin.end();
      expect(await new Response(running.stdout).text()).toBe('old still here\n');
    });

    test('a long file is hashed whole, past the read window', async () => {
      const w = await world();
      const long = 'x'.repeat(2_500_001);
      await writeFile(w.at('stage/tool'), long);
      const file = await w.held();
      expect(await file.sha256?.()).toBe(sha(long));
      await w.root.publishFile(file, w.at('tool'), { mode: 0o700, sha256: sha(long) });
      expect((await stat(w.at('tool'))).size).toBe(2_500_001);
    });
  });

  describe('refuses, moves nothing and leaves the old file', () => {
    const stays = async (w: Awaited<ReturnType<typeof world>>, moving: Promise<unknown>, why: string) => {
      expect(await refusal(moving)).toBe(why);
      expect(await readFile(w.at('tool'), 'utf8')).toBe(OLD);
    };
    const withOld = async (...args: Parameters<typeof world>) => {
      const w = await world(...args);
      await writeFile(w.at('tool'), OLD, { mode: 0o700 });
      return w;
    };

    test('content that changed INSIDE the held file since it was checked, even with its times set back', async () => {
      const w = await withOld();
      const file = await w.held();
      const before = await stat(w.at('stage/tool'));
      await writeFile(w.at('stage/tool'), 'the bad program');
      await utimes(w.at('stage/tool'), before.atime, before.mtime);
      await stays(w, w.root.publishFile(file, w.at('tool'), ready), 'changed');
    });

    test('a file that changes while it is hashed', async () => {
      let grow: (() => Promise<void>) | undefined;
      const w = await withOld(fs => ({
        ...fs,
        openRead: async path => {
          const file = await fs.openRead(path);
          return {
            ...file,
            readInto: async (into, offset) => {
              const read = await (file.readInto as NonNullable<typeof file.readInto>)(into, offset);
              if (read === 0) await grow?.();
              return read;
            },
          };
        },
      }));
      const file = await w.held();
      grow = async () => await appendFile(w.at('stage/tool'), 'more');
      await stays(w, w.root.publishFile(file, w.at('tool'), ready), 'changed');
    });

    test('another file, a link or nothing at the held file’s name', async () => {
      const w = await withOld();
      const file = await w.held();
      await rename(w.at('stage/tool'), w.at('stage/aside'));
      await stays(w, w.root.publishFile(file, w.at('tool'), ready), 'changed');
      await writeFile(w.at('stage/tool'), NEW);
      await stays(w, w.root.publishFile(file, w.at('tool'), ready), 'changed');
      await rm(w.at('stage/tool'));
      await symlink(w.at('stage/aside'), w.at('stage/tool'));
      await stays(w, w.root.publishFile(file, w.at('tool'), ready), 'link_escape');
    });

    test('a second name of the held file, and a file of another user (or a user nobody knows)', async () => {
      const w = await withOld();
      const file = await w.held();
      await link(w.at('stage/tool'), w.at('stage/second'));
      await stays(w, w.root.publishFile(file, w.at('tool'), ready), 'hard_link');
      for (const daemonUid of [(process.getuid?.() ?? 0) + 1, null]) {
        const other = await withOld(undefined, { daemonUid });
        await stays(other, other.root.publishFile(await other.held(), other.at('tool'), ready), 'outside');
      }
    });

    test('a link or a folder at the target, a link on the way, a place outside the root, and its own name', async () => {
      const w = await withOld();
      const file = await w.held();
      await symlink(w.at('tool'), w.at('linked'));
      await mkdir(w.at('folder'));
      await symlink(w.parent, w.at('out'));
      await symlink(w.at('folder'), w.at('inside'));
      expect(await refusal(w.root.publishFile(file, w.at('linked'), ready))).toBe('link_escape');
      expect(await refusal(w.root.publishFile(file, w.at('folder'), ready))).toBe('not_a_file');
      expect(await refusal(w.root.publishFile(file, w.at('out/tool'), ready))).toBe('link_escape');
      // A link to another folder of the SAME root is a link on the way all the same, at either end.
      expect(await refusal(w.root.publishFile(file, w.at('inside/tool'), ready))).toBe('link_escape');
      expect(await readdir(w.at('folder'))).toEqual([]);
      await symlink(w.at('stage'), w.at('alias'));
      expect(await refusal(w.root.publishFile(await w.held('alias/tool'), w.at('tool'), ready))).toBe('link_escape');
      expect(await refusal(w.root.publishFile(file, join(w.parent, 'tool') as FencedPath, ready))).toBe('outside');
      expect(await refusal(w.root.publishFile(file, w.at('stage/tool'), ready))).toBe('outside');
      expect(await readdir(w.parent)).toEqual(['home']);
      expect(await readFile(w.at('tool'), 'utf8')).toBe(OLD);
      expect(await readFile(w.at('stage/tool'), 'utf8')).toBe(NEW);
    });

    test('a target on another device: refused by name, never copied', async () => {
      const w = await withOld(fs => ({
        ...fs,
        openDirectory: async path => {
          const folder = await fs.openDirectory(path);
          if (!path.endsWith('/stage')) return folder;
          return { ...folder, identity: { ...folder.identity, device: folder.identity.device + 1n } };
        },
        identity: async path => {
          const found = await fs.identity(path);
          return found !== undefined && path.endsWith('/stage') ? { ...found, device: found.device + 1n } : found;
        },
      }));
      await stays(w, w.root.publishFile(await w.held(), w.at('tool'), ready), 'cross_device');
    });

    test('a held file that is closed, is another handle’s, or is a look-alike', async () => {
      const w = await withOld();
      const file = await w.held();
      const another = w.roots.root('downloads') as typeof w.root;
      await stays(w, another.publishFile(file, w.at('tool'), ready), 'not_declared');
      await stays(w, w.root.publishFile({ ...file }, w.at('tool'), ready), 'not_declared');
      await file.close();
      await stays(w, w.root.publishFile(file, w.at('tool'), ready), 'not_declared');
    });

    test('any other root', async () => {
      const w = await world(undefined, {}, 'agent-homes');
      expect(await refusal(w.root.publishFile(await w.held(), w.at('tool'), ready))).toBe('read_only');
      expect(await readdir(w.base)).toEqual(['stage']);
    });

    test('a rename the system refuses is `changed`; a folder sync that fails after it is thrown with the new file in place', async () => {
      const eio = Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      const refused = await withOld();
      renameFails = eio;
      await stays(refused, refused.root.publishFile(await refused.held(), refused.at('tool'), ready), 'changed');
      renameFails = undefined;
      type Folder = Awaited<ReturnType<HostFs['openDirectory']>>;
      // The same object, not a copy: the descriptor calls prove a folder by the very object the host opened.
      const failing = (folder: Folder): Folder => {
        const sync = folder.sync.bind(folder);
        return Object.assign(folder, {
          sync: async () => {
            if ((await readFile(late.at('tool'), 'utf8')) === NEW) throw eio;
            await sync();
          },
        });
      };
      const late = await withOld(fs => ({
        ...fs,
        openDirectory: async path => failing(await fs.openDirectory(path)),
      }));
      const file = await late.held();
      expect(await refusal(late.root.publishFile(file, late.at('tool'), ready))).toContain('EIO');
      expect(await readFile(late.at('tool'), 'utf8')).toBe(NEW);
      expect(await late.root.fileIdentity(late.at('tool'))).toEqual(file.identity);
      expect(await file.stillNames()).toBe(true);
    });

    test('a rename that meets a full disk says so instead of `changed`', async () => {
      const full = Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' });
      const w = await withOld();
      renameFails = full;
      await stays(
        w,
        w.root.publishFile(await w.held(), w.at('tool'), ready),
        'Error: ENOSPC: no space left on device, rename',
      );
    });

    test('a mode that is no mode', async () => {
      const w = await withOld();
      await stays(w, w.root.publishFile(await w.held(), w.at('tool'), { ...ready, mode: -1 }), 'outside');
    });

    test('a folder that cannot be made because the disk is full is thrown as the system says it', async () => {
      const full = Object.assign(new Error('ENOSPC: no space left on device, mkdir'), { code: 'ENOSPC' });
      const w = await world(fs => ({
        ...fs,
        mkdir: async () => {
          throw full;
        },
      }));
      expect(await refusal(w.root.publishFile(await w.held(), w.at('new/tool'), ready))).toContain('ENOSPC');
      expect(await readFile(w.at('stage/tool'), 'utf8')).toBe(NEW);
    });
  });
});
