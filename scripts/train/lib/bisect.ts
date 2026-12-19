/**
 * Bisect by CUMULATIVE PREFIXES: probe k is "the base plus the first k members, in train order", never a half on its
 * own (two halves can each pass and fail together). The failing files run on each probe through the targeted workflow.
 *
 * Invariant: prefix `lo` is green, prefix `hi` is red. The search starts at lo = 0 (the bare base, proved green by the
 * base check) and hi = N (the whole train, which the train run showed red), and halves until hi = lo + 1: member `hi`
 * (1-based) is the culprit. It finds ONE boundary; an interaction between two members shows up as the later one, and
 * a second culprit shows up when the rebuilt train is red again.
 */
import type { BisectState, Tier } from './types.ts';

export type Step =
  | { readonly kind: 'base' }
  | { readonly kind: 'probe'; readonly k: number }
  | { readonly kind: 'base-red' }
  | { readonly kind: 'done'; readonly culprit: number };

export function start(members: readonly number[], files: Readonly<Record<Tier, readonly string[]>>): BisectState {
  return { members, files, lo: 0, hi: members.length, baseChecked: false, probes: [] };
}

/** What to run next. A one-member train has only the base to check: prefix 1 is the train itself. */
export function next(state: BisectState): Step {
  if (!state.baseChecked) return { kind: 'base' };
  if (baseRed(state)) return { kind: 'base-red' };
  if (state.hi - state.lo <= 1) return { kind: 'done', culprit: state.members[state.hi - 1] as number };
  return { kind: 'probe', k: Math.floor((state.lo + state.hi) / 2) };
}

/** Records the result of prefix `k` (0 is the base). `red` at 0 is a red base: the caller handles it, the state only notes it. */
export function record(state: BisectState, k: number, red: boolean): BisectState {
  if (k === 0) return { ...state, baseChecked: true, ...(red ? { hi: 0 } : {}) };
  return red ? { ...state, hi: Math.min(state.hi, k) } : { ...state, lo: Math.max(state.lo, k) };
}

/** True once the base itself ran red: nobody is blamed. */
export const baseRed = (state: BisectState): boolean => state.baseChecked && state.hi === 0;

/** The number of probes a search over `n` members costs at most, base excluded. */
export const maxProbes = (n: number): number => (n <= 1 ? 0 : Math.ceil(Math.log2(n)));
