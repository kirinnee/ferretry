import type { AsksApiV2 } from './api.ts';
import type { AskKind, CloseInput } from './input.ts';
import type { AskId } from './ids.ts';
import { oneOffKey, oneOffProducerKey } from './topics.ts';

/** What a producer of one-off requests holds of Asks to find its own requests again and end them. */
export type OneOffAsks = Pick<AsksApiV2, 'find' | 'show' | 'close'>;

/** One request still open: the ask that carries it, and the producer's own key it was made for. */
export interface OpenRequest {
  readonly id: AskId;
  readonly key: string;
  /** The ferret the ask names, or `''`. */
  readonly ferret: string;
}

interface KeyState {
  /** The last step queued for this key: the next one waits for it. */
  tail: Promise<void>;
  /** Steps queued or running. */
  steps: number;
  /** Counts the raises of this key: a sweep queued before a raise sees the number moved and does nothing. */
  raises: number;
  /** This process raised the request and nothing has ended it yet (only kept by a line that holds raises). */
  held: boolean;
}

/**
 * ONE QUEUE PER REQUEST KEY, the rule every producer of a one-off request follows so a restart sweep never closes a live request.
 *
 * A raise of a key, every close of it and the restart sweep's close of it run in the SAME queue, one at a time and in the order they were
 * asked. A sweep asks the producer whether the key is LIVE when its turn comes (the producer's own authoritative set: the request held in
 * memory, or its durable pending row) and closes it only when it is not; a raise of the key while a sweep is queued for it CANCELS that
 * sweep. There is no number to compare and no listing to order against a raise: whatever the sweep listed, it decides at close time, on the
 * producer's word. A line that `holdsRaises` also keeps a request this process raised live until this process ends it, which covers the
 * span between its card being raised and the producer holding it.
 */
export class RequestLine {
  readonly #keys = new Map<string, KeyState>();

  constructor(private readonly options: { readonly holdsRaises?: boolean } = {}) {}

  #state(key: string): KeyState {
    const found = this.#keys.get(key);
    if (found !== undefined) return found;
    const made: KeyState = { tail: Promise.resolve(), steps: 0, raises: 0, held: false };
    this.#keys.set(key, made);
    return made;
  }

  /** Forgets a key nothing queued and nothing holds. */
  #tidy(key: string, state: KeyState): void {
    if (state.steps === 0 && !state.held && this.#keys.get(key) === state) this.#keys.delete(key);
  }

  /** Runs `step` after every earlier step of `key`. A failing step fails its own caller only, never the queue. */
  #enqueue<T>(key: string, state: KeyState, step: () => Promise<T>): Promise<T> {
    state.steps += 1;
    const run = state.tail.then(step);
    state.tail = run.then(
      () => undefined,
      () => undefined,
    );
    void state.tail.then(() => {
      state.steps -= 1;
      this.#tidy(key, state);
    });
    return run;
  }

  /** Lets go of a request this process held, unless it was raised again since `mark`. */
  #release(key: string, state: KeyState, mark: number): void {
    if (state.raises === mark) state.held = false;
    this.#tidy(key, state);
  }

  /**
   * Runs the raise of `key` in its queue and cancels a sweep queued for the key. `kept` says whether the raise left a request: one that
   * did not is not held.
   */
  async raise<T>(key: string, step: () => Promise<T>, kept: (result: T) => boolean = () => true): Promise<T> {
    const state = this.#state(key);
    state.raises += 1;
    if (this.options.holdsRaises === true) state.held = true;
    const mark = state.raises;
    try {
      const result = await this.#enqueue(key, state, step);
      if (!kept(result)) this.#release(key, state, mark);
      return result;
    } catch (error) {
      this.#release(key, state, mark);
      throw error;
    }
  }

  /** Ends `key`'s request in its queue, unconditionally: its producer's own end of it (answered, expired, withdrawn). */
  async end<T>(key: string, step: () => Promise<T>): Promise<T> {
    const state = this.#state(key);
    const mark = state.raises;
    try {
      return await this.#enqueue(key, state, step);
    } finally {
      this.#release(key, state, mark);
    }
  }

  /**
   * A restart sweep's close of `key`, in its queue. It does nothing when a raise of the key came after it was asked, when this line holds
   * the key's request, or when the producer says the key is live (`live`, asked when its turn comes). `live` runs INSIDE the key's queue, so
   * it must only READ: a read that closes, expires or raises anything of this key queues behind the step that awaits it and never returns.
   * The raise counter and the held flag are read AGAIN once `live` has answered, because a raise that came while it was awaited cancels the
   * close like one that came before it. Resolves whether `step` ran.
   */
  async sweep(key: string, live: () => Promise<boolean> | boolean, step: () => Promise<void>): Promise<boolean> {
    const state = this.#state(key);
    const asked = state.raises;
    return await this.#enqueue(key, state, async () => {
      const cancelled = (): boolean => state.raises !== asked || state.held;
      if (cancelled() || (await live())) return false;
      // A raise that arrived while `live` was awaited cancels the close: its card is the live one now.
      if (cancelled()) return false;
      await step();
      return true;
    });
  }

  /** A level-triggered pass. The producer read only reads; a raise during it cancels this stale pass. */
  async reconcile<T>(
    key: string,
    desired: () => Promise<T>,
    apply: (state: T, cancelled: () => boolean) => Promise<void>,
  ): Promise<void> {
    const state = this.#state(key);
    const asked = state.raises;
    await this.#enqueue(key, state, async () => {
      if (state.raises !== asked) return;
      const current = await desired();
      if (state.raises !== asked) return;
      await apply(current, () => state.raises !== asked);
    });
  }
}

