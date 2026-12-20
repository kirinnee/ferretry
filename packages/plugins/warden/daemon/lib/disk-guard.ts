import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { TidyApi } from '@ferretry/plugin-tidy/contract';

interface DiskGuardNeeds {
  readonly enabled: () => Promise<boolean>;
  readonly ferrets: Pick<FerretsApi, 'worktreeTrashCandidates' | 'purgeTrashed'>;
  readonly tidy: () => Pick<TidyApi, 'trashMergedWorktree'> | undefined;
  readonly kept: () => Promise<ReadonlySet<string>>;
  readonly held: (id: string) => Promise<boolean>;
  readonly record: (folder: string, result: { readonly trashed: boolean; readonly reason: string }) => void;
}

/** Core owns managed/live/archive eligibility; Tidy owns merged and clean. This only schedules their work. */
export class WardenDiskGuard {
  private looking = false;
  private after: string | undefined;
  constructor(private readonly needs: DiskGuardNeeds) {}

  async look(stopped: () => boolean = () => false): Promise<void> {
    if (this.looking || stopped()) return;
    this.looking = true;
    try {
      const tidy = this.needs.tidy();
      const read = this.needs.ferrets.worktreeTrashCandidates;
      if (!(await this.needs.enabled()) || !tidy?.trashMergedWorktree || !read || stopped()) return;
      await this.needs.ferrets
        .purgeTrashed?.()
        .catch(() => this.needs.record('', { trashed: false, reason: 'Trash could not be read this time; kept' }));
      const [all, kept] = await Promise.all([read(), this.needs.kept()]);
      const candidates = all
        .filter(row => !kept.has(row.owner))
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      const next = this.after === undefined ? 0 : candidates.findIndex(row => row.path > this.after!);
      const at = next < 0 ? 0 : next;
      const round = [...candidates.slice(at), ...candidates.slice(0, at)].slice(0, 25);
      for (const candidate of round) {
        if (stopped()) return;
        this.after = candidate.path;
        try {
          if (await this.needs.held(candidate.owner)) continue;
          if (stopped()) return;
          const safe = (await read()).some(
            row => row.path === candidate.path && row.owner === candidate.owner && row.endedAt === candidate.endedAt,
          );
          if (!safe || (await this.needs.kept()).has(candidate.owner) || stopped()) continue;
          if ((await this.needs.held(candidate.owner)) || stopped()) continue;
          this.needs.record(candidate.path, await tidy.trashMergedWorktree(candidate.path));
        } catch {
          this.needs.record(candidate.path, {
            trashed: false,
            reason: 'This folder could not be checked or moved; kept',
          });
        }
      }
    } finally {
      this.looking = false;
    }
  }
}
