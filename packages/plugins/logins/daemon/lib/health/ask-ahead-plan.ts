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
 * - An expired or expiring ROOT of the sign-in tree asks once, at the root: an item whose `root` is another item that is near or
 *   lapsed is not listed again.
 * - The first notice is silent. It buzzes once, at {@link BUZZ_AT_MS} (10 minutes) left, once for each item and expiry.
 */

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
  /** The key of the item this one signs in through, when it hangs off another (the sign-in tree's root). */
  readonly root?: string;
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

/** What an item was buzzed for: one buzz for each item and each expiry (a new sign-in is a new expiry). */
export const buzzKey = (item: Pick<AskItem, 'key' | 'expiresAt'>): string =>
  `${item.key}@${String(Math.round(item.expiresAt / 60_000))}`;

const byRank = (a: AskItem, b: AskItem): number =>
  ASK_GROUPS.indexOf(a.group) - ASK_GROUPS.indexOf(b.group) ||
  a.expiresAt - b.expiresAt ||
  (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** The items to ask about at `now`, as ONE plan. */
export function planAsk(items: readonly AskItem[], now: number, buzzed: ReadonlySet<string> = new Set()): AskPlan {
  const near = items.filter(item => item.expiresAt - now <= ASK_AHEAD_MS);
  const roots = new Set(near.map(item => item.key));
  // A root asks once, and a lapsed one (the Warden's now) asks nothing for its children: a child whose root is near or lapsed is
  // signed in through it.
  const asked = near
    .filter(item => item.expiresAt > now && (item.root === undefined || !roots.has(item.root)))
    .toSorted(byRank);
  const first = asked[0];
  return {
    items: asked,
    signature: asked.map(buzzKey).join('|'),
    ...(first === undefined ? {} : { expiresAt: Math.min(...asked.map(item => item.expiresAt)) }),
    buzz: asked.filter(item => item.expiresAt - now <= BUZZ_AT_MS && !buzzed.has(buzzKey(item))),
  };
}

const count = (n: number, word: string): string => `${String(n)} ${word}${n === 1 ? '' : 's'}`;

/**
 * What the one Request says. The title carries no name; the page the owner opens lists the sign-ins by the names they gave them
 * (the lock screen's push is the generic Request line, owner ruling 17 Dec: no digits, no account details).
 */
export function askWords(items: readonly AskItem[]): { readonly title: string; readonly premise: string } {
  return {
    title: items.length === 1 ? 'A sign-in needs you soon' : `${count(items.length, 'sign-in')} need you soon`,
    premise: `${items.map(item => item.label).join(' · ')} will lapse within 30 minutes, and renewing ${items.length === 1 ? 'it needs' : 'them needs'} you.`,
  };
}
