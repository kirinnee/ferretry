import type { Duration, Instant } from '@ferretry/std';

/**
 * Retention (CORE-20): what leaves memory and what leaves disk, in one file (`retention.yaml`, which replaces
 * `archive.yaml`: one setting per fact). TYPES ONLY here.
 */

/** What retention does with a thing whose time has come: archive moves it out of memory, delete removes it from disk. */
export type RetentionAction = 'archive' | 'delete';

/**
 * One kind's rule in `retention.yaml`. `archiveAfter` and `deleteAfter` are set by the owner; `deleteAfter` defaults
 * to off, and a delete runs only by that setting or by `fy purge --yes`.
 */
export interface RetentionRule {
  readonly archiveAfter?: Duration;
  readonly deleteAfter?: Duration;
}

/** One candidate a plugin's `Archivable` offers: due items come from its index ordered by due time, never from a walk. */
export interface RetentionCandidate {
  readonly id: string;
  readonly due: Instant;
}

/**
 * What a plugin offers so retention can reach its kind: `due` reads its own index (see the cutoff rule below), `archive` and `remove` act on one id. THE OWNER'S PER-ID SERIAL IS THE OWNER'S: the kernel cannot take another plugin's
 * lane, so `archive` and `remove` take it themselves, re-check under it, and only then act (`remove` re-checks that
 * the thing is archived and has no non-final send, receipt or outbox row, tombstones it so a late write fails loudly, and
 * a refusal says why). `FakeRetention.removeHolds` is the conformance check for it.
 *
 * `due('delete', cutoff, limit)` lists ARCHIVED items only, plus any removal that was begun and not finished (a crash
 * part way), which is due whatever the cutoff. `fy purge` asks it with cutoff = now.
 *
 * `due(action, cutoff, limit)`: the time is a CUTOFF, not now. The runner passes cutoff = now - the kind's `archiveAfter`
 * (or `deleteAfter` for `delete`); the plugin returns items whose OWN time (closed, ended, last-seen) is <= cutoff,
 * ordered by that time, at most `limit`. A plugin never reads `retention.yaml` or adds its own age. A rule that is off
 * is never asked. A plugin that treated the cutoff as now would archive everything at once; `FakeRetention.dueHolds`
 * is the conformance check that catches that shape.
 *
 * HOW A PLUGIN OFFERS ONE: in `build`, call `kernel.retention.offer(archivable)` once per kind (a second offer of the
 * same kind throws, naming both plugins). The returned function withdraws the offer, and the host withdraws it when the
 * plugin stops. Offering records the offer and runs nothing; the runner (CORE-20) calls `due`, then `archive` or `remove`.
 *
 * `remove` MUST refuse (`not_archived`, `in_use`) when the thing is
 * not archived or something still uses it, and must never delete a transcript, config or secret.
 * Tests: `FakeRetention` from `@ferretry/kernel/testing` (also `host.retention` on a test host).
 */
export interface Archivable {
  readonly kind: string;
  /**
   * A BRAKE on deleting by the SETTING, for a kind that has one: asked on every pass with the kind's `deleteAfter` (`undefined` when it is
   * off), and the pass deletes only on `true`, and only while the setting stays as it was asked for. A throw deletes nothing. `fy purge` never asks: there a person has just said it.
   */
  mayDeleteBySetting?(deleteAfter: Duration | undefined): Promise<boolean>;
  due(action: RetentionAction, cutoff: Instant, limit: number): Promise<readonly RetentionCandidate[]>;
  archive(id: string): Promise<RetentionOutcome>;
  /** `bySetting`: the age rule asks, and no person has just said it, so the plugin may hold back more. */
  remove(id: string, bySetting?: true): Promise<RetentionOutcome>;
}

export type RetentionOutcome =
  | { readonly done: true }
  | { readonly done: false; readonly why: 'not_archived' | 'in_use' | 'gone' | 'refused'; readonly sentence: string };
