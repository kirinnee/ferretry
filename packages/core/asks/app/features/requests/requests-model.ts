/**
 * THE REQUESTS MODAL'S PURE PART: which waiting card comes first, which is stale, which card a notification tap names.
 *
 * A card is the shell's `RequestCard` (facts and a drawing; no value, ever). Nothing here draws, reads a daemon or keeps
 * state: the host (`requests-host.tsx`) and the seat and tap stores (`requests-seat.ts`) do.
 */
import type { RequestCard } from '@ferretry/app';
import { AgendaIdSchema } from '../../../contract/v2/index.ts';

/**
 * How long a tapped card is waited for (its kind may register late, or be slow) before the queue order takes over: `ms`
 * for a tap made while the app runs, `boot` for the tap the app was opened with (the kinds may not all be registered yet).
 * Tests shorten them.
 */
export const TAP_WAIT = { ms: 5_000, boot: 10_000 };

const instant = (at: string | undefined): number => {
  const read = Date.parse(at ?? '');
  return Number.isFinite(read) ? read : Number.POSITIVE_INFINITY;
};

/** Orders two instants, an unreadable one last (two of them are equal: `Infinity - Infinity` is no number). */
const sooner = (a: number, b: number): number => (a === b ? 0 : a - b);

/** The pending cards as ONE QUEUE: the oldest first and a new one at the end, whatever it is about. */
export function orderCards(cards: readonly RequestCard[]): readonly RequestCard[] {
  return cards
    .filter(card => card.pending)
    .toSorted((a, b) => sooner(instant(a.raisedAt), instant(b.raisedAt)) || a.key.localeCompare(b.key));
}

/** Of the cards that wait behind the one on screen, the one that runs out first: it keeps its place, and the window says how long it has left. */
export const runsOutNext = (waiting: readonly RequestCard[], now: number): RequestCard | undefined =>
  waiting
    .filter(card => card.runsOutAt !== undefined && instant(card.runsOutAt) > now)
    .toSorted((a, b) => sooner(instant(a.runsOutAt), instant(b.runsOutAt)))[0];

/** "4 min left", "50 s left"; nothing once it is over or when the instant cannot be read. */
export function leftWords(runsOutAt: string | undefined, now: number): string | undefined {
  const left = instant(runsOutAt) - now;
  if (!Number.isFinite(left) || left <= 0) return undefined;
  const seconds = Math.ceil(left / 1_000);
  return seconds < 60 ? `${String(seconds)} s left` : `${String(Math.floor(seconds / 60))} min left`;
}

/** Whether `name` (what `openRequest` was given) names this card: its ask, or its own key for one that has no ask. */
export const isNamed = (card: RequestCard, name: string): boolean => card.ask === name || card.key === name;

/** Whether the card was raised longer ago than it says it may stay unobserved (`staleAfterMs`). */
export function isStale(card: RequestCard, now: number): boolean {
  if (card.staleAfterMs === undefined) return false;
  const at = Date.parse(card.raisedAt);
  return Number.isFinite(at) && now - at > card.staleAfterMs;
}

/** The ask id (`A3`) a notification's routed address names with `?ask=`, or `undefined` for anything else. */
export function askFromUrl(url: string): string | undefined {
  let raw: string | null;
  try {
    raw = new URL(url, 'https://app.invalid').searchParams.get('ask');
  } catch {
    return undefined;
  }
  const parsed = AgendaIdSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Which card the modal shows after a read.
 *
 * - The card a tap named, when a kind lists it: the owner asked for exactly that one.
 * - A tap no kind has listed yet is HELD: the card on screen stays (if any) and nothing else is chosen, so the wrong card is
 *   never shown while the tapped one's kind is still registering or reading. The host gives the tap up (a read of every kind
 *   that did not list it, for a tap made while the app runs, or {@link TAP_WAIT}'s deadline), which is what lets the queue order take over.
 * - Otherwise the card on screen stays (so a Send in flight is never swapped out) while it is still listed, or while it
 *   has settled and is saying what happened.
 * - Otherwise the first of {@link orderCards} the owner has not put off, that this device may answer, and that opens here: a change the person made on
 *   ANOTHER device (`elsewhere`) opens no window on this one, so it must not stand in front of what does.
 */
export function chooseCard(input: {
  readonly cards: readonly RequestCard[];
  readonly currentKey: string | undefined;
  readonly settled: boolean;
  readonly dismissed: ReadonlySet<string>;
  readonly pinnedAsk: string | undefined;
  readonly elsewhere?: ReadonlySet<string>;
}): string | undefined {
  const { cards, currentKey, settled, dismissed, pinnedAsk, elsewhere } = input;
  const pinned = pinnedAsk === undefined ? undefined : orderCards(cards).find(card => isNamed(card, pinnedAsk));
  if (pinned !== undefined) return pinned.key;
  const keeps = currentKey !== undefined && (settled || cards.some(card => card.key === currentKey));
  if (pinnedAsk !== undefined) return keeps ? currentKey : undefined;
  if (keeps) return currentKey;
  return orderCards(cards).find(
    card => card.notHere !== true && !dismissed.has(card.key) && elsewhere?.has(card.key) !== true,
  )?.key;
}
