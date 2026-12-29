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

const raised = (card: RequestCard): number => {
  const at = Date.parse(card.raisedAt);
  return Number.isFinite(at) ? at : 0;
};

/** The pending cards in the order the modal shows them: lowest rank first (a code is 0: it expires in seconds), newest first inside a rank. */
export function orderCards(cards: readonly RequestCard[]): readonly RequestCard[] {
  return cards.filter(card => card.pending).toSorted((a, b) => a.rank - b.rank || raised(b) - raised(a));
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
 * - Otherwise the first of {@link orderCards} the owner has not put off, and that this device may answer.
 */
export function chooseCard(input: {
  readonly cards: readonly RequestCard[];
  readonly currentKey: string | undefined;
  readonly settled: boolean;
  readonly dismissed: ReadonlySet<string>;
  readonly pinnedAsk: string | undefined;
}): string | undefined {
  const { cards, currentKey, settled, dismissed, pinnedAsk } = input;
  const pinned = pinnedAsk === undefined ? undefined : orderCards(cards).find(card => isNamed(card, pinnedAsk));
  if (pinned !== undefined) return pinned.key;
  const keeps = currentKey !== undefined && (settled || cards.some(card => card.key === currentKey));
  if (pinnedAsk !== undefined) return keeps ? currentKey : undefined;
  if (keeps) return currentKey;
  return orderCards(cards).find(card => card.notHere !== true && !dismissed.has(card.key))?.key;
}
