import type { LeasedEffect } from '@ferretry/kernel/worker-db';
import {
  type AskDelivery,
  type AskReceipt,
  AskFerretGoneError,
  AskFerretStoppedError,
  AskNotTypedError,
} from '../../contract/v2/index.ts';
import { START_TRIES } from './store/outbox-tries.ts';
import { type AsksStorePort, unwrap } from './store/ports.ts';

export interface DrainerDeps {
  readonly store: AsksStorePort;
  /** The `ask.delivery:ferret` provider, read at each drain (a Conversation that starts later is used from then on); none while it is off. */
  readonly delivery: () => AskDelivery | undefined;
  readonly nowMs: () => number;
  readonly warn: (message: string) => void;
  /**
   * Told, BEFORE the row is ended, that an answer can never arrive because its ferret is gone for good: the item says so. A throw
   * leaves the row where it was, so the sentence is never lost. Absent: the row is ended with the warning only.
   */
  readonly gone?: (effect: { readonly effectId: string; readonly ferret: string }) => Promise<void>;
  /**
   * Told ONCE per effect (in memory: a restart tells again, so it must be idempotent), at the FIRST refusal that says the ferret is stopped and this try
   * may not start it ({@link AskFerretStoppedError}): the item says "<ferret> is stopped, so your answer waits". A throw is warned and the next such refusal
   * tells again. Never for a held notice (it has no item).
   */
  readonly waits?: (effect: { readonly effectId: string; readonly ferret: string }) => Promise<void>;
  /**
   * Told once an answer is proven DELIVERED, just BEFORE its row completes, for an answer that is not a held notice: the item says "<ferret> has your answer now." when it had said
   * the answer waits. The service decides from the item's own messages (an ordinary answer writes nothing). A throw is warned with the effect id and never blocks the complete.
   */
  readonly arrived?: (effect: { readonly effectId: string; readonly ferret: string }) => Promise<void>;
  /**
   * Told when an answer was TYPED and not confirmed (the row is ended, nothing is typed again): the item says it may not have arrived. A throw is warned and the row STAYS (as `gone` does): the next try tells again.
   */
  readonly lost?: (effect: { readonly effectId: string; readonly ferret: string }) => Promise<void>;
}

/** How long a claimed effect is this drainer's: past it, another claim may take the effect (a crash mid-send). */
export const LEASE_MS = 60_000;
const BATCH = 20;
/** Batches one drain takes at most, so a long outbox never holds a job tick. */
const MAX_BATCHES = 5;
const BACKOFF_FIRST_MS = 5_000;
const BACKOFF_MAX_MS = 5 * 60_000;
/** How long past its next try a refused line keeps the later ones of its ferret behind it. */
const BEHIND_MAX_MS = 60_000;
/** A ferret is called gone only after the send path said so this many times in a row (one look can be a start-up gap) AND for at least GONE_MIN_MS. */
export const GONE_LOOKS = 3;
const GONE_MIN_MS = 60_000;
/** A stopped ferret keeps its answer for as long as it takes, so the log hears of it at the first try and then once a day per effect. */
export const WARN_EVERY_MS = 24 * 60 * 60 * 1_000;

/** The retry time of try number `attempts`: 5 s, doubling, at most 5 minutes. */
export const retryAfterMs = (attempts: number): number =>
  Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** Math.max(0, Math.min(attempts, 64) - 1));

interface Delivered {
  readonly ferret: string;
  readonly text: string;
  /** A notice that waits for the ferret to run (`hold: true` in the payload): never starts it, from the first try, and says nothing on an item. */
  readonly hold: boolean;
  /**
   * The line that starts a stopped ferret before this message can reach it (an answer to the item its question stands with: `topics/standing-items.ts`). The
   * message itself is another ferret's, and only the owner's or Ferretry's own may start one, so this line goes by itself and says nothing the owner said.
   * Only with `at`, the time of the owner's act: a stop that came after it stays a stop.
   */
  readonly wake?: string;
  /** The ferret whose own message it is (a refused item handed on to its lead); absent, Ferretry's words in the owner's name. */
  readonly from?: string;
  /** When a `tell` was told (the clock of the service, written into its payload): the time a stop after it is compared with. Rows made before it have none. */
  readonly at?: string;
}

