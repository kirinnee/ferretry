import type { FerretsApi, TrashAuthorization } from '@ferretry/core-ferrets/contract';
import type { TidyApi } from '@ferretry/plugin-tidy/contract';

interface DiskGuardNeeds {
  readonly enabled: () => Promise<boolean>;
  /** `enabled` from the settings held in memory, for the last look before a mutation. */
  readonly enabledNow: () => boolean;
  /** Changes whenever Warden writes a different set of blessings, before and after the write. */
  readonly blessingRevision: () => number;
  readonly ferrets: Pick<FerretsApi, 'worktreeTrashCandidates' | 'purgeTrashed'>;
  readonly tidy: () => Pick<TidyApi, 'trashMergedWorktree' | 'trashReady'> | undefined;
  /** The owners with a blessing in force, read strictly: a blessing list that cannot be read throws, it is never "none". */
  readonly kept: () => Promise<ReadonlySet<string>>;
  readonly record: (folder: string, result: { readonly trashed: boolean; readonly reason: string }) => void;
}

/** A readiness that cannot be read is not ready. */
const ready = (tidy: Pick<TidyApi, 'trashReady'>): boolean => {
  try {
    return tidy.trashReady() === true;
  } catch {
    return false;
  }
};

/** Core owns managed/live/archive eligibility; Tidy owns merged and clean. This only schedules their work. */
export class WardenDiskGuard {
  private running: Promise<void> | undefined;
  private after: string | undefined;
  constructor(private readonly needs: DiskGuardNeeds) {}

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

  /** Authorized right now: Warden armed, cleanup on and Tidy present. Asked again before every handoff to Core. */
  private async allowed(stopped: () => boolean) {
    const tidy = this.needs.tidy();
    if (tidy === undefined || stopped() || !(await this.needs.enabled()) || stopped()) return undefined;
    return tidy;
  }

  /**
   * The "may this still happen?" Core asks at the point of action: armed, cleanup on, Tidy there with what its verdict
   * reads live, and the blessings readable and not stopping this owner. `confirm` reads afresh; `authorized` is the
   * same from memory, with no await, for the instant before each rename and delete. A thrown read is a no.
   */
  private authorization(stopped: () => boolean, owner?: string): TrashAuthorization {
    // The blessings revision the last good strict read saw; none yet (or a failed read) is a no.
    let read: number | undefined;
    const authorized = (): boolean => {
      try {
        if (read === undefined || stopped() || !this.needs.enabledNow()) return false;
        if (this.needs.tidy()?.trashReady() !== true) return false;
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
          if ((await this.allowed(stopped)) === undefined) return false;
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

  private async pass(stopped: () => boolean): Promise<void> {
    const tidy = await this.allowed(stopped);
    if (tidy === undefined) return;
    const read = this.needs.ferrets.worktreeTrashCandidates!;
    // Existing trash is purged, and new work retained, only while everything the verdict reads is live. Off or missing: kept.
    if (!ready(tidy)) return;
    const [all, kept] = await Promise.all([read(), this.needs.kept()]);
    if (stopped()) return;
    await this.needs.ferrets.purgeTrashed!(this.authorization(stopped)).catch(() =>
      this.needs.record('', { trashed: false, reason: 'Trash could not be read this time; kept' }),
    );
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
        const safe = (await read()).some(
          row => row.path === candidate.path && row.owner === candidate.owner && row.endedAt === candidate.endedAt,
        );
        if (!safe || (await this.needs.kept()).has(candidate.owner)) continue;
        // The last look before the path leaves Warden's hands: still armed, still switched on, Tidy still there.
        const live = await this.allowed(stopped);
        if (live === undefined) return;
        this.needs.record(
          candidate.path,
          await live.trashMergedWorktree(candidate.path, this.authorization(stopped, candidate.owner)),
        );
      } catch {
        this.needs.record(candidate.path, {
          trashed: false,
          reason: 'This folder could not be checked or moved; kept',
        });
      }
    }
  }
}
