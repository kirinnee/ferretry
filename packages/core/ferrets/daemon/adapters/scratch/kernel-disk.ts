import path from 'node:path';
import type { FencedPath, RootHandle } from '@ferretry/kernel/contract';
import type { ScratchDisk, ScratchLook, ScratchScan } from '../../lib/scratch/ports.ts';

/** The most entries one unit may hold for a scan to look through it; more is kept, never half-judged. */
const MAX_SCANNED_ENTRIES = 200_000;
const MAX_DEPTH = 64;

const bigPair = (identity: string): { readonly device: bigint; readonly inode: bigint } => {
  const [device, inode] = identity.split(':') as [string, string];
  return { device: BigInt(device), inode: BigInt(inode) };
};

/** The scratch disk, through the kernel's narrow `scratch` root: it names only a unit, its inside and its held name. */
export function kernelScratchDisk(root: RootHandle): ScratchDisk {
  const fence = (target: string): FencedPath => {
    const resolved = root.resolve(target);
    if (!resolved.ok) throw new Error('the scratch root refuses that name');
    return resolved.value;
  };
  const look = async (target: string): Promise<ScratchLook> => {
    const named = fence(target);
    const found = await root.lstat(named);
    if (found === undefined) return { kind: 'missing' };
    if (found.kind !== 'directory') return { kind: 'other' };
    const identity = await root.fileIdentity(named);
    return identity === undefined
      ? { kind: 'other' }
      : { kind: 'directory', identity: `${identity.device}:${identity.inode}` };
  };
  return {
    look,
    scan: async (target): Promise<ScratchScan> => {
      let newest = 0;
      let seen = 0;
      const visit = async (folder: string, depth: number): Promise<string | undefined> => {
        if (depth > MAX_DEPTH) return 'it is nested too deeply to look through';
        const entries = await root.entries(fence(folder), { strict: true });
        // A bare or mirror repository (or a separate git directory) has no `.git` name but holds the same unpushed commits.
        const has = (name: string, kind: string) => entries.some(entry => entry.name === name && entry.kind === kind);
        if (has('HEAD', 'file') && has('objects', 'directory') && has('refs', 'directory'))
          return 'a git repository is inside';
        for (const entry of entries) {
          // `.git` anywhere (a clone, a worktree link, a bare repository) may hold unpushed work: the whole unit is kept.
          if (entry.name === '.git') return 'a .git is inside';
          if (++seen > MAX_SCANNED_ENTRIES) return 'it holds too many entries to look through';
          newest = Math.max(newest, Date.parse(entry.modified));
          if (entry.kind === 'directory') {
            const reason = await visit(path.join(folder, entry.name), depth + 1);
            if (reason !== undefined) return reason;
          }
        }
        return undefined;
      };
      try {
        const own = await root.lstat(fence(target));
        if (own?.kind !== 'directory') return { ok: false, reason: 'it is not a plain folder' };
        newest = Date.parse(own.modified);
        const reason = await visit(target, 0);
        return reason === undefined && Number.isFinite(newest)
          ? { ok: true, newestMs: newest }
          : { ok: false, reason: reason ?? 'a time could not be read' };
      } catch {
        return { ok: false, reason: 'it could not be read' };
      }
    },
    move: async (from, to, identity, veto, permit) => {
      await root.quarantineRename!(fence(from), fence(to), bigPair(identity), veto, true, permit);
    },
    put: async (from, to, identity) => {
      await root.quarantineRestore!(fence(from), fence(to), bigPair(identity));
    },
    remove: async (target, identity, hooks) => {
      const result = await root.remove(fence(target), {
        expectedIdentity: bigPair(identity),
        beforeDelete: async () => await hooks.beforeDelete(),
        afterDelete: hooks.afterDelete,
        permit: hooks.permit,
        ...(hooks.resumed ? { resumed: true as const } : {}),
      });
      if (result !== 'deleted' && result !== 'already_missing')
        throw new Error('identity-bound removal did not report its outcome');
      return result;
    },
  };
}