/** The payload an effect carries, or `undefined` when it is not `{ ferret, text }` (nobody can read it, now or ever). */
const readable = (payload: string): Delivered | undefined => {
  try {
    const parsed = JSON.parse(payload) as {
      ferret?: unknown;
      text?: unknown;
      hold?: unknown;
      at?: unknown;
      from?: unknown;
      wake?: unknown;
    } | null;
    if (typeof parsed?.ferret !== 'string' || typeof parsed.text !== 'string') return undefined;
    // A time that cannot be read is no time: the row is then as a row from before it was written.
    const at = typeof parsed.at === 'string' && !Number.isNaN(Date.parse(parsed.at)) ? parsed.at : undefined;
    return {
      ferret: parsed.ferret,
      text: parsed.text,
      hold: parsed.hold === true,
      ...(typeof parsed.wake === 'string' && at !== undefined ? { wake: parsed.wake } : {}),
      ...(at === undefined ? {} : { at }),
      ...(typeof parsed.from === 'string' ? { from: parsed.from } : {}),
    };
  } catch {
    return undefined;
  }
};

/**
 * Types the owner's answers (and a `tell`) into their ferrets, ONCE (PLAN §4): the outbox row is written in the same
 * transaction as the answer; here it is claimed under a lease, sent with its effect id as the send id (Mailbox dedupes
 * on it: "the same key twice is ONE message"), then completed. A crash between send and complete re-sends the SAME id.
 * With no delivery provider nothing is claimed: the effects stay held, never burned.
 *
 * AN ANSWER IS NEVER GIVEN UP. The asks database is opened with no limit of tries (`daemon/lib/store/outbox-tries.ts`), so a
 * ferret that is stopped (a money limit, a person) keeps its answers, retried at 5 s doubling to 5 minutes, until it runs
 * again. Only two things end a row without a delivery, each said out loud: a payload nobody can read (warned once, ended:
 * retrying it would spin), and a ferret that is gone for good ({@link AskFerretGoneError}, said on the item).
 */
export class OutboxDrainer {
  /** How often each effect's ferret was reported gone in a row (in memory: a restart looks again, the cautious way). */
  readonly #goneLooks = new Map<string, { readonly looks: number; readonly since: number }>();
  /** When each effect last warned (in memory): the first failure warns, then at most one a day. */
  readonly #warnedAt = new Map<string, number>();
  /** The effects whose item was told that the answer waits (in memory). */
  readonly #waitsTold = new Set<string>();

