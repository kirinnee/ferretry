import path from 'node:path';
import type { FerretsApi, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { TidyApi } from '@ferretry/plugin-tidy/contract';

const STOPPED_KEEP_MS = 7 * 24 * 60 * 60_000;
interface DiskGuardNeeds {
  readonly enabled: () => Promise<boolean>;
  readonly ferrets: Pick<FerretsApi, 'list' | 'rosterComplete' | 'purgeTrashed'>;
  readonly tidy: () => Pick<TidyApi, 'trashMergedWorktree'> | undefined;
  readonly kept: () => Promise<ReadonlySet<string>>;
  readonly held: (id: string) => Promise<boolean>;
  readonly nowMs: () => number;
  readonly record: (folder: string, result: { readonly trashed: boolean; readonly reason: string }) => void;
}

/** Only eligibility to ask Tidy. Merged, clean and pushed have exactly one owner: Tidy's existing verdict. */
export function endedWorkFolders(
  fleet: readonly FerretSummary[],
  kept: ReadonlySet<string>,
  now: number,
): readonly FerretSummary[] {
  return fleet.filter(ferret => {
    if (
      ferret.state !== 'stopped' ||
      ferret.mode !== 'auto' ||
      ferret.birth === 'person' ||
      ferret.birth === undefined ||
      ferret.machine !== undefined ||
      kept.has(ferret.id)
    )
      return false;
    const ended = Date.parse(ferret.stateAt);
    if (
      !Number.isFinite(now) ||
      !Number.isFinite(ended) ||
      now - ended <= STOPPED_KEEP_MS ||
      !path.isAbsolute(ferret.folder) ||
      path.resolve(ferret.folder) !== ferret.folder ||
      ferret.folder === '/'
    )
      return false;
    return !fleet.some(
      other =>
        other.id !== ferret.id && (other.folder === ferret.folder || other.folder.startsWith(`${ferret.folder}/`)),
    );
  });
}

/** Hourly, one look at a time. No screen writes, notifications, Git logic or second deletion owner. */
export class WardenDiskGuard {
  private looking = false;
  constructor(private readonly needs: DiskGuardNeeds) {}

  async look(stopped: () => boolean = () => false): Promise<void> {
    if (this.looking || stopped()) return;
    this.looking = true;
    try {
      const tidy = this.needs.tidy();
      if (
        !(await this.needs.enabled()) ||
        tidy?.trashMergedWorktree === undefined ||
        (await this.needs.ferrets.rosterComplete?.()) !== true ||
        stopped()
      )
        return;
      const [fleet, kept] = await Promise.all([this.needs.ferrets.list(), this.needs.kept()]);
      if (stopped()) return;
      await this.needs.ferrets.purgeTrashed?.();
      for (const candidate of endedWorkFolders(fleet, kept, this.needs.nowMs()).slice(0, 25)) {
        if (stopped()) return;
        if (await this.needs.held(candidate.id)) continue;
        if (stopped() || (await this.needs.ferrets.rosterComplete?.()) !== true) return;
        const again = await this.needs.ferrets.list();
        const safe = endedWorkFolders(again, await this.needs.kept(), this.needs.nowMs()).some(
          row => row.id === candidate.id && row.folder === candidate.folder && row.stateAt === candidate.stateAt,
        );
        if (!safe || stopped()) continue;
        if ((await this.needs.held(candidate.id)) || stopped()) continue;
        const result = await tidy.trashMergedWorktree(candidate.folder);
        this.needs.record(candidate.folder, result);
      }
    } finally {
      this.looking = false;
    }
  }
}
