/**
 * THE LAST ANSWERS A SCREEN SHOWS AT THE PRESS, one store per paired machine. A screen that was open before draws what it last read at once
 * and asks again behind it; the answer replaces what is drawn only where it differs (`use-kept-read.ts`).
 *
 * Two layers. This page's memory answers in the same turn, so nothing blinks; under it the machine's sealed held store
 * (`storage/held-store.ts`: the same key, the same generation, the same wipe), so the app opened again still has them. What may rest where is
 * `kept-rule.ts`. A wipe of the held store (an unpair, a refused device, a standing that moved) empties the memory in the same step.
 *
 * WHAT IS KEPT IS THE TEXT of an answer, never the object a screen holds: nobody can change it under the next reader, its size is known, and
 * "the same as before" is one comparison.
 */
import type { DeviceHeldStore } from '../storage/held-store.ts';
import type { KeptPlace } from './kept-rule.ts';

/** What one read asks, as far as it names the answer. */
export interface KeptAsk {
  readonly params?: Readonly<Record<string, string>> | undefined;
  readonly query?: Readonly<Record<string, string>> | undefined;
}

/** The most answers and characters one machine keeps in this page; the longest unread go first. */
export const MAX_KEPT_ANSWERS = 256;
export const MAX_KEPT_CHARS = 8 * 1024 * 1024;
/** A longer answer is not kept at all, and an older copy of it goes. */
export const MAX_KEPT_ANSWER_CHARS = 512 * 1024;

/** The held store's body wants a tag; a kept answer is never asked for by one. */
const TAG = 'kept';

const sorted = (record: Readonly<Record<string, string>> | undefined): readonly (readonly [string, string])[] =>
  Object.entries(record ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));

/** A name no held read has: those begin with their route. */
const keyOf = (route: string, ask: KeptAsk): string =>
  JSON.stringify(['kept', route, sorted(ask.params), sorted(ask.query)]);

export class KeptAnswers {
  readonly #place: (route: string) => KeptPlace;
  readonly #held: DeviceHeldStore | undefined;
  readonly #texts = new Map<string, string>();
  #chars = 0;
  /** Moves at every wipe: what was asked for before it is not kept after it. */
  #generation = 0;
  /** How often something at an address was changed from here, by the address: what was asked for before that is not kept either. */
  readonly #changes = new Map<string, number>();

  constructor(place: (route: string) => KeptPlace, held: DeviceHeldStore | undefined) {
    this.#place = place;
    this.#held = held;
    held?.onWipe(() => this.forget());
  }

  forget(): void {
    this.#generation += 1;
    this.#changes.clear();
    this.#texts.clear();
    this.#chars = 0;
  }

  /** What a request notes when it is sent, and hands to {@link keep} with its answer. Another address that was changed meanwhile says nothing of this one. */
  stamp(route: string, ask: KeptAsk): string {
    return `${this.#generation}.${this.#changes.get(keyOf(route, { params: ask.params })) ?? 0}`;
  }

  #remember(key: string, text: string): void {
    this.#release(key);
    this.#texts.set(key, text);
    this.#chars += text.length;
    for (const oldest of this.#texts.keys()) {
      if (this.#texts.size <= MAX_KEPT_ANSWERS && this.#chars <= MAX_KEPT_CHARS) break;
      this.#release(oldest);
    }
  }

  #release(key: string): void {
    const text = this.#texts.get(key);
    if (text === undefined) return;
    this.#texts.delete(key);
    this.#chars -= text.length;
  }

  /** The last answer, from memory or from the device; `undefined` when there is none. Never throws. */
  async read(route: string, ask: KeptAsk): Promise<{ readonly body: unknown } | undefined> {
    const place = this.#place(route);
    if (place === 'never') return undefined;
    const key = keyOf(route, ask);
    const text = this.#texts.get(key);
    if (text !== undefined) {
      this.#remember(key, text);
      return { body: JSON.parse(text) };
    }
    if (place !== 'device' || this.#held === undefined) return undefined;
    const generation = this.#generation;
    const held = await this.#held.get(key).catch(() => undefined);
    // An answer that came meanwhile is newer than what rested here.
    if (held === undefined || generation !== this.#generation || this.#texts.has(key)) return undefined;
    this.#remember(key, JSON.stringify(held.body));
    return { body: held.body };
  }

  /** Whether an answer stands in this page's memory: a read ahead asks nothing then. */
  has(route: string, ask: KeptAsk): boolean {
    return this.#texts.has(keyOf(route, ask));
  }

  /** Keeps what the machine just answered. `stamp` is the one the request was sent under. */
  async keep(route: string, ask: KeptAsk, body: unknown, stamp: string): Promise<void> {
    const place = this.#place(route);
    if (place === 'never' || stamp !== this.stamp(route, ask)) return;
    const key = keyOf(route, ask);
    const text = JSON.stringify(body) as string | undefined;
    if (text === undefined || text.length > MAX_KEPT_ANSWER_CHARS) return await this.drop(route, ask);
    const same = this.#texts.get(key) === text;
    this.#remember(key, text);
    if (same || place !== 'device' || this.#held === undefined) return;
    try {
      // The held store takes a write only after a read of the same name: that is how it knows the write began after the last wipe.
      await this.#held.get(key);
      if (stamp === this.stamp(route, ask)) await this.#held.put(key, { etag: TAG, body });
    } catch {
      // It costs only that the app opened again asks first.
    }
  }

  /** Something at this address was changed from here: what was read before is not drawn again, nor kept when it arrives late. */
  async wrote(route: string, ask: KeptAsk): Promise<void> {
    const address = keyOf(route, { params: ask.params });
    this.#changes.set(address, (this.#changes.get(address) ?? 0) + 1);
    await this.drop(route, ask);
  }

  /** The machine no longer gives this answer to this device: it is not drawn again. */
  async drop(route: string, ask: KeptAsk): Promise<void> {
    const key = keyOf(route, ask);
    this.#release(key);
    if (this.#place(route) === 'device') await this.#held?.drop(key).catch(() => undefined);
  }
}

const stores = new WeakMap<object, KeptAnswers>();

/** The shell records the store of each package client it makes (as it records its daemon: `connect/daemon-of.ts`). */
export function noteClientKept(client: object, kept: KeptAnswers): void {
  stores.set(client, kept);
}

export function keptOfClient(client: object): KeptAnswers | undefined {
  return stores.get(client);
}
