/**
 * WHAT A FERRET AND ITS CHILDREN HAVE SPENT, from the live cost route (`GET /v1/usage/cost?under=<ferret>`): the same figures the
 * Info card shows, so the page and the card agree for the same ferret at the same moment. The route finds the children through
 * the registry, starts the next read of every ferret it names, and says per ferret whether its figure is whole, a floor or not there.
 *
 * Pure: no read here. A figure that could not be stated is `null` ("not known yet"), never 0; a total that leaves something out is
 * a floor ("at least").
 */
import { type CostSession, figureKind, type LiveCost } from '../../../contract/index.ts';

export interface SessionMoney {
  /** This ferret's own dollars, or null when no priced call is counted yet. */
  readonly ownMicros: number | null;
  /** The own figure is a floor: some call had no price, or the ferret was read only so far. */
  readonly ownFloor: boolean;
  /** This ferret and its children, or null when not one of them has a figure. */
  readonly totalMicros: number | null;
  /** The total is a floor: a member has no figure yet, or part of it, or the route left some out. */
  readonly totalFloor: boolean;
  /** The children the route named. */
  readonly children: number;
  /** More children than the route could count (it keeps the figures of a bounded number of ferrets). */
  readonly childrenPartial: boolean;
  /** How many members (this ferret included) have no figure yet. */
  readonly unseen: number;
  /** This ferret made calls and none had a price: there is no price to count with, which is not the same as not counted yet. */
  readonly ownNoPrice: boolean;
  /** No member has a price and some made calls without one. */
  readonly totalNoPrice: boolean;
  /** Something is still settling: a member not read yet or only in part, or this ferret ended with no final row yet. Read again soon. */
  readonly settling: boolean;
  /** Something of this tree is still running: every figure is "so far". */
  readonly running: boolean;
  /** This ferret itself is still running. */
  readonly ownRunning: boolean;
  /** What each id counted for (null: nothing known): the next read's `previous`, once the nulls are dropped. */
  readonly micros: ReadonlyMap<string, number | null>;
}

/** A member whose dollars are a number, not a gap: read, with at least one priced call (or a real nothing, no call ran). */
const known = (member: CostSession): boolean => {
  if (member.total === null) return false;
  const kind = figureKind({ calls: member.total.calls, unpricedCalls: member.total.unpricedCalls });
  if (kind === 'unpriced') return false;
  return !(kind === 'none' && member.status === 'partial');
};

/** The member made calls and not one had a price. */
const unpricedCalls = (member: CostSession): boolean =>
  member.total !== null &&
  figureKind({ calls: member.total.calls, unpricedCalls: member.total.unpricedCalls }) === 'unpriced';

const floored = (member: CostSession): boolean =>
  member.total !== null &&
  (member.status === 'partial' ||
    figureKind({ calls: member.total.calls, unpricedCalls: member.total.unpricedCalls }) === 'floor');

/** The figure of one member: its dollars (null: none is known) and whether they are a floor. */
interface Figure {
  readonly micros: number | null;
  readonly floor: boolean;
}

/** One source per id: the caller's better figure (an ended row of the index), else the route's `total`, else the last figure shown, as a floor. */
const figureOf = (
  member: CostSession,
  better: Figure | undefined,
  previous: ReadonlyMap<string, number> | undefined,
): Figure => {
  if (better !== undefined && better.micros !== null) return better;
  const last = previous?.get(String(member.id));
  if (known(member)) {
    const now = member.total?.usdMicros ?? 0;
    // A ferret read again from the start (resumed, a new launch, a rewritten file) is `partial` with a small number that grows: the
    // larger of that and the last one shown stands, said as a floor. A whole read may be smaller, and wins.
    if (member.status === 'partial' && last !== undefined && last > now) return { micros: last, floor: true };
    return { micros: now, floor: floored(member) };
  }
  return last === undefined ? { micros: null, floor: false } : { micros: last, floor: true };
};

