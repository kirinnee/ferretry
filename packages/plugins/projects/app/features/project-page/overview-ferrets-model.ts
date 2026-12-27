/**
 * WHAT THE FERRETS PART READS FROM THE FERRETS PLUGIN, BY NAME AND SHAPE (Projects depends on no other plugin: `ferrets.needs-you` and
 * `ferrets.doing` are the agreement, narrowed here to the few fields drawn). With no provider nothing is guessed: the part says the
 * state alone and orders by the last change.
 */
import type { FerretRow } from '../../lib/ferrets.ts';

export const FERRETS_NEEDS_YOU_NAME = 'ferrets.needs-you';
export const FERRETS_DOING_NAME = 'ferrets.doing';
/** PRs & CI gives the line under a ferret: the PR its branch has and how its checks stand, in words (`projects.ferret-pr`). */
export const FERRETS_PR_NAME = 'projects.ferret-pr';

export interface NeedsYouProvider {
  readonly subscribe: (listener: () => void) => () => void;
  readonly watch: () => () => void;
  readonly needing: () => ReadonlyMap<string, { readonly count: number; readonly ask: string }>;
}

export interface DoingProvider {
  readonly doing: (ferret: string) => Promise<string | undefined>;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

export const needsYouProvider = (value: unknown): NeedsYouProvider | undefined =>
  isObject(value) &&
  typeof value.subscribe === 'function' &&
  typeof value.watch === 'function' &&
  typeof value.needing === 'function'
    ? (value as unknown as NeedsYouProvider)
    : undefined;

export interface PrProvider {
  /** One line ("PR #9 · checks pass"), or `undefined` when the ferret's branch has no PR or it cannot be read. */
  readonly pr: (ferret: string) => Promise<string | undefined>;
}

export const prProvider = (value: unknown): PrProvider | undefined =>
  isObject(value) && typeof value.pr === 'function' ? (value as unknown as PrProvider) : undefined;

export const doingProvider = (value: unknown): DoingProvider | undefined =>
  isObject(value) && typeof value.doing === 'function' ? (value as unknown as DoingProvider) : undefined;

export interface OverviewFerret {
  readonly ferret: FerretRow;
  /** The ask in the owner's words, when this ferret waits on the owner ("asks you"). */
  readonly asks?: string;
}

/** The ferrets that ask stand first (newest ask is the caller's order within), then the rest in the order given; at most `limit`. */
export const askingFerrets = (
  active: readonly FerretRow[],
  needing: ReadonlyMap<string, { readonly ask: string }>,
  limit: number,
): readonly OverviewFerret[] => {
  const asking = active.filter(ferret => needing.has(ferret.id));
  const rest = active.filter(ferret => !needing.has(ferret.id));
  return [...asking, ...rest]
    .slice(0, limit)
    .map(ferret => ({ ferret, ...(needing.has(ferret.id) ? { asks: needing.get(ferret.id)?.ask ?? '' } : {}) }));
};
