/**
 * THE PLACES' ONE SEARCH BOX: `GET /v1/search` (Conversation's route over the Asks and Board indexes, Work wiring E22), filtered
 * by kind, topic and open/closed, and never a scan on the device. It keeps three rules:
 *
 *  - one request per pause in typing ({@link PLACES_SEARCH_DEBOUNCE_MS}), and a new keystroke ABANDONS the request in flight
 *    (its answer is never shown);
 *  - the daemon's `more` is a "Show more" the owner presses; no page is fetched by itself;
 *  - the answer is parsed at the boundary, and a machine that cannot search (an older daemon) says so instead of failing.
 */

import { z } from 'zod';
import { type AgendaCall, agendaCall } from './agenda-call.ts';
import { WORK_SEARCH } from './agenda-wire.ts';

const PLACES_SEARCH_DEBOUNCE_MS = 200;
/** The fewest characters worth asking the daemon about. */
const PLACES_SEARCH_MIN_LENGTH = 2;
const PLACES_SEARCH_PAGE = 20;
/** The longest words the daemon's search takes (E22 bounds `q` at 200): the box holds no more, so a long paste is never a refusal. */
export const PLACES_SEARCH_MAX_LENGTH = 200;

/** `ask` is an agenda or a topic (both are asks), `card` a task. */
export type SearchKind = 'any' | 'ask' | 'card';
export type SearchState = 'all' | 'open' | 'closed';

export interface SearchFilters {
  readonly kind: SearchKind;
  readonly state: SearchState;
  /** A topic id (`A12`) to search inside, or `undefined` for every topic. */
  readonly topic?: string;
}

const NO_FILTERS: SearchFilters = { kind: 'any', state: 'all' };

const HitSchema = z.object({
  kind: z.enum(['card', 'ask']),
  id: z.string(),
  ferret: z.string().nullable().optional(),
  title: z.string(),
  state: z.string(),
  standing: z.string(),
  match: z.object({ line: z.string() }),
});
export type SearchHit = z.infer<typeof HitSchema>;

const AnswerSchema = z.object({
  hits: z.array(HitSchema),
  more: z.boolean().optional(),
  next: z.string().optional(),
  partial: z.boolean().optional(),
  building: z.boolean().optional(),
});

/** What the box shows under the typed words. */
export type SearchView =
  | { readonly phase: 'idle' }
  | { readonly phase: 'searching'; readonly hits: readonly SearchHit[] }
  | {
      readonly phase: 'done';
      readonly hits: readonly SearchHit[];
      readonly more: boolean;
      readonly loadingMore: boolean;
      /** The index is still being built, or a store ran out of time: what is shown may be incomplete. */
      readonly incomplete: boolean;
    }
  | { readonly phase: 'unavailable' }
  | {
      readonly phase: 'failed';
      readonly hits: readonly SearchHit[];
      /** The daemon's own sentence, when it refused the search itself (a 400): shown as it was said. */
      readonly says?: string;
    };

const queryOf = (text: string, filters: SearchFilters, cursor: string | undefined): Record<string, string> => ({
  q: text.trim().slice(0, PLACES_SEARCH_MAX_LENGTH),
  v: '2',
  limit: String(PLACES_SEARCH_PAGE),
  ...(filters.kind === 'any' ? {} : { kind: filters.kind }),
  ...(filters.state === 'all' ? {} : { state: filters.state }),
  ...(filters.topic === undefined ? {} : { topic: filters.topic }),
  ...(cursor === undefined ? {} : { cursor }),
});

/**
 * A refusal that means "this machine has no such search" rather than "it broke": the route is unknown (404), or an older search
 * refused the newer query by naming its `v` (400). Any other 400 is the daemon refusing THESE words, and says so itself.
 */
const unsupported = (failure: unknown): boolean => {
  const { status, message } = (failure ?? {}) as { readonly status?: unknown; readonly message?: unknown };
  return status === 404 || (status === 400 && typeof message === 'string' && /(^|\W)v(\W|$)/u.test(message));
};

