/**
 * THE FEED OF A FACE (piece 7, 1b): what the plugins tell the app about the ferrets so the app can build a level-1 world.
 *
 * Ferrets fills the slot `face.feed` with a panel that draws nothing and calls `feed.ferrets(rows)`; Asks does the same with
 * `feed.needsYou(count)` and `feed.asks(...)`. The ROWS CARRY NO TITLE, no status line, no folder, no branch, no runtime and no
 * login: a plugin hands over only the five facts below, so a word a person typed cannot reach the world by a careless
 * mapping (the name is a typed word too, and the app alone decides below whether it may pass: `publicName`).
 *
 * A hub, not a store of record: it holds the last thing each plugin said and tells whoever follows that something changed.
 */
import type { FaceState } from '../../fy-render/bounds.ts';
import type { JustAsked } from '../../home/just-asked.ts';

/** One ferret as a plugin tells it. `key` is the real id: it never leaves the app. */
export interface FaceFeedFerret {
  readonly key: string;
  /** The name as the ferret has it, typed or not; the app turns it into `Ferret 3` unless it is on our list. */
  readonly name: string;
  readonly state: FaceState;
  /** When it entered this state, in ms since 1970. */
  readonly since: number;
  /** The harness word as the plugin has it (`claude-code`, `codex`, anything). */
  readonly harness: string;
  /** The key of its lead, when it is a helper. */
  readonly lead?: string;
}

export interface FaceFeedSnapshot {
  readonly ferrets: readonly FaceFeedFerret[];
  readonly needsYou: number;
  /** Whether Asks has answered. Until it has, "nothing needs you" is NOT said: the count is not known. */
  readonly needsKnown: boolean;
  /** Open asks per ferret key. */
  readonly asks: ReadonlyMap<string, number>;
  /** Until the hook has answered it is `unknown`, and the corner then says "? need you", never "nothing". */
  readonly justAsked: JustAsked;
}

/** What a panel in `face.feed` is handed, as the one prop `feed`. */
export interface FaceFeed {
  ferrets(rows: readonly FaceFeedFerret[]): void;
  /** `undefined` = not known (reading, failed, no answer yet). */
  needsYou(count: number | undefined): void;
  asks(perFerret: ReadonlyMap<string, number>): void;
  /** What `useFerretJustAsked` says about the list the panel already reads. */
  justAsked(answer: JustAsked): void;
}

const NOTHING: FaceFeedSnapshot = {
  ferrets: [],
  needsYou: 0,
  needsKnown: false,
  asks: new Map(),
  justAsked: 'unknown',
};

/** The same facts, whatever array they came in: a plugin's list is often built anew at every draw. */
const sameRows = (left: readonly FaceFeedFerret[], right: readonly FaceFeedFerret[]): boolean =>
  left === right ||
  (left.length === right.length &&
    left.every((row, at) => {
      const other = right[at];
      return (
        other !== undefined &&
        row.key === other.key &&
        row.name === other.name &&
        row.state === other.state &&
        row.since === other.since &&
        row.harness === other.harness &&
        row.lead === other.lead
      );
    }));
const sameCounts = (left: ReadonlyMap<string, number>, right: ReadonlyMap<string, number>): boolean =>
  left === right || (left.size === right.size && [...left].every(([key, count]) => right.get(key) === count));

/**
 * SAID ONCE. The stage draws again at every change here, and the panels that speak to this hub are drawn with it: a panel that says the same
 * facts at every draw would make the app draw for ever (one core at 100 %, and React's late work, "Loading …", never gets its turn).
 * So what says nothing new changes nothing and tells nobody.
 */
export class FaceFeedHub implements FaceFeed {
  private current: FaceFeedSnapshot = NOTHING;
  private readonly listeners = new Set<() => void>();

  snapshot = (): FaceFeedSnapshot => this.current;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  ferrets(rows: readonly FaceFeedFerret[]): void {
    if (sameRows(this.current.ferrets, rows)) return;
    this.set({ ...this.current, ferrets: rows });
  }

  needsYou(count: number | undefined): void {
    if (count === undefined) {
      if (!this.current.needsKnown) return;
      this.set({ ...this.current, needsYou: 0, needsKnown: false });
      return;
    }
    const safe = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
    if (safe === this.current.needsYou && this.current.needsKnown) return;
    this.set({ ...this.current, needsYou: safe, needsKnown: true });
  }

  asks(perFerret: ReadonlyMap<string, number>): void {
    if (sameCounts(this.current.asks, perFerret)) return;
    this.set({ ...this.current, asks: perFerret });
  }

  justAsked(answer: JustAsked): void {
    if (answer === this.current.justAsked) return;
    this.set({ ...this.current, justAsked: answer });
  }

  private set(next: FaceFeedSnapshot): void {
    this.current = next;
    for (const listener of [...this.listeners]) listener();
  }
}

/** Whether `value` is the prop a `face.feed` panel gets. A panel outside a face finds none and draws nothing. */
export function isFaceFeed(value: unknown): value is FaceFeed {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.ferrets === 'function' &&
    typeof candidate.needsYou === 'function' &&
    typeof candidate.asks === 'function' &&
    typeof candidate.justAsked === 'function'
  );
}
