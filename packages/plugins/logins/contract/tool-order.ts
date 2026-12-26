/**
 * THE ORDER TOOLS ARE OFFERED IN, owned once (pure: no React, no storage, no network).
 *
 * Wherever a person is offered the AI tools — the setup's tool list and its sign-in page, Settings › Logins › add a login,
 * Settings › Runtimes › new runtime, a new ferret's runtime picker, `fy daemon setup` — they come in this order, installed or not.
 * Installed or not changes only what a row SAYS, never where it stands. A tool the list does not name (one a later plugin adds)
 * follows, in the order it arrived. Nothing here is copied: every surface reads this file.
 */

/** The seven first-class tools, then the two that follow them. */
export const TOOL_ORDER: readonly string[] = [
  'claude-code',
  'codex',
  'antigravity',
  'kiro',
  'opencode',
  'ferretry-free',
  'ferretry-strict',
  'copilot',
  'dsh',
];

/** Where a tool stands: its place in {@link TOOL_ORDER}, or after every named one when the order does not name it. */
export const toolRank = (key: string): number => {
  const place = TOOL_ORDER.indexOf(key);
  return place === -1 ? TOOL_ORDER.length : place;
};

/** The items in tool order. A stable sort: tools the order does not name keep the order they came in, after the named ones. */
export const inToolOrder = <T>(items: readonly T[], keyOf: (item: T) => string): readonly T[] =>
  items
    .map((item, arrived) => ({ item, arrived, rank: toolRank(keyOf(item)) }))
    .sort((a, b) => a.rank - b.rank || a.arrived - b.arrived)
    .map(entry => entry.item);