/** The daemon's own sentence for a 400 that is about the search itself; `undefined` for any other failure. */
const saidBy = (failure: unknown): string | undefined => {
  const { status, message } = (failure ?? {}) as { readonly status?: unknown; readonly message?: unknown };
  return status === 400 && typeof message === 'string' && message.trim() !== '' ? message : undefined;
};

export interface SearchTimers {
  readonly set: (run: () => void, ms: number) => unknown;
  readonly clear: (handle: unknown) => void;
}

const BROWSER_TIMERS: SearchTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const IDLE: SearchView = { phase: 'idle' };

/** One box's search state, behind the shape `useSyncExternalStore` wants. */
export class PlacesSearch {
  #view: SearchView = IDLE;
  #text = '';
  #filters: SearchFilters = NO_FILTERS;
  #timer: unknown;
  #abort: AbortController | undefined;
  #next: string | undefined;
  #hits: readonly SearchHit[] = [];
  readonly #listeners = new Set<() => void>();

  constructor(
    private readonly client: AgendaCall,
    private readonly timers: SearchTimers = BROWSER_TIMERS,
    private readonly debounceMs: number = PLACES_SEARCH_DEBOUNCE_MS,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getSnapshot = (): SearchView => this.#view;

  /** Whether the box is in use: words long enough to search. The place shows its own list while it is not. */
  get active(): boolean {
    return this.#text.trim().length >= PLACES_SEARCH_MIN_LENGTH;
  }

  #show(view: SearchView): void {
    this.#view = view;
    for (const listener of [...this.#listeners]) listener();
  }

  #cancel(): void {
    if (this.#timer !== undefined) this.timers.clear(this.#timer);
    this.#timer = undefined;
    this.#abort?.abort();
    this.#abort = undefined;
  }

  /** The words or the filters changed: abandon what is out, and ask once the typing pauses. */
  set(text: string, filters: SearchFilters): void {
    this.#text = text;
    this.#filters = filters;
    this.#cancel();
    this.#next = undefined;
    this.#hits = [];
    if (!this.active) {
      if (this.#view !== IDLE) this.#show(IDLE);
      return;
    }
    this.#show({ phase: 'searching', hits: [] });
    this.#timer = this.timers.set(() => void this.#ask(undefined), this.debounceMs);
  }

  /** The owner pressed "Show more": one more page, appended. */
  more(): void {
    if (this.#next === undefined || this.#view.phase !== 'done' || this.#view.loadingMore) return;
    this.#show({ ...this.#view, loadingMore: true });
    void this.#ask(this.#next);
  }

  async #ask(cursor: string | undefined): Promise<void> {
    this.#timer = undefined;
    this.#abort?.abort();
    const abort = new AbortController();
    this.#abort = abort;
    try {
      const answer = AnswerSchema.parse(
        await agendaCall(this.client, WORK_SEARCH, {
          query: queryOf(this.#text, this.#filters, cursor),
          signal: abort.signal,
        }),
      );
      // A newer keystroke abandoned this request: its answer is never shown.
      if (abort.signal.aborted) return;
      this.#hits = cursor === undefined ? answer.hits : [...this.#hits, ...answer.hits];
      this.#next = answer.more === true ? answer.next : undefined;
      this.#show({
        phase: 'done',
        hits: this.#hits,
        more: this.#next !== undefined,
        loadingMore: false,
        incomplete: answer.partial === true || answer.building === true,
      });
    } catch (failure) {
      if (abort.signal.aborted) return;
      const says = saidBy(failure);
      this.#show(
        unsupported(failure)
          ? { phase: 'unavailable' }
          : { phase: 'failed', hits: this.#hits, ...(says === undefined ? {} : { says }) },
      );
    }
  }

  /** The box is gone: nothing is left running. */
  stop(): void {
    this.#cancel();
    this.#listeners.clear();
  }
}
