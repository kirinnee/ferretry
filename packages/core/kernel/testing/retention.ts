import { epochMs, instantFromEpochMs, type Instant } from '@ferretry/std';
import type {
  Archivable,
  RetentionAction,
  RetentionCandidate,
  RetentionOutcome,
  RetentionPort,
} from '../contract/index.ts';
import { RetentionRegistry } from '../host/retention.ts';

/** One `archive` / `remove` a test drove through {@link FakeRetention}, and what the plugin answered. */
export interface RetentionRecord {
  readonly kind: string;
  /** `archive` for an `archive(id)` call, `delete` for a `remove(id)` call. */
  readonly action: RetentionAction;
  readonly id: string;
  readonly outcome: RetentionOutcome;
}

/**
 * A stand-in for retention's side of `kernel.retention` (CORE-20a): it records what plugins offer (same rule as the
 * host, one offer per kind) and lets a test drive `due` / `archive` / `remove` on an offered {@link Archivable} by kind.
 * Plugins import it from `@ferretry/kernel/testing`, never from the host.
 */
export class FakeRetention {
  private readonly registry = new RetentionRegistry();
  /** Every `archive` / `remove` driven here, in order. */
  readonly outcomes: RetentionRecord[] = [];

  /** `kernel.retention` for the plugin named `plugin` (offers withdraw on `stop`, as the host does on plugin stop). */
  portFor(plugin: string, onStop: (fn: () => void) => void = () => {}): RetentionPort {
    return this.registry.portFor(plugin, onStop);
  }

  kinds(): readonly string[] {
    return this.registry.kinds();
  }

  /** Who offered each kind. */
  owners(): Readonly<Record<string, string>> {
    return Object.fromEntries(this.registry.offers().map(offer => [offer.archivable.kind, offer.plugin]));
  }

  async due(
    kind: string,
    action: RetentionAction,
    cutoff: Instant,
    limit: number,
  ): Promise<readonly RetentionCandidate[]> {
    return await this.offered(kind).due(action, cutoff, limit);
  }

  /**
   * Conformance of one kind's `due`: the time is a CUTOFF, not now. `itemTime` is the own time (closed, ended, last-seen)
   * of an item the plugin holds. Asks with a cutoff just BEFORE it and requires that item NOT to come back (a plugin
   * that treated the cutoff as now would hand over everything at once); asks at it and requires every candidate to be
   * <= the cutoff, ordered by time, within `limit`, and that item to be there. Throws a sentence on the first break.
   */
  async dueHolds(kind: string, action: RetentionAction, itemTime: Instant, limit = 100): Promise<void> {
    const before = instantFromEpochMs(epochMs(itemTime) - 1);
    const early = await this.due(kind, action, before, limit);
    if (early.some(item => epochMs(item.due) > epochMs(before)))
      throw new Error(` returned an item whose own time is after the cutoff : due takes a cutoff, not now`);
    const at = await this.due(kind, action, itemTime, limit);
    if (at.length > limit) throw new Error(` returned  items for a limit of `);
    for (const [index, item] of at.entries()) {
      if (epochMs(item.due) > epochMs(itemTime)) throw new Error(` returned , whose own time  is after the cutoff `);
      const previous = at[index - 1];
      if (previous !== undefined && epochMs(previous.due) > epochMs(item.due))
        throw new Error(` returned its items out of time order at `);
    }
    if (!at.some(item => epochMs(item.due) === epochMs(itemTime)))
      throw new Error(` did not return the item at its own time  for a cutoff equal to it`);
  }

  async archive(kind: string, id: string): Promise<RetentionOutcome> {
    const outcome = await this.offered(kind).archive(id);
    this.outcomes.push({ kind, action: 'archive', id, outcome });
    return outcome;
  }

  async remove(kind: string, id: string): Promise<RetentionOutcome> {
    const outcome = await this.offered(kind).remove(id);
    this.outcomes.push({ kind, action: 'delete', id, outcome });
    return outcome;
  }

  private offered(kind: string): Archivable {
    const offer = this.registry.offerFor(kind);
    if (offer === undefined) throw new Error(`no plugin offers retention kind ${kind}`);
    return offer.archivable;
  }
}
