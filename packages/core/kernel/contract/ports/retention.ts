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
}