  /** The ferrets whose box could not be typed into, by what was refused and when it is tried again (in memory): what was written after it waits behind it. */
  readonly #first = new Map<string, { readonly effectId: string; readonly again: number }>();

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
    const target = readable(effect.payload);
    if (target === undefined) {
      // Never going to send, and with no limit of tries it would come back every few seconds for ever: end it, say so once.
      warn(`asks: ${effect.effectId} carries a payload nobody can read, so it was ended without a delivery`);
      await store.db.complete(effect.effectId, effect.attempts);
      return false;
    }
    // Two lines of the owner arrive in the order they were written: a later one never passes one that is tried again in a moment. A first that is not
    // tried again (its row is gone) holds nobody for longer than a minute. A first that waits because its ferret was stopped after it holds nobody at
    // all: the later line may start that ferret, and then it arrives before the first.
    const first = this.#first.get(target.ferret);
    if (first !== undefined && first.effectId !== effect.effectId && nowMs() < first.again + BEHIND_MAX_MS) {
      await this.#release(effect, first.again);
      return false;
    }
    this.#first.delete(target.ferret);
    try {
      let mayStart = !target.hold && effect.attempts <= START_TRIES;
      // The time a stop is compared with: an answer's own act, or the time a `tell` was told (a Board line told to a running, busy ferret that was
      // stopped AFTER it must not be typed again as the owner's own message, which would start it). A row with neither starts as it always did.
      const answeredAt = mayStart ? ((await this.#answeredAt(effect.effectId)) ?? target.at) : undefined;
      // An ANSWER whose time cannot be read cannot be compared with a stop that came after it: this try may not start the ferret (a running one still
      // gets it, a stopped one is a plain refusal, looked at again next time).
      if (mayStart && answeredAt === undefined && effect.effectId.startsWith('deliver:')) mayStart = false;
      await delivery.send(target.ferret, target.text, effect.effectId, {
        mayStart,
        ...(answeredAt === undefined ? {} : { answeredAt }),
        ...(target.from === undefined ? {} : { from: target.from }),
      });
    } catch (error) {
      if (error instanceof AskFerretGoneError) {
        if (await this.#gone(effect, target, error, nowMs())) return false;
      } else {
        // Any other refusal says the ferret is there: the looks that said "gone" were not in a row.
        this.#goneLooks.delete(effect.effectId);
      }
      if (error instanceof AskFerretStoppedError && !target.hold) await this.#waits(effect, target);
      if (error instanceof AskFerretStoppedError) await this.#wake(delivery, effect, target);
      if (
        !(error instanceof AskNotTypedError) &&
        !(error instanceof AskFerretGoneError) &&
        this.#due(effect.effectId, nowMs())
      )
        warn(`asks: delivering ${effect.effectId} failed: ${String(error)}`);
      const again = nowMs() + retryAfterMs(effect.attempts);
      if (error instanceof AskNotTypedError && !target.hold)
        this.#first.set(target.ferret, { effectId: effect.effectId, again });
      await this.#release(effect, again);
      return false;
    }
    // `send` resolving means ACCEPTED, not arrived. A message that waits in the harness's own queue can still fail there (a money stop, a refused start), so
    // the row ends on what the delivery can PROVE: delivered (or no receipt to ask), or typed and never confirmed. Pending is asked again, quietly.
    const receipt = await this.#receipt(delivery, effect, target);
    if (receipt.state === 'pending') {
      this.#goneLooks.delete(effect.effectId);
      await this.#release(effect, nowMs() + retryAfterMs(effect.attempts));
      return false;
    }
    // A message the owner CANCELLED (took back) was never typed: the row ends quietly, nothing is said on the item, and the warning does not say "typed".
    const cancelled = receipt.state === 'failed' && receipt.reason === 'cancelled';
    if (receipt.state === 'failed' && this.#due(effect.effectId, nowMs()))
      warn(
        cancelled
          ? `asks: ${effect.effectId} was taken back (cancelled), so it was ended; nothing was typed`
          : `asks: ${effect.effectId} was typed but never confirmed (${receipt.reason}), so it was ended; it is not typed again`,
      );
    // The item is told BEFORE the row ends. When it cannot be told the row stays (as #gone keeps it) and the next try tells it again: the sentence is never lost.
    if (receipt.state === 'failed' && !cancelled && !target.hold && !(await this.#lost(effect, target))) {
      await this.#release(effect, nowMs() + retryAfterMs(effect.attempts));
      return false;
    }
    this.#goneLooks.delete(effect.effectId);
    this.#warnedAt.delete(effect.effectId);
    this.#waitsTold.delete(effect.effectId);
    // The item is told BEFORE the row ends (the line is idempotent: its fixed part is compared and its request id is the effect's), so a crash between the
    // two leaves a retry that says nothing new, never an item that says "waits" for ever.
    if (!target.hold && receipt.state === 'delivered') await this.#arrived(effect, target);
    const completed = await store.db.complete(effect.effectId, effect.attempts);
    // `lease-lost`: another holder owns it now and its send carries the same id, so nothing more to do here.
    return completed.ok;
  }

  /** Starts the stopped ferret of a message that may not start it itself, within the same tries as an answer. Refused: looked at again with the message. */
  async #wake(delivery: AskDelivery, effect: LeasedEffect, target: Delivered): Promise<void> {
    if (target.wake === undefined || target.at === undefined || effect.attempts > START_TRIES) return;
    // `tell:` in front: Board never reads it as the owner's word. The same id at every try: it is typed once.
    await delivery
      .send(target.ferret, target.wake, `tell:asks:wake:${effect.effectId}`, { mayStart: true, answeredAt: target.at })
      .catch((): undefined => undefined);
  }

  /** The answer was typed but not confirmed: the item says so (once; the service reads its own lines). False when it could not be told. */
  async #lost(effect: LeasedEffect, target: Delivered): Promise<boolean> {
    if (this.deps.lost === undefined) return true;
    try {
      await this.deps.lost({ effectId: effect.effectId, ferret: target.ferret });
      return true;
    } catch (failure) {
      this.deps.warn(`asks: ${effect.effectId} could not be marked as not confirmed: ${String(failure)}`);
      return false;
    }
  }

  /** What the delivery proves about an accepted answer; no receipt to ask counts as delivered, a receipt that cannot be read as pending. */
  async #receipt(delivery: AskDelivery, effect: LeasedEffect, target: Delivered): Promise<AskReceipt> {
    if (delivery.receipt === undefined) return { state: 'delivered' };
    try {
      return await delivery.receipt(target.ferret, effect.effectId);
    } catch {
      return { state: 'pending' };
    }
  }

  /** The ferret was reported gone: true when this was the last look and the row is ended (the item told first). */
  async #gone(effect: LeasedEffect, target: Delivered, error: AskFerretGoneError, now: number): Promise<boolean> {
    const { store, warn } = this.deps;
    const seen = this.#goneLooks.get(effect.effectId);
    const looks = (seen?.looks ?? 0) + 1;
    const since = seen?.since ?? now;
    this.#goneLooks.set(effect.effectId, { looks, since });
    if (looks < GONE_LOOKS || now - since < GONE_MIN_MS) return false;
    try {
      // A held notice has no item to tell: its row just ends.
      if (!target.hold) await this.deps.gone?.({ effectId: effect.effectId, ferret: target.ferret });
    } catch (failure) {
      // The item could not be told: the row stays, and the next retry tells it again.
      warn(`asks: ${effect.effectId} could not be marked as not delivered: ${String(failure)}`);
      return false;
    }
    warn(`asks: ${effect.effectId} was ended: its ferret is gone (${error.message})`);
    this.#goneLooks.delete(effect.effectId);
    this.#warnedAt.delete(effect.effectId);
    this.#waitsTold.delete(effect.effectId);
    await store.db.complete(effect.effectId, effect.attempts);
    return true;
  }

