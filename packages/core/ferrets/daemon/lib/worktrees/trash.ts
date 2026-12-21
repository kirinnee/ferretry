import type { TrashWorktreeRequest, TrashedWorktree } from '../../../contract/worktree-trash.ts';
import type { ManagedWorktreeRegistry } from './registry.ts';
import type { WorktreeClock } from './ports.ts';
import type { ManagedWorktree, WorktreeRemovalIdentity } from './types.ts';
import type { ManagedWorktreeOperations, WorktreeTerminalEvidence } from './service.ts';
import { managedWorktreeRemovalContext } from './service.ts';
import { isWithinDirectory } from './policy.ts';
import { trashOwner } from './trash-owners.ts';
import type { WorktreeSessionFact } from './service.ts';
import { WorktreeError } from './errors.ts';
import { WORKTREE_TRASH_KEEP_MS } from './trash-policy.ts';

interface TrashDisk {
  /** Refuses when the held checkout is not exactly what was recorded when the move began (head, branch, files). */
  unchanged(entry: ManagedWorktree): Promise<void>;
  location(entry: ManagedWorktree, check: () => Promise<void>): Promise<'held' | 'original'>;
  restore(entry: ManagedWorktree, check: () => Promise<void>): Promise<void>;
  purge(
    entry: ManagedWorktree,
    check: () => Promise<void>,
    record: (identity: WorktreeRemovalIdentity) => Promise<void>,
    cooperate?: () => Promise<void>,
  ): Promise<void>;
}
interface TrashNeeds {
  readonly registry: ManagedWorktreeRegistry;
  readonly operations: ManagedWorktreeOperations;
  readonly sessions: { sessions(owners?: readonly string[]): Promise<readonly WorktreeSessionFact[] | undefined> };
  readonly kept?: (path: string, reason: string) => void;
  readonly withFerretMove?: <T>(path: string, move: () => Promise<T>) => Promise<T>;
  readonly terminals: WorktreeTerminalEvidence;
  readonly clock: WorktreeClock;
  readonly disk: TrashDisk;
  readonly managedRoot: string;
  readonly processInUse: (folder: string) => Promise<boolean | undefined>;
  readonly exclusive: <T>(act: (cooperate?: () => Promise<void>) => Promise<T>) => Promise<T>;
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
  private purging: Promise<void> | undefined;
  constructor(private readonly needs: TrashNeeds) {}

  candidates(): Promise<readonly import('../../../contract/worktree-trash.ts').WorktreeTrashCandidate[]> {
    return this.needs.exclusive(async () => {
      const state = await this.needs.registry.read();
      const sessions = await this.needs.sessions.sessions(state.worktrees.flatMap(row => row.ownerSessionId ?? []));
      return state.worktrees.flatMap(entry => {
        if (
          entry.removedAt ||
          entry.trash ||
          entry.removalStartedAt ||
          entry.pendingMove ||
          !isWithinDirectory(this.needs.managedRoot, entry.path) ||
          entry.path === this.needs.managedRoot ||
          state.intents.some(row => row.path === entry.path)
        )
          return [];
        const owner = trashOwner(entry, sessions, Date.parse(this.needs.clock.nowIso()));
        return owner ? [{ path: entry.path, owner: owner.id, endedAt: owner.finishedAt! }] : [];
      });
    });
  }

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
            this.needs.sessions.sessions(entry.ownerSessionId === undefined ? [] : [entry.ownerSessionId]),
            this.needs.terminals.roots(),
            this.needs.processInUse(entry.path),
          ]);
          if (inUse !== false || !trashOwner(entry, sessions, Date.parse(this.needs.clock.nowIso())))
            return refuse(
              'kept: process use, a managed owner ended over seven days ago, and no live or younger occupant could be proved',
            );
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
        const current = await this.row(entry.path);
        return current.trash ? view(current) : refuse('the checkout changed during the move; it was put back and kept');
      };
      const guarded = async () =>
        this.needs.terminals.withRemoval === undefined
          ? await held()
          : await this.needs.terminals.withRemoval(entry.path, held);
      return this.needs.withFerretMove === undefined
        ? await guarded()
        : await this.needs.withFerretMove(entry.path, guarded);
    });
  }

  list(): Promise<readonly TrashedWorktree[]> {
    return this.needs.exclusive(async () => {
      return (await this.needs.registry.read()).worktrees.filter(row => row.trash).map(view);
    });
  }

  restore(path: string): Promise<void> {
    return this.needs.exclusive(async () => {
      let entry = await this.row(path);
      if (!entry.trash || entry.trash.phase === 'purging') return refuse('this checkout is not restorable');
      const at = await this.needs.disk.location(entry, async () => await this.check(entry));
      if (entry.trash.phase !== 'restoring' && at !== 'held')
        return refuse('the original name is not free; trash kept');
      await this.save(entry, { ...entry.trash, phase: 'restoring' });
      entry = await this.row(path);
      try {
        await this.needs.disk.restore(entry, async () => await this.check(entry));
        await this.save(entry, undefined);
      } catch (error) {
        const at = await this.needs.disk
          .location(entry, async () => await this.check(entry))
          .catch(refusal => {
            if (refusal instanceof WorktreeError && refusal.code === 'destination_exists') return 'held';
            return undefined;
          });
        if (at === 'held') await this.save(entry, { ...entry.trash!, phase: 'held' });
        throw error;
      }
    });
  }

  purge(): Promise<void> {
    this.purging ??= this.purgeOnce().finally(() => {
      this.purging = undefined;
    });
    return this.purging;
  }

  private purgeOnce(): Promise<void> {
    return this.needs.exclusive(async cooperate => {
      const now = Date.parse(this.needs.clock.nowIso());
      for (let entry of (await this.needs.registry.read()).worktrees.filter(row => row.trash)) {
        await (async () => {
          await this.settle(entry);
          entry = await this.row(entry.path);
          if (!entry.trash) return;
          const elapsed = now - Date.parse(entry.trash.trashedAt);
          if (!Number.isFinite(elapsed) || elapsed < WORKTREE_TRASH_KEEP_MS) return;
          if (entry.trash.phase !== 'held' && entry.trash.phase !== 'purging') return;
          await this.needs.disk.purge(
            entry,
            async () => await this.check(entry),
            async identity => {
              await this.save(entry, { ...entry.trash!, phase: 'purging', identity });
              entry = await this.row(entry.path);
            },
            cooperate,
          );
          await this.needs.registry.write(state => ({
            ...state,
            worktrees: state.worktrees.map(row => {
              if (row.path !== entry.path) return row;
              const { trash: _, ...kept } = row;
              return { ...kept, removedAt: this.needs.clock.nowIso() };
            }),
          }));
        })().catch(error =>
          this.needs.kept?.(
            entry.path,
            error instanceof WorktreeError ? error.message : 'the trash could not be verified',
          ),
        );
      }
    });
  }

  private async settle(entry: ManagedWorktree): Promise<void> {
    if (entry.trash?.phase === 'moving') {
      // After the rename, look again at what the rename moved: a commit or file that landed after the last look before it
      // sends the checkout back to its own name (a crash between the two is settled the same way by the next look).
      if (
        (await this.needs.disk.location(entry, async () => await this.check(entry))) === 'held' &&
        (await this.needs.disk.unchanged(entry).then(
          () => true,
          () => false,
        ))
      )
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
