import { createHash } from 'node:crypto';
import type { FencedPath, RootIdentity } from '@ferretry/kernel/contract';
import type { Housekeeping } from '../../contract/index.ts';
import type { ScratchTrashRecord } from '../../contract/scratch-trash.ts';
import type { ScratchFolders } from './scratch-folders.ts';
import { inspectScratchTree } from './scratch-tree.ts';
import { removeInFolderLease } from './scratch-purge-lease.ts';

export interface ScratchTrashState {
  read(): Promise<Housekeeping>;
  update(edit: (state: Housekeeping) => Housekeeping): Promise<void>;
}
const SCRATCH_RETENTION_MS = 7 * 24 * 3_600_000;
type Identity = ScratchTrashRecord['source'];
const stored = (id: RootIdentity): Identity => ({ device: String(id.device), inode: String(id.inode) });
const native = (id: Identity): RootIdentity => ({ device: BigInt(id.device), inode: BigInt(id.inode) });
const same = (id: RootIdentity | undefined, expected: Identity): boolean =>
  id !== undefined && String(id.device) === expected.device && String(id.inode) === expected.inode;
const validRelative = (relative: string): boolean => {
  const parts = relative.split('/');
  return (
    parts.length >= 2 &&
    parts.every(
      part =>
        part !== '' &&
        part !== '.' &&
        part !== '..' &&
        !part.includes('\\') &&
        !part.includes('\0') &&
        !['.git', '.fy-trash'].includes(part.toLowerCase()),
    )
  );
};

