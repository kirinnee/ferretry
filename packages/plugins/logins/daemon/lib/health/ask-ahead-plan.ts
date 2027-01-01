/**
 * Asking ahead, pure (W1-21): which renewals that NEED A PERSON are asked about now, in what order, as which one Request, and
 * whether it buzzes. No clock, no port, no Request: only the items, an instant and what was already buzzed.
 * Design: https://ferretry-secrets.pages.dev/refresher/ "When it renews", "Asked ahead".
 *
 * ## The rules
 * - A renewal that needs a person is asked {@link ASK_AHEAD_MS} (30 minutes) before its expiry, never later than that and never
 *   once it has lapsed (at the lapse the Warden takes over, as today: nothing is duplicated here).
 * - Several due together are ONE Request, listed in the refresher's order: agent logins, then tools, then MCP servers, and inside a
 *   group the soonest expiry first.
 * - The first notice is silent. It buzzes at {@link BUZZ_AT_MS} (10 minutes) left for each unresolved login.
 */

import { clipAtWord, NOTICE_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';

export const ASK_AHEAD_MS = 30 * 60 * 1_000;
export const BUZZ_AT_MS = 10 * 60 * 1_000;

/** The refresher's three groups, in the order they are walked and listed. */
const ASK_GROUPS = ['agent', 'tool', 'mcp'] as const;
type AskGroup = (typeof ASK_GROUPS)[number];

/** One renewal that needs a person: names and instants only, never a token or a command's output. */
export interface AskItem {
  readonly group: AskGroup;
  /** Unique and stable (`agent:<login id>`, `tool:<project>/<tool>/<install>`). */
  readonly key: string;
  /** What the Request calls it. */
  readonly label: string;
  /** When its sign-in ends (epoch ms). */
  readonly expiresAt: number;
  /** An agent login's id: what its own sign-in flow is started for. */
  readonly loginId?: string;
}

export interface AskPlan {
  /** What the one Request lists, in order. Empty: nothing is to be asked. */
  readonly items: readonly AskItem[];
  /** The Request ends when its list changes: the same list is the same Request. */
  readonly signature: string;
  /** The earliest expiry listed: when the Request ends if nobody answered. */
  readonly expiresAt?: number;
  /** The listed items that entered the buzz window and were not buzzed yet. */
  readonly buzz: readonly AskItem[];
}

/** A login stays the same renewal while unresolved; countdown estimates never define its identity. */
export const buzzKey = (item: Pick<AskItem, 'key'>): string => item.key;

const byRank = (a: AskItem, b: AskItem): number =>
  ASK_GROUPS.indexOf(a.group) - ASK_GROUPS.indexOf(b.group) ||
  a.expiresAt - b.expiresAt ||
  (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** The items to ask about at `now`, as ONE plan. */
export function planAsk(items: readonly AskItem[], now: number, buzzed: ReadonlySet<string> = new Set()): AskPlan {
  const near = items.filter(item => item.expiresAt - now <= ASK_AHEAD_MS);
  const asked = near.filter(item => item.expiresAt > now).toSorted(byRank);
  const first = asked[0];
  return {
    items: asked,
    signature: asked.map(buzzKey).toSorted().join('|'),
    ...(first === undefined ? {} : { expiresAt: Math.min(...asked.map(item => item.expiresAt)) }),
    buzz: asked.filter(item => item.expiresAt - now <= BUZZ_AT_MS && !buzzed.has(buzzKey(item))),
  };
}

/**
 * What the one Request says. The title NAMES the sign-in, for the bar on top of the app shows the title alone: several are the one that
 * ends first and how many more, with what to do in front: a list on a phone cuts the end of a long row. The first line says what to do and by when, and the details list every one, one per line. No name
 * reaches a lock screen: a Request's push has fixed words of its own (`REQUEST_PUSH_TITLE`).
 */
export function askWords(
  items: readonly AskItem[],
  endsAt: string,
): { readonly title: string; readonly premise: string } {
  const first = items.toSorted((a, b) => a.expiresAt - b.expiresAt)[0]?.label ?? '';
  // Short on purpose: the name has what is left of the title, which is thirty characters either way.
  const [before, after] =
    items.length === 1 ? ['', "'s sign-in ends soon"] : ['Sign in: ', ` and ${String(items.length - 1)} more`];
  return {
    title: `${before}${clipAtWord(first, NOTICE_TITLE_LENGTH - before.length - after.length)}${after}`,
    premise: `Sign in again before ${endsAt} so ferrets keep working.`,
  };
}
