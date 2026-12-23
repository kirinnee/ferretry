/**
 * WHAT ONE SESSION COST, and what it cost together with everything it spawned — as pure data.
 *
 * The session pane answers two numbers before anything else: this session, and this session with its
 * children. Children are found by walking `parent` links inside the session's tree, so a session in the
 * middle of a tree counts its own descendants and never its siblings or its parent.
 */

import type { AnalyticsRawSession } from '../../../contract/index.ts';

import { type AnalyticsModelShare, analyticsModelShares } from './analytics-overview.ts';

export interface SessionCost {
  readonly session: AnalyticsRawSession;
  readonly children: number;
  /** Known cost of the session and its descendants, in micro-dollars. */
  readonly withChildrenMicros: number;
  /** How many of the session and its descendants could not be priced. */
  readonly unpriced: number;
  readonly models: readonly AnalyticsModelShare[];
  /** The tree read came back truncated, so the children counted may be fewer than exist. */
  readonly childrenPartial: boolean;
  /** Cache reads as a share of input tokens, 0-100, or null when unknown. */
  readonly cacheReadPercent: number | null;
}

/** Every session below `id` in `rows`, found through `parent` links. */
export const sessionDescendants = (
  rows: readonly AnalyticsRawSession[],
  id: string,
): readonly AnalyticsRawSession[] => {
  const found: AnalyticsRawSession[] = [];
  const seen = new Set([id]);
  let frontier = [id];
  while (frontier.length > 0) {
    const next = rows.filter(row => row.parent !== null && frontier.includes(row.parent) && !seen.has(row.id));
    for (const row of next) seen.add(row.id);
    found.push(...next);
    frontier = next.map(row => row.id);
  }
  return found;
};

/**
 * The tree query that both finds a session's children and is offered as "Open in Analytics": this session and
 * everything below it, never its lead or its siblings (the `tree` matcher keeps the ferret named and all below it, whoever the pack's
 * root is; the VALUE of `tree` on a row is the root, so it must not be asked for here). `==` keeps the id exact.
 */
export const sessionTreeMatcher = (session: Pick<AnalyticsRawSession, 'id'>): string =>
  `{tree==${JSON.stringify(session.id)}}`;

export const sessionCost = (
  session: AnalyticsRawSession,
  tree: readonly AnalyticsRawSession[],
  treeTruncated: boolean,
): SessionCost => {
  const descendants = sessionDescendants(tree, session.id);
  const members = [session, ...descendants];
  const input = session.inputTokens;
  const cached = session.cachedInputTokens;
  // Input is uncached only, so the share of input read from cache is over every input part.
  const allInput = input === null || cached === null ? null : input + cached + (session.cacheWriteInputTokens ?? 0);
  return {
    session,
    children: descendants.length,
    withChildrenMicros: members.reduce((sum, member) => sum + (member.equivalentApiCostUsdMicros ?? 0), 0),
    unpriced: members.filter(member => member.equivalentApiCostUsdMicros === null).length,
    models: analyticsModelShares(members),
    childrenPartial: treeTruncated,
    cacheReadPercent: allInput !== null && cached !== null && allInput > 0 ? (100 * cached) / allInput : null,
  };
};