/** One child per recorded batch. Unknown folders never become records, and a rename never counts as freed disk. */
export class ScratchTrash {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly ports: {
      readonly folders: ScratchFolders;
      readonly state: ScratchTrashState;
      readonly nowMs: () => number;
      readonly seed: () => string;
      /** Unknown occupancy is a refusal, just like a live ferret. */
      readonly inUse: (folder: string) => Promise<boolean | undefined>;
      readonly withFolderLease: (folder: string, run: () => Promise<void>) => Promise<void>;
      readonly cooperate: () => Promise<void>;
      readonly monotonicMs: () => number;
    },
  ) {}

  private async exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = this.tail.then(run, run);
    this.tail = result.catch(() => undefined);
    return await result;
  }

  private path(relative: string): FencedPath {
    const found = this.ports.folders.resolve(relative);
    if (!found.ok) throw new Error('scratch trash path cannot be resolved');
    return found.value;
  }

  async move(from: FencedPath, owner: string, bytes: number, beforeRename: () => Promise<void>): Promise<void> {
    await this.exclusive(async () => {
      const { folders, state } = this.ports;
      const root = this.path('');
      const relative = from.slice(root.length + 1);
      if (!from.startsWith(`${root}/`) || !validRelative(relative)) throw new Error('scratch path is reserved');
      const info = await folders.lstat(from);
      const identity = await folders.fileIdentity(from);
      if (info === undefined || info.kind === 'other' || identity === undefined) throw new Error('scratch changed');
      const createdAt = this.ports.nowMs();
      if (!Number.isSafeInteger(createdAt) || String(createdAt).length !== 13)
        throw new Error('scratch clock is invalid');
      const batch = `${createdAt}-${createHash('sha256').update(this.ports.seed()).digest('hex').slice(0, 32)}`;
      const container = this.path(`.fy-trash/${batch}`);
      if ((await folders.lstat(container)) !== undefined) throw new Error('scratch trash name already exists');
      // Readable state is required BEFORE creating anything. Never reset a damaged store.
      await state.read();
      const parents = `.fy-trash/${batch}/${relative.slice(0, relative.lastIndexOf('/'))}`.split('/');
      for (let count = 1; count <= parents.length; count += 1) {
        const parent = this.path(parents.slice(0, count).join('/'));
        await folders.makeDirectory(parent, { mode: 0o700 });
        await folders.syncDirectory(parent, { parent: true });
      }
      const containerIdentity = await folders.fileIdentity(container);
      if (containerIdentity === undefined) throw new Error('scratch trash identity is unreadable');
      const record: ScratchTrashRecord = {
        batch,
        createdAt,
        retainedAt: null,
        phase: 'moving',
        relative,
        owner,
        kind: info.kind,
        source: stored(identity),
        container: stored(containerIdentity),
        bytes,
      };
      await state.update(current => {
        if (current.trash.some(row => row.batch === batch)) throw new Error('scratch trash record already exists');
        return { ...current, trash: [...current.trash, record] };
      });
      await folders.trashRename(from, this.path(`.fy-trash/${batch}/${relative}`), identity, beforeRename);
      await this.replace(record, { ...record, phase: 'held', retainedAt: Math.max(createdAt, this.ports.nowMs()) });
    });
  }

  private async replace(old: ScratchTrashRecord, next: ScratchTrashRecord): Promise<void> {
    await this.ports.state.update(current => {
      if (!current.trash.some(row => JSON.stringify(row) === JSON.stringify(old)))
        throw new Error('scratch trash record changed');
      return { ...current, trash: current.trash.map(row => (row.batch === old.batch ? next : row)) };
    });
  }

  /** Durable phases allow restart after rename or a partial purge. An uncertain move is retained indefinitely. */
  async purge(): Promise<void> {
    await this.exclusive(async () => {
      const { folders, state } = this.ports;
      const now = this.ports.nowMs();
      if (!Number.isSafeInteger(now) || now < 0) return;
      const completed: ScratchTrashRecord[] = [];
      for (const original of (await state.read()).trash) {
        try {
          let record = original;
          if (
            !validRelative(record.relative) ||
            !/^\d{13}-[a-f0-9]{32}$/u.test(record.batch) ||
            Number(record.batch.slice(0, 13)) !== record.createdAt
          )
            continue;
          const container = this.path(`.fy-trash/${record.batch}`);
          const target = this.path(`.fy-trash/${record.batch}/${record.relative}`);
          const id = await folders.fileIdentity(container);
          if (record.phase === 'purging' && id === undefined && (await folders.lstat(container)) === undefined) {
            completed.push(record);
            continue;
          }
          if (!same(id, record.container) || (await folders.lstat(container))?.kind !== 'directory') continue;
          const targetId = await folders.fileIdentity(target);
          if (record.phase === 'moving') {
            if (
              !same(targetId, record.source) ||
              same(await folders.fileIdentity(this.path(record.relative)), record.source)
            )
              continue;
            // A crash did not prove WHEN the move completed. Start a full seven days when it is observed.
            await this.replace(record, {
              ...record,
              phase: 'held',
              retainedAt: Math.max(record.createdAt, this.ports.nowMs()),
            });
            continue;
          }
          if (record.retainedAt === null || now - Math.max(record.createdAt, record.retainedAt) < SCRATCH_RETENTION_MS)
            continue;
          await removeInFolderLease({
            withLease: async run => await this.ports.withFolderLease(container, run),
            prove: async () => {
              await this.provePurge(record, container, target);
              if (record.phase !== 'purging') {
                const purging = { ...record, phase: 'purging' as const };
                await this.replace(record, purging);
                record = purging;
              }
            },
            remove: async beforeDelete =>
              await folders.remove(container, {
                expectedIdentity: native(record.container),
                beforeDelete,
              }),
            cooperate: this.ports.cooperate,
            monotonicMs: this.ports.monotonicMs,
          });
          if ((await folders.lstat(container)) === undefined) completed.push(record);
        } catch {
          // Refused identity, unreadable entries, live occupants or failed persistence keep the record and remainder.
        }
      }
      if (completed.length === 0) return;
      await state.update(current => {
        const removed = current.trash.filter(
          row => row.phase === 'purging' && completed.some(done => done.batch === row.batch),
        );
        return {
          ...current,
          trash: current.trash.filter(row => !removed.includes(row)),
          reclaimedFerrets: current.reclaimedFerrets + new Set(removed.map(row => row.owner)).size,
          reclaimedBytes: current.reclaimedBytes + removed.reduce((sum, row) => sum + row.bytes, 0),
          lastSweepAt: new Date(this.ports.nowMs()).toISOString() as Housekeeping['lastSweepAt'],
        };
      });
    });
  }

  private async unused(container: FencedPath): Promise<void> {
    if ((await this.ports.inUse(container)) !== false) throw new Error('scratch trash may be in use');
  }

  /** Full proof on first acquisition and after every yield; native child/parent identities remain held throughout. */
  private async provePurge(record: ScratchTrashRecord, container: FencedPath, target: FencedPath): Promise<void> {
    const { folders, state } = this.ports;
    const now = this.ports.nowMs();
    if (
      !Number.isSafeInteger(now) ||
      record.retainedAt === null ||
      now - Math.max(record.createdAt, record.retainedAt) < SCRATCH_RETENTION_MS
    )
      throw new Error('scratch trash is still retained');
    if (!(await state.read()).trash.some(row => JSON.stringify(row) === JSON.stringify(record)))
      throw new Error('scratch trash record changed');
    if (!same(await folders.fileIdentity(container), record.container) || !(await this.layout(record, container)))
      throw new Error('scratch trash container changed');
    const id = await folders.fileIdentity(target);
    if ((id !== undefined && !same(id, record.source)) || (id === undefined && record.phase !== 'purging'))
      throw new Error('scratch trash child changed');
    if (id !== undefined) {
      const tree = await inspectScratchTree(folders, target);
      if (
        tree.kind !== record.kind ||
        tree.gitWorktree ||
        ((record.phase === 'held' ? tree.newestMtimeMs : tree.newestFileMtimeMs) ?? 0) > record.retainedAt
      )
        throw new Error('scratch trash content changed');
    }
    await this.unused(container);
  }

  /** Only the original wrapper chain and child may be deleted, never added siblings or links in that chain. */
  private async layout(record: ScratchTrashRecord, container: FencedPath): Promise<boolean> {
    const parts = record.relative.split('/');
    let parent = container;
    for (let index = 0; index < parts.length; index += 1) {
      if ((await this.ports.folders.lstat(parent))?.kind !== 'directory') return false;
      const names = await this.ports.folders.list(parent);
      if (names.length === 0 && record.phase === 'purging') return true;
      if (names.length !== 1 || names[0] !== parts[index]) return false;
      parent = this.path(`${parent}/${parts[index]}`);
    }
    return true;
  }
}