/** What the caller knows besides the cost route's answer. */
export interface MoneyHints {
  /** This ferret's better figure when it has one (an ended ferret's final row of the index: exact, where the route's is a fold). */
  readonly own?: Figure;
  /** What each id showed last: an id nothing can state now keeps it, as a floor, so a total never falls. A 0 is never kept. */
  readonly previous?: ReadonlyMap<string, number>;
  /** The FINAL rows of the index below this ferret (ended, from `{tree=<id>}`): they beat the route's total for a ferret it names as ended, and add the ones it cannot name (archived). */
  readonly finalRows?: ReadonlyMap<string, number | null>;
  /** Ids of ended rows that were read and have no price (calls made, nothing to price them with): counted, not "not counted yet". */
  readonly unpricedRows?: ReadonlySet<string>;
  /** Ids of final rows whose cost is "at least" that much: the sum they are in is a floor too. */
  readonly floorRows?: ReadonlySet<string>;
  /** Ids of final rows not counted again yet: the route's figure is the right one, the row stands only where the route has none. */
  readonly oldRows?: ReadonlySet<string>;
  /** The tree read failed or was cut: archived ferrets may be missing, so the total is a floor. */
  readonly treeIncomplete?: boolean;
}

/**
 * The money of `id` and everything under it, ONE entry per id. `undefined` when the route does not name the ferret at all.
 */
export const sessionMoney = (cost: LiveCost, id: string, hints: MoneyHints = {}): SessionMoney | undefined => {
  const { own, previous, finalRows = new Map<string, number | null>(), treeIncomplete = false } = hints;
  const unpricedRows = hints.unpricedRows ?? new Set<string>();
  const isFloor = (rowId: string): boolean => hints.floorRows?.has(rowId) === true;
  const self = cost.sessions.find(member => String(member.id) === id);
  if (self === undefined) return undefined;
  const others = cost.sessions.filter(member => member !== self);
  const mine = figureOf(self, own, previous);
  // Ended and no final row yet: the route's total may have been read while it still worked, so the last requests can be missing.
  const mineFinalMissing = own === undefined && self.state === 'stopped';
  const mineFloor = mine.floor || (mineFinalMissing && mine.micros !== null);
  const named = new Set(cost.sessions.map(member => String(member.id)));
  const rest = others.map(member => {
    const memberId = String(member.id);
    const old = hints.oldRows?.has(memberId) === true && known(member);
    const row = member.state === 'stopped' && !old ? finalRows.get(memberId) : undefined;
    const better = row === undefined || row === null ? undefined : { micros: row, floor: isFloor(memberId) };
    return { member, figure: figureOf(member, better, previous) };
  });
  // Ended ferrets the route cannot name (archived 72 hours after they ended) stand for themselves by their rows; a row with no
  // price keeps the last figure, as a floor.
  const standing: { readonly id: string; readonly figure: Figure }[] = [];
  for (const [rowId, micros] of finalRows) {
    if (rowId === id || named.has(rowId)) continue;
    const last = previous?.get(rowId);
    standing.push({
      id: rowId,
      figure:
        micros !== null
          ? { micros, floor: isFloor(rowId) }
          : last === undefined
            ? { micros: null, floor: false }
            : { micros: last, floor: true },
    });
  }
  // An id shown before that neither the route nor a row states now (archived between two reads, a tree read that failed): it stays
  // with its last figure, as a floor, so the sum does not fall without a word.
  for (const [lastId, last] of previous ?? [])
    if (lastId !== id && !named.has(lastId) && !finalRows.has(lastId))
      standing.push({ id: lastId, figure: { micros: last, floor: true } });
  const everyone = [
    ...rest.map(each => ({ id: String(each.member.id), figure: each.figure, noPrice: unpricedCalls(each.member) })),
    ...standing.map(each => ({ ...each, noPrice: each.figure.micros === null && unpricedRows.has(each.id) })),
  ];
  const childrenPartial = cost.coverage.omitted > 0 || cost.coverage.notAsked > 0 || treeIncomplete;
  // A member that made calls and none had a price is read and counted: it has no price, it is not "not counted yet".
  const unseen =
    (mine.micros === null && !unpricedCalls(self) ? 1 : 0) +
    everyone.filter(each => each.figure.micros === null && !each.noPrice).length;
  const parts = [mine, ...everyone.map(each => each.figure)].flatMap(figure =>
    figure.micros === null ? [] : [figure.micros],
  );
  const settling =
    mineFinalMissing ||
    unseen > 0 ||
    cost.sessions.some(member => member.status === 'pending' || member.status === 'partial');
  return {
    ownMicros: mine.micros,
    ownFloor: mineFloor,
    totalMicros: parts.length === 0 ? null : parts.reduce((sum, micros) => sum + micros, 0),
    totalFloor:
      mineFloor ||
      unseen > 0 ||
      // A part with no figure at all (no price included) is missing from the sum, whether it is unread or has no price to count with.
      mine.micros === null ||
      everyone.some(each => each.figure.floor || each.figure.micros === null) ||
      childrenPartial ||
      treeIncomplete,
    children: everyone.length,
    childrenPartial,
    unseen,
    settling,
    ownNoPrice: mine.micros === null && unpricedCalls(self),
    totalNoPrice: parts.length === 0 && cost.sessions.some(unpricedCalls),
    running: cost.sessions.some(member => member.state !== 'stopped'),
    ownRunning: self.state !== 'stopped',
    micros: new Map([[id, mine.micros], ...everyone.map(each => [each.id, each.figure.micros] as const)]),
  };
};

