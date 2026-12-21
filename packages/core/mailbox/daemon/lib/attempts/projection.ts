import type { Clock } from '@ferretry/kernel/contract';
import { EventRetry } from './event-retry.ts';
import type { SendEntry } from './rules.ts';

interface ProjectionStore {
  pendingProjections(): Promise<readonly SendEntry[]>;
  acknowledgeProjection(expected: SendEntry): Promise<boolean>;
}

/** Committed attempt fates stay owed until the public ledger and its idempotent effects have completed. */
export class AttemptProjection {
  private readonly events: EventRetry;
  private stopped = false;
  private queued = false;
  private dirty = false;

  constructor(
    private readonly deps: {
      readonly clock: Pick<Clock, 'after'>;
      readonly store: ProjectionStore;
      /** False means an ordered ownership return must wait for an older send; never retry physical delivery here. */
      readonly apply: (entry: SendEntry) => Promise<boolean>;
      readonly warn: () => void;
      /** The retry queue, durable public effects and projection acknowledgements have drained. */
      readonly idle?: () => Promise<void>;
    },
  ) {
    this.events = new EventRetry(deps.clock, deps.warn, this.flush.bind(this), deps.idle);
  }

  /** Coalesce any number of wakeups. The durable store owns the work even when every wakeup was lost at a crash. */
  wake(): void {
    if (this.stopped) return;
    this.dirty = true;
    if (this.queued) return;
    this.queued = true;
    this.events.enqueue(async () => {
      do {
        this.dirty = false;
        await this.flush();
      } while (this.dirty && !this.stopped);
      this.queued = false;
    });
  }

  /** Late exact aliases share the fate/effect queue, so they cannot race a publication already in progress. */
  publishAlias(work: () => Promise<void>): void {
    if (this.stopped) return;
    this.events.enqueue(async () => {
      if (!this.stopped) await work();
    });
  }

  dispose(): void {
    this.stopped = true;
    this.events.dispose();
  }

  private async flush(): Promise<void> {
    for (const entry of await this.deps.store.pendingProjections()) {
      if (this.stopped) return;
      if (!(await this.deps.apply(entry)) || this.stopped) continue;
      // A proof committed while apply awaited leaves a different snapshot. Its debt must survive this old ack.
      await this.deps.store.acknowledgeProjection(entry);
    }
  }
}
