import type { Clock } from '@ferretry/kernel/contract';
import { RELOCATE_OFFER_TTL_MS } from '../../contract/index.ts';
import type { Holder } from './offer.ts';

/** More than a person can have open at once; the oldest is dropped past it. */
const MAX_OPEN = 64;

/**
 * THE SOURCE PASSKEY, CARRIED FROM PREFLIGHT TO EXPORT. A governed device proves a `relocate-ferret` passkey when it
 * previews a move; the export that stops the ferret and seals its data is a later request, so the proof is not left to
 * the caller's good manners: the preview mints one short-lived authorization, bound to the device that proved it, the
 * ferret and the machine it is to move to, and the export spends it atomically (one preview, one export attempt). An
 * export with none must prove a fresh passkey of its own. The grants live in memory and die with the daemon.
 */
export class ExportAuthorizations {
  readonly #open = new Map<string, number>();

  constructor(private readonly clock: Pick<Clock, 'nowMs'>) {}

  /** The preview proved a passkey: the same device may export this ferret to this machine, once, soon. */
  grant(holder: Holder, ferretId: string, to: string): void {
    const nowMs = this.clock.nowMs();
    for (const [key, endsMs] of this.#open) if (endsMs <= nowMs) this.#open.delete(key);
    while (this.#open.size >= MAX_OPEN) {
      const oldest = this.#open.keys().next();
      if (oldest.done === true) break;
      this.#open.delete(oldest.value);
    }
    this.#open.set(keyOf(holder, ferretId, to), nowMs + RELOCATE_OFFER_TTL_MS);
  }

  /** Spends the authorization (it is gone whether or not the export then succeeds); `true` only if one was live. */
  spend(holder: Holder, ferretId: string, to: string): boolean {
    const key = keyOf(holder, ferretId, to);
    const endsMs = this.#open.get(key);
    this.#open.delete(key);
    return endsMs !== undefined && endsMs > this.clock.nowMs();
  }
}

const keyOf = (holder: Holder, ferretId: string, to: string): string => JSON.stringify([holder, ferretId, to]);