/**
 * The cost route answered but does not name this ferret (it left the live list: archived, ended long ago). It is then given its OWN row of the
 * index in its place, as an ended ferret: `sessionMoney` stays the ONE way to add up, and the route's own total for a ferret it names is never
 * mixed with a second rule. `ownMicros` is the final row's money (null: no price).
 */
export const routeWithOwn = (cost: LiveCost, id: string, ownMicros: number | null): LiveCost => {
  if (cost.sessions.some(member => String(member.id) === id)) return cost;
  const none = { usdMicros: 0, calls: 0, unpricedCalls: 0 };
  const windows = { '1h': none, '24h': none, '7d': none };
  const own: CostSession = {
    id: id as CostSession['id'],
    name: id,
    lead: id as CostSession['lead'],
    login: null,
    state: 'stopped',
    status: 'read',
    windows,
    // A ferret whose calls had no price HAS been read: it is counted, with no price to count with (never "not read yet", which is read again).
    total: { usdMicros: ownMicros ?? 0, calls: 1, unpricedCalls: ownMicros === null ? 1 : 0 },
  };
  return { ...cost, sessions: [own, ...cost.sessions] };
};

/** "N children", "N+ children" when more exist than could be counted, and NO word when none is known: "0+ children" is never written. */
export const childrenWords = (count: number, partial: boolean): string =>
  count === 0 ? '' : `${count}${partial ? '+' : ''} child${count === 1 ? '' : 'ren'}`;

/** What the page knows when it decides how soon to read again. */
export interface ReadAgainInput {
  /** Something of the tree still runs (the page says "so far"). */
  readonly running: boolean;
  /** A member is not counted yet, or no row yet. */
  readonly notCounted: boolean;
  /** A read failed (the cost route, the tree, or the ferret's own row) and the figures stand as a floor. */
  readonly failed: boolean;
}

/** The SHORTEST that applies: running 10 s, not counted yet or a failed read 30 s (3 x), nothing else: a cut tree stays cut and a whole, still tree is not read again. */
export const readAgainMs = (input: ReadAgainInput, liveMs: number): number | undefined =>
  input.running ? liveMs : input.notCounted || input.failed ? liveMs * 3 : undefined;
