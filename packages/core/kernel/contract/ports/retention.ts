import type { Archivable } from '../retention.ts';
import type { Cancel } from './clock.ts';

/**
 * How a plugin OFFERS an {@link Archivable} to retention (CORE-20a). Offering is all this port does: it records the
 * offer and runs nothing. The runner, its schedule and `retention.yaml` (CORE-20) read the offers behind this same port.
 */
export interface RetentionPort {
  /**
   * Offers one kind. One offer per `kind`: a second offer of the same kind throws a sentence naming both plugins.
   * The returned function withdraws the offer (idempotent); a stopping plugin's offers are withdrawn by the host.
   */
  offer(archivable: Archivable): Cancel;
  /** The kinds offered right now, by any plugin, in the order offered (diagnostics). */
  kinds(): readonly string[];
  /**
   * A sentence when the kernel's exactly-once store (CORE-6d) holds a request `caller` began and has not settled (a pending or
   * unknown receipt, still inside its window), else `undefined`. `caller` is the receipt's name for it (a ferret is
   * `ferret:<id>`). One indexed read; a store that cannot be read answers with a sentence: an `in_use` check never guesses.
   */
  unsettled(caller: string): Promise<string | undefined>;
  /**
   * Sets `deleteAfter` of `kind` to `off` in `config/retention.yaml`, for the owner who said so on the plugin's own page. Only this way round,
   * and only for a kind this plugin offers: turning it on, or any other key, stays the owner's own edit. Throws a sentence when it is not written.
   */
  neverDelete(kind: string): Promise<void>;
}
