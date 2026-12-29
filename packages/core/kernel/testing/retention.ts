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
    return this.registry.portFor(
      plugin,
      onStop,
      async caller => this.unsettledCallers.get(caller),
      async kind => void this.switchedOff.push(kind),
    );
  }

  /** Every kind whose deleting a plugin switched off, in order. */
  readonly switchedOff: string[] = [];

  /** Callers a test says hold a begun-and-unsettled request (caller → the sentence `unsettled` answers). */
  readonly unsettledCallers = new Map<string, string>();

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

  /**
   * Conformance of one kind's `remove` (CORE-20): it takes the owner's own per-id serial, re-checks, and refuses.
   * `notArchived` is an id of something NOT archived (must be refused `not_archived`, and `stillThere` must still say it
   * exists); `inUse` (optional) is an archived id with a non-final send, receipt or outbox row (must be refused `in_use`);
   * `archived` is an archived, idle id: it must be removed, `gone` afterwards, and a second remove must not throw. Throws a
   * sentence on the first break.
   */
  async removeHolds(
    kind: string,
    probes: {
      readonly notArchived: string;
      readonly archived: string;
      readonly inUse?: string;
      readonly stillThere: (id: string) => Promise<boolean>;
    },
  ): Promise<void> {
    const refused = await this.remove(kind, probes.notArchived);
    if (refused.done || refused.why !== 'not_archived')
      throw new Error(`${kind}: remove of a thing that is not archived must be refused not_archived`);
    if (!(await probes.stillThere(probes.notArchived)))
      throw new Error(`${kind}: a refused remove deleted ${probes.notArchived} anyway`);
    if (probes.inUse !== undefined) {
      const held = await this.remove(kind, probes.inUse);
      if (held.done || held.why !== 'in_use')
        throw new Error(
          `${kind}: remove of an item with a non-final send, receipt or outbox row must be refused in_use`,
        );
      if (!(await probes.stillThere(probes.inUse)))
        throw new Error(`${kind}: a refused remove deleted ${probes.inUse} anyway`);
    }
    const removed = await this.remove(kind, probes.archived);
    if (!removed.done) throw new Error(`${kind}: remove of an archived, idle item was refused: ${removed.sentence}`);
    if (await probes.stillThere(probes.archived))
      throw new Error(`${kind}: remove answered done but ${probes.archived} is still there`);
    await this.remove(kind, probes.archived);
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