  /** The answer was delivered: the item may say so (it does only when it had said the answer waits). Never blocks the row. */
  async #arrived(effect: LeasedEffect, target: Delivered): Promise<void> {
    if (this.deps.arrived === undefined) return;
    try {
      await this.deps.arrived({ effectId: effect.effectId, ferret: target.ferret });
    } catch (failure) {
      this.deps.warn(`asks: ${effect.effectId} could not be marked as arrived: ${String(failure)}`);
    }
  }

  /** The first refusal "the ferret is stopped": the item says the answer waits, once. */
  async #waits(effect: LeasedEffect, target: Delivered): Promise<void> {
    if (this.#waitsTold.has(effect.effectId) || this.deps.waits === undefined) return;
    try {
      await this.deps.waits({ effectId: effect.effectId, ferret: target.ferret });
      this.#waitsTold.add(effect.effectId);
    } catch (failure) {
      this.deps.warn(`asks: ${effect.effectId} could not be marked as waiting: ${String(failure)}`);
    }
  }

  /** When the owner gave this answer (the act's own time), or `undefined` for an effect with no act (a `tell`) or a read that failed. */
  async #answeredAt(effectId: string): Promise<string | undefined> {
    const prefix = 'deliver:';
    if (!effectId.startsWith(prefix)) return undefined;
    try {
      const act = await this.deps.store.one<{ at: string }>({
        sql: 'SELECT at FROM ask_acts WHERE answer_id = ? LIMIT 1',
        params: [effectId.slice(prefix.length)],
      });
      return act?.at;
    } catch {
      return undefined;
    }
  }

  /** True (and noted) when this effect has not warned yet, or last did a day ago. */
  #due(effectId: string, now: number): boolean {
    const last = this.#warnedAt.get(effectId);
    if (last !== undefined && now - last < WARN_EVERY_MS) return false;
    this.#warnedAt.set(effectId, now);
    return true;
  }

  async #release(effect: LeasedEffect, retryAt: number): Promise<void> {
    await this.deps.store.db.release(effect.effectId, effect.attempts, retryAt);
  }
}
