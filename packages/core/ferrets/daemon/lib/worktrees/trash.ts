import type { TrashWorktreeRequest, TrashedWorktree } from '../../../contract/worktree-trash.ts';
import type { ManagedWorktreeRegistry } from './registry.ts';
import type { WorktreeClock } from './ports.ts';
import type { ManagedWorktree, WorktreeRemovalIdentity } from './types.ts';
import type { ManagedWorktreeOperations, WorktreeSessionEvidence, WorktreeTerminalEvidence } from './service.ts';
import { managedWorktreeRemovalContext } from './service.ts';
import { isWithinDirectory } from './policy.ts';
import { WorktreeError } from './errors.ts';
import { WORKTREE_TRASH_KEEP_MS } from './trash-policy.ts';

interface TrashDisk {
  location(entry: ManagedWorktree, check: () => Promise<void>): Promise<'held' | 'original'>;
  restore(entry: ManagedWorktree, check: () => Promise<void>): Promise<void>;
  purge(
    entry: ManagedWorktree,
    check: () => Promise<void>,
    record: (identity: WorktreeRemovalIdentity) => Promise<void>,
  ): Promise<void>;
}
interface TrashNeeds {
  readonly registry: ManagedWorktreeRegistry;
  readonly operations: ManagedWorktreeOperations;
  readonly sessions: WorktreeSessionEvidence;
  readonly terminals: WorktreeTerminalEvidence;
  readonly clock: WorktreeClock;
  readonly disk: TrashDisk;
  readonly managedRoot: string;
  readonly processInUse: (folder: string) => Promise<boolean | undefined>;
  readonly exclusive: <T>(act: () => Promise<T>) => Promise<T>;
}
const refuse = (message: string): never => {
  throw new WorktreeError('unsafe_remove', message);
};
const view = (entry: ManagedWorktree): TrashedWorktree => ({
  path: entry.path,
  branch: entry.branch,
  trashedAt: entry.trash!.trashedAt,
  phase: entry.trash!.phase,
  expiresAt: new Date(Date.parse(entry.trash!.trashedAt) + WORKTREE_TRASH_KEEP_MS).toISOString(),
});

/** One queue and registry with ordinary removal. Trash never enters removal recovery, and never deletes a branch. */
export class WorktreeTrash {
  constructor(private readonly needs: TrashNeeds) {}

  trash(request: TrashWorktreeRequest): Promise<TrashedWorktree> {
    return this.needs.exclusive(async () => {
      const state = await this.needs.registry.read();
      const matches = state.worktrees.filter(row => row.path === request.path);
      const entry = matches.length === 1 ? matches[0] : undefined;
      if (
        entry === undefined ||
        entry.removedAt ||
        entry.removalStartedAt ||
        entry.pendingMove ||
        state.intents.some(row => row.path === request.path)
      )
        return refuse('the checkout has an unsettled lifecycle');
      if (entry.trash) {
        await this.settle(entry);
        const current = await this.row(entry.path);
        return current.trash ? view(current) : refuse('interrupted move abandoned; checkout kept');
      }
      if (
        request.expectedIdentity.recordId !== entry.ownershipToken ||
        request.expectedIdentity.branchRef !== `refs/heads/${entry.branch}` ||
        request.expectedIdentity.head !== request.expectedHead
      )
        return refuse('the reviewed worktree changed');
      const held = async () => {
        const refreshEvidence = async () => {
          const [sessions, terminalRoots, inUse] = await Promise.all([
            this.needs.sessions.sessions(),
            this.needs.terminals.roots(),
            this.needs.processInUse(entry.path),
          ]);
          const owners = sessions?.filter(session => isWithinDirectory(entry.path, session.cwd));
          const now = Date.parse(this.needs.clock.nowIso());
          if (
            inUse !== false ||
            owners?.length !== 1 ||
            owners[0]!.status !== 'stopped' ||
            !Number.isFinite(now) ||
            !Number.isFinite(Date.parse(owners[0]!.finishedAt ?? '')) ||
            now - Date.parse(owners[0]!.finishedAt!) < 24 * 60 * 60_000
          )
            return refuse('kept: process use or a single ferret ended for 24 hours could not be proved');
          return {
            ...managedWorktreeRemovalContext({
              managed: entry,
              managedRoot: this.needs.managedRoot,
              sessions,
              terminalRoots,
            }),
            automaticTrash: true,
          };
        };
        const context = await refreshEvidence();
        const trashedAt = this.needs.clock.nowIso();
        await this.needs.operations.remove({
          ...context,
          ...request,
          overrides: [],
          deleteBranch: false,
          automaticTrash: true,
          retainQuarantine: true,
          refreshEvidence,
          recordRemovalIdentity: async identity =>
            await this.save(entry, { phase: 'moving', trashedAt, head: request.expectedHead, identity }),
        });
        const moving = await this.row(entry.path);
        await this.settle(moving);
        return view(await this.row(entry.path));
      };
      return this.needs.terminals.withRemoval === undefined
        ? await held()
        : await this.needs.terminals.withRemoval(entry.path, held);
    });
  }

