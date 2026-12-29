import type { FerretId } from '../../../contract/ids.ts';
import type {
  DeliveryOutcome,
  Runner,
  RunnerDelivery,
  RunnerDeliveryFailure,
  RunnerHandle,
} from '../../../contract/kinds/runner.ts';

/** A typing that ended because its ferret is being stopped: NOTHING was typed, and nothing of it is typed later. */
export class CalledOffByStop extends Error {
  readonly deliveryFailure: RunnerDeliveryFailure = { kind: 'not_ready', why: 'exited' };
  constructor() {
    super('the ferret is being stopped, so nothing was typed');
    this.name = 'CalledOffByStop';
  }
}

/**
 * A STOP NEVER WAITS BEHIND A TYPING THAT HAS NOT BEGUN.
 *
 * A stop and a typing share the ferret's one queue, and a typing first waits, up to half a minute, for a screen that is
 * ready to take words. So a stop pressed meanwhile stood behind it for as long. It is announced here BEFORE it queues:
 *
 *  - a typing whose first key has not gone ends at once as {@link CalledOffByStop}. Its runner may still be looking at the
 *    pane; the step before the first key then refuses, so nothing is typed after the answer said that nothing was;
 *  - a typing that has begun is let finish: never half a message;
 *  - a typing that asks while a stop is waiting or running does not start. That holds for a message meant for the harness's
 *    own queue too; one already on its way there (some seconds at most) is let finish.
 */
export class StopFirst {
  /** Stops asked for and not over yet, per ferret. */
  readonly #stops = new Map<FerretId, number>();
  /** The typings that have not begun, per ferret. */
  readonly #waiting = new Map<FerretId, Set<() => void>>();

  stopping(ferret: FerretId): boolean {
    return this.#stops.has(ferret);
  }

  /** Whether a typing of this ferret has not begun yet. */
  waits(ferret: FerretId): boolean {
    return this.#waiting.has(ferret);
  }

  /** Runs `stop` (which queues by itself) with the ferret marked as being stopped, from this very call on. */
  async stop<T>(ferret: FerretId, stop: () => Promise<T>): Promise<T> {
    this.#stops.set(ferret, (this.#stops.get(ferret) ?? 0) + 1);
    for (const callOff of [...(this.#waiting.get(ferret) ?? [])]) callOff();
    try {
      return await stop();
    } finally {
      const left = (this.#stops.get(ferret) ?? 1) - 1;
      if (left === 0) this.#stops.delete(ferret);
      else this.#stops.set(ferret, left);
    }
  }

  /**
   * As a stop is announced, for an act that ends the pane and then types by itself (a restart): what waits is called off and nothing
   * new begins until the act has the ferret's queue. It calls the answer then, once.
   */
  ahead(ferret: FerretId): () => void {
    const begun = Promise.withResolvers<void>();
    void this.stop(ferret, () => begun.promise);
    return begun.resolve;
  }

  /** `runner` for one ferret's pointer, typed through {@link deliver}. */
  over(runner: Runner, ferret: FerretId): Pick<Runner, 'deliver' | 'alive'> {
    return {
      deliver: async (handle, delivery) => await this.deliver(runner, handle, delivery, ferret),
      alive: async (handle, of) => await runner.alive(handle, of),
    };
  }

  /** `runner.deliver`, which a stop calls off for as long as no key of it went. */
  async deliver(
    runner: Pick<Runner, 'deliver'>,
    handle: RunnerHandle,
    delivery: RunnerDelivery,
    ferret: FerretId,
  ): Promise<DeliveryOutcome> {
    if (this.stopping(ferret)) throw new CalledOffByStop();
    const off = Promise.withResolvers<never>();
    let calledOff = false;
    const callOff = (): void => {
      calledOff = true;
      off.reject(new CalledOffByStop());
    };
    const waiting = this.#waiting.get(ferret) ?? new Set();
    this.#waiting.set(ferret, waiting.add(callOff));
    const over = (): void => {
      waiting.delete(callOff);
      if (waiting.size === 0 && this.#waiting.get(ferret) === waiting) this.#waiting.delete(ferret);
    };
    const typing = runner.deliver(
      handle,
      {
        ...delivery,
        beforeWrite: async () => {
          if (calledOff) throw new CalledOffByStop();
          // Begun: the caller's own step may already write down that the message goes, so from here a stop waits for the end.
          over();
          await delivery.beforeWrite?.();
        },
      },
      ferret,
    );
    try {
      return await Promise.race([typing, off.promise]);
    } finally {
      over();
    }
  }
}