/** A restart sweep reads at most this many pages of one request kind (each at most 200): a producer holds far fewer. */
const MAX_PAGES = 25;

/**
 * Every request a producer still has open under its keys that start with `prefix`: the asks themselves (of `kinds`) AND the one-off
 * agendas made for them, found by key and never through each other, so a request whose notice was dismissed, or whose agenda was
 * closed, is still found by the half that is left. One entry per producer key (the ask wins over its agenda). A list says what was open
 * when it was read, nothing more: the producer decides each key at close time (see {@link RequestLine.sweep}).
 */
export async function openRequests(
  asks: Pick<AsksApiV2, 'find' | 'show'>,
  prefix: string,
  kinds: readonly AskKind[],
): Promise<readonly OpenRequest[]> {
  const found = new Map<string, OpenRequest>();
  const walk = async (keyPrefix: string, type?: readonly AskKind[]): Promise<void> => {
    let cursor: string | undefined;
    for (let pages = 0; pages < MAX_PAGES; pages += 1) {
      const page = await asks.find({
        keyPrefix,
        ...(type === undefined ? {} : { type: [...type] }),
        state: ['open'],
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const row of page.rows) {
        const full = await asks.show(row.id);
        const key = oneOffProducerKey(full?.raiseKey) ?? full?.raiseKey;
        if (full !== undefined && key !== undefined && !found.has(key))
          found.set(key, { id: full.id, key, ferret: full.from ?? '' });
      }
      if (page.next === null) return;
      cursor = page.next;
    }
  };
  await walk(prefix, kinds);
  await walk(oneOffKey(prefix));
  return [...found.values()];
}

/**
 * Ends one request wherever it is still open: its ask (by the producer's key) and its one-off agenda (by `oneOffKey`). Idempotent and
 * total: a half already closed, or never made, is left alone, so either interrupted order of a close finishes on the next call.
 */
export async function closeRequest(asks: OneOffAsks, key: string, close: CloseInput, requestId: string): Promise<void> {
  for (const [name, raiseKey] of [
    ['ask', key],
    ['agenda', oneOffKey(key)],
  ] as const) {
    const page = await asks.find({ key: raiseKey, state: ['open'], limit: 1 }).catch(() => undefined);
    const [row] = page?.rows ?? [];
    if (row !== undefined)
      await asks.close(row.id, close, { requestId: `${requestId}:${name}` }).catch(() => undefined);
  }
}

/** What the Log says of a twin: the question itself did not end. */
const TWIN_NOTE = 'This only said again what the request says. The request is still open.';

/**
 * A request is said ONCE. An older build made a small agenda beside each one (its twin); this closes the twin and never touches the
 * request. Only while the request itself is open and can be read: a twin that is the only one left to say it stays. Run it in the key's own
 * queue. Resolves whether it closed one; a second run finds none and writes nothing. Total: a read or a close that fails leaves the twin.
 */
export async function closeTwin(asks: OneOffAsks, key: string): Promise<boolean> {
  try {
    const [twin] = (await asks.find({ key: oneOffKey(key), state: ['open'], limit: 1 })).rows;
    if (twin === undefined) return false;
    const [own] = (await asks.find({ key, state: ['open'], limit: 1 })).rows;
    if (own === undefined || (await asks.show(own.id))?.state !== 'open') return false;
    const version = (await asks.show(twin.id))?.version;
    if (version === undefined) return false;
    // The version is in the id: a twin that was opened again is closed again, never answered from the first close.
    const requestId = `oneoff-twin:${twin.id}:v${version}`;
    await asks.close(twin.id, { reason: 'withdrawn', note: TWIN_NOTE }, { requestId });
    return true;
  } catch {
    return false;
  }
}

/**
 * A restart sweep for one producer: every request open under `prefix` whose key is not live when its turn comes is closed, each in its
 * key's own queue (see {@link RequestLine}). `live` is the producer's own word on a key, asked at close time and not before.
 */
export async function sweepRequests(
  asks: Pick<AsksApiV2, 'find' | 'show' | 'close'>,
  line: RequestLine,
  prefix: string,
  kinds: readonly AskKind[],
  live: (request: OpenRequest) => Promise<boolean> | boolean,
  close: CloseInput,
  requestId: (request: OpenRequest) => string,
): Promise<void> {
  for (const request of await openRequests(asks, prefix, kinds))
    await line.sweep(
      request.key,
      async () => await live(request),
      async () => await closeRequest(asks, request.key, close, requestId(request)),
    );
}
