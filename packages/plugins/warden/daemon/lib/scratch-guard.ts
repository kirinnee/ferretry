import type { FerretsApi, TrashAuthorization } from '@ferretry/core-ferrets/contract';

interface ScratchGuardNeeds {
  readonly enabled: () => Promise<boolean>;
  /** `enabled` from the settings held in memory, for the last look before a mutation. */
  readonly enabledNow: () => boolean;
  /** Changes whenever Warden writes a different set of blessings, before and after the write. */
  readonly blessingRevision: () => number;
  readonly ferrets: Pick<
    FerretsApi,
    | 'recordScratch'
    | 'scratchTrashCandidates'
    | 'trashScratch'
    | 'purgeScratch'
    | 'listTrashedScratch'
    | 'restoreScratch'
  >;
  /** The owners with a blessing in force, read strictly: a list that cannot be read throws, it is never "none". */
  readonly kept: () => Promise<ReadonlySet<string>>;
  readonly record: (folder: string, result: { readonly trashed: boolean; readonly reason: string }) => void;
}

/** One pass moves at most this many folders; the rest wait for the next hour. */
const PER_LOOK = 25;

/**
 * Hourly scratch cleanup for finished ferrets (docs/scratch-cleanup.md), behind the same switch as the worktree cleanup
 * (`mayActAlone.cleanUpWorktrees`, default off). Core proves and acts; this only schedules, and answers Core's "may this still
 * happen?" at the point of action. It never names a path Core did not just list.
 */
export class WardenScratchGuard {
  private running: Promise<void> | undefined;
  private after: string | undefined;
  constructor(private readonly needs: ScratchGuardNeeds) {}

  /** One look at a time; a look asked for while another runs is dropped. */
  async look(stopped: () => boolean = () => false): Promise<void> {
    if (this.running !== undefined || stopped()) return;
    const run = this.pass(stopped).finally(() => {
      this.running = undefined;
    });
    this.running = run;
    await run;
  }

  /** Settles when the look in progress (if any) has ended: teardown waits for an act Core already admitted. */
  async drain(): Promise<void> {
    await this.running?.catch(() => undefined);
  }

  /**
   * Armed, cleanup on, and (for a move) the owner not blessed since the last strict read. `confirm` reads afresh;
   * `authorized` is the same from memory with no await, for the instant before each rename and delete. A thrown read is a no.
   */
  private authorization(stopped: () => boolean, owner?: string): TrashAuthorization {
    let read: number | undefined;
    const authorized = (): boolean => {
      try {
        if (read === undefined || stopped() || !this.needs.enabledNow()) return false;
        return owner === undefined || read === this.needs.blessingRevision();
      } catch {
        return false;
      }
    };
    return {
      authorized,
      confirm: async () => {
        read = undefined;
        try {
          const revision = this.needs.blessingRevision();
          if (stopped() || !(await this.needs.enabled()) || stopped()) return false;
          const kept = await this.needs.kept();
          if (owner !== undefined && kept.has(owner)) return false;
          read = revision;
          return authorized();
        } catch {
          return false;
        }
      },
    };
  }

  private async giveBack(stopped: () => boolean): Promise<void> {
    const { ferrets } = this.needs;
    if (ferrets.listTrashedScratch === undefined || ferrets.restoreScratch === undefined) return;
    try {
      const kept = await this.needs.kept();
      if (kept.size === 0) return;
      for (const held of await ferrets.listTrashedScratch()) {
        if (stopped()) return;
        if (kept.has(held.owner)) await ferrets.restoreScratch(held.path).catch(() => undefined);
      }
    } catch {
      // A list that cannot be read is no news: the purge below still re-proves everything, and a blessing it cannot see keeps nothing here.
    }
  }

  private async pass(stopped: () => boolean): Promise<void> {
    const { ferrets } = this.needs;
    if (stopped() || !(await this.needs.enabled()) || ferrets.scratchTrashCandidates === undefined) return;
    await ferrets.recordScratch?.(this.authorization(stopped)).catch(() => undefined);
    // A blessing given while a folder is held ends its removal: the folder goes back (when its name is free) before any purge.
    await this.giveBack(stopped);
    await ferrets
      .purgeScratch?.(this.authorization(stopped))
      .catch(() =>
        this.needs.record('', { trashed: false, reason: 'Scratch trash could not be read this time; kept' }),
      );
    const [all, kept] = await Promise.all([ferrets.scratchTrashCandidates(), this.needs.kept()]);
    if (stopped()) return;
    const candidates = all
      .filter(row => !kept.has(row.owner))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const next = this.after === undefined ? 0 : candidates.findIndex(row => row.path > this.after!);
    const at = next < 0 ? 0 : next;
    for (const candidate of [...candidates.slice(at), ...candidates.slice(0, at)].slice(0, PER_LOOK)) {
      // The last look before the path leaves Warden's hands: still armed, still switched on.
      if (stopped() || !(await this.needs.enabled())) return;
      this.after = candidate.path;
      try {
        if ((await this.needs.kept()).has(candidate.owner)) continue;
        const moved = await ferrets.trashScratch!(candidate, this.authorization(stopped, candidate.owner));
        this.needs.record(candidate.path, { trashed: true, reason: `held until ${moved.expiresAt}` });
      } catch {
        this.needs.record(candidate.path, {
          trashed: false,
          reason: 'This folder could not be checked or moved; kept',
        });
      }
    }
  }
}
