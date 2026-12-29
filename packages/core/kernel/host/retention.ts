import type { Archivable, Cancel, RetentionPort } from '../contract/index.ts';

/** One recorded offer: who made it, and what they offered. */
export interface RetentionOffer {
  readonly plugin: string;
  readonly archivable: Archivable;
}

/**
 * The host's record of which plugin offers which retention kind (CORE-20a). It only records: it runs nothing, owns no
 * schedule and reads no setting. CORE-20's runner reads {@link offers} and acts on them.
 */
export class RetentionRegistry {
  private readonly byKind = new Map<string, RetentionOffer>();

  /** `kernel.retention` for one plugin; `onStop` drops everything it offered when that plugin stops. */
  portFor(
    plugin: string,
    onStop: (fn: () => void) => void,
    unsettled: (caller: string) => Promise<string | undefined> = async () => undefined,
    switchOff: (kind: string) => Promise<void> = async () => undefined,
  ): RetentionPort {
    const mine: Cancel[] = [];
    onStop(() => {
      for (const withdraw of mine.splice(0)) withdraw();
    });
    return {
      offer: archivable => {
        const withdraw = this.offer(plugin, archivable);
        mine.push(withdraw);
        return withdraw;
      },
      kinds: () => this.kinds(),
      unsettled,
      neverDelete: async kind => {
        if (this.byKind.get(kind)?.plugin !== plugin)
          throw new Error(
            `plugin ${plugin} does not offer retention kind ${kind}, so it cannot change when it is deleted`,
          );
        await switchOff(kind);
      },
    };
  }

  /** Every offer standing now, in the order made. */
  offers(): readonly RetentionOffer[] {
    return [...this.byKind.values()];
  }

  kinds(): readonly string[] {
    return [...this.byKind.keys()];
  }

  /** The offer for one kind, if any. */
  offerFor(kind: string): RetentionOffer | undefined {
    return this.byKind.get(kind);
  }

  private offer(plugin: string, archivable: Archivable): Cancel {
    const held = this.byKind.get(archivable.kind);
    if (held !== undefined)
      throw new Error(
        `plugin ${plugin} cannot offer retention kind ${archivable.kind}: plugin ${held.plugin} already offers it, and a kind has one owner`,
      );
    const offer: RetentionOffer = { plugin, archivable };
    this.byKind.set(archivable.kind, offer);
    // A stale handle must not withdraw a later owner's offer of the same kind.
    return () => {
      if (this.byKind.get(archivable.kind) === offer) this.byKind.delete(archivable.kind);
    };
  }
}
