import type { LeasedEffect } from '@ferretry/kernel/worker-db';
import { type AskDelivery, AskNotTypedError } from '../../contract/v2/index.ts';
import { type AsksStorePort, unwrap } from './store/ports.ts';

export interface DrainerDeps {
  readonly store: AsksStorePort;
  /** The `ask.delivery:ferret` provider, read at each drain (a Conversation that starts later is used from then on); none while it is off. */
  readonly delivery: () => AskDelivery | undefined;
  readonly nowMs: () => number;
  readonly warn: (message: string) => void;
}

/** How long a claimed effect is this drainer's: past it, another claim may take the effect (a crash mid-send). */
export const LEASE_MS = 60_000;
const BATCH = 20;
/** Batches one drain takes at most, so a long outbox never holds a job tick. */
const MAX_BATCHES = 5;
const BACKOFF_FIRST_MS = 5_000;
const BACKOFF_MAX_MS = 5 * 60_000;

/** The retry time of try number `attempts`: 5 s, doubling, at most 5 minutes. */
export const retryAfterMs = (attempts: number): number =>
  Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** Math.max(0, attempts - 1));

interface Delivered {
  readonly ferret: string;
  readonly text: string;
  /** A notice that must not start a stopped ferret (see `AskSendOptions`). */
  readonly hold?: true;
}

/**
 * Types the owner's answers (and a `tell`) into their ferrets, ONCE (PLAN §4): the outbox row is written in the same
 * transaction as the answer; here it is claimed under a lease, sent with its effect id as the send id (Mailbox dedupes
 * on it: "the same key twice is ONE message"), then completed. A crash between send and complete re-sends the SAME id.
 * With no delivery provider nothing is claimed: the effects stay held, never burned.
 */
export class OutboxDrainer {
  constructor(private readonly deps: DrainerDeps) {}

  /** Delivers what is due; the number of effects completed. */
  async drain(signal?: AbortSignal): Promise<number> {
    const { store, nowMs } = this.deps;
    let done = 0;
    for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
      signal?.throwIfAborted();
      const delivery = this.deps.delivery();
      if (delivery === undefined) return done;
      const claimed = unwrap(await store.db.claim(BATCH, LEASE_MS));
      if (claimed.effects.length === 0) return done;
      for (const effect of claimed.effects) {
        signal?.throwIfAborted();
        if (await this.#send(delivery, effect, nowMs)) done += 1;
      }
      if (claimed.effects.length < BATCH) return done;
    }
    return done;
  }

  async #send(delivery: AskDelivery, effect: LeasedEffect, nowMs: () => number): Promise<boolean> {
    const { store, warn } = this.deps;
    let target: Delivered;
    try {
      target = JSON.parse(effect.payload) as Delivered;
    } catch {
      // A payload no one can read is never going to send: dead-letter it by running its tries out quickly.
      await this.#release(effect, nowMs());
      return false;
    }
    try {
      if (target.hold === true)
        await delivery.send(target.ferret, target.text, effect.effectId, { holdWhileStopped: true });
      else await delivery.send(target.ferret, target.text, effect.effectId);
    } catch (error) {
      if (!(error instanceof AskNotTypedError)) warn(`asks: delivering ${effect.effectId} failed: ${String(error)}`);
      await this.#release(effect, nowMs() + retryAfterMs(effect.attempts));
      return false;
    }
    const completed = await store.db.complete(effect.effectId, effect.attempts);
    // `lease-lost`: another holder owns it now and its send carries the same id, so nothing more to do here.
    return completed.ok;
  }

  async #release(effect: LeasedEffect, retryAt: number): Promise<void> {
    await this.deps.store.db.release(effect.effectId, effect.attempts, retryAt);
  }
}
