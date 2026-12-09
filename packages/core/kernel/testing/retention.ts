import type { Instant } from '@ferretry/std';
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
    now: Instant,
    limit: number,
  ): Promise<readonly RetentionCandidate[]> {
    return await this.offered(kind).due(action, now, limit);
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