  list(): Promise<readonly TrashedWorktree[]> {
    return this.needs.exclusive(async () => {
      for (const entry of (await this.needs.registry.read()).worktrees.filter(row => row.trash)) {
        // Failed settlement preserves the row and its files, with its phase visible to the person.
        await this.settle(entry).catch(() => undefined);
      }
      return (await this.needs.registry.read()).worktrees.filter(row => row.trash).map(view);
    });
  }

  restore(path: string): Promise<void> {
    return this.needs.exclusive(async () => {
      let entry = await this.row(path);
      if (!entry.trash || entry.trash.phase === 'purging') return refuse('this checkout is not restorable');
      await this.save(entry, { ...entry.trash, phase: 'restoring' });
      entry = await this.row(path);
      await this.needs.disk.restore(entry, async () => await this.check(entry));
      await this.save(entry, undefined);
    });
  }

  purge(): Promise<void> {
    return this.needs.exclusive(async () => {
      const now = Date.parse(this.needs.clock.nowIso());
      for (let entry of (await this.needs.registry.read()).worktrees.filter(row => row.trash)) {
        const elapsed = now - Date.parse(entry.trash!.trashedAt);
        if (!Number.isFinite(elapsed) || elapsed < WORKTREE_TRASH_KEEP_MS) continue;
        if (entry.trash!.phase !== 'held' && entry.trash!.phase !== 'purging') continue;
        await this.save(entry, { ...entry.trash!, phase: 'purging' });
        entry = await this.row(entry.path);
        await this.needs.disk.purge(
          entry,
          async () => await this.check(entry),
          async identity => {
            await this.save(entry, { ...entry.trash!, identity });
            entry = await this.row(entry.path);
          },
        );
        await this.needs.registry.write(state => ({
          ...state,
          worktrees: state.worktrees.map(row => {
            if (row.path !== entry.path) return row;
            const { trash: _, ...kept } = row;
            return { ...kept, removedAt: this.needs.clock.nowIso() };
          }),
        }));
      }
    });
  }

  private async settle(entry: ManagedWorktree): Promise<void> {
    if (entry.trash?.phase === 'moving') {
      if ((await this.needs.disk.location(entry, async () => await this.check(entry))) === 'held')
        await this.save(entry, { ...entry.trash, phase: 'held' });
      else {
        await this.needs.disk.restore(entry, async () => await this.check(entry));
        await this.save(entry, undefined);
      }
    } else if (entry.trash?.phase === 'restoring') {
      await this.needs.disk.restore(entry, async () => await this.check(entry));
      await this.save(entry, undefined);
    }
  }

  private async row(path: string): Promise<ManagedWorktree> {
    const rows = (await this.needs.registry.read()).worktrees.filter(row => row.path === path && !row.removedAt);
    return rows.length === 1 ? rows[0]! : refuse('the trash registry row is missing or ambiguous');
  }
  private async check(expected: ManagedWorktree): Promise<void> {
    const current = await this.row(expected.path);
    if (JSON.stringify(current) !== JSON.stringify(expected) || !current.trash)
      refuse('the trash registry row changed');
  }
  private async save(entry: ManagedWorktree, trash: ManagedWorktree['trash']): Promise<void> {
    await this.needs.registry.write(state => {
      const current = state.worktrees.filter(row => row.path === entry.path);
      if (current.length !== 1 || JSON.stringify(current[0]) !== JSON.stringify(entry) || current[0]!.removedAt)
        return refuse('the checkout record changed');
      return {
        ...state,
        worktrees: state.worktrees.map(row => {
          if (row.path !== entry.path) return row;
          const { trash: _, ...rest } = row;
          return trash === undefined ? rest : { ...rest, trash };
        }),
      };
    });
  }
}
