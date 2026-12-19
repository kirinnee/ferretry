/**
 * Who depends on whom, and in what order a train merges them.
 *
 * An edge comes from three places: a stacked PR (its base is another PR's branch), a body line `Depends-On: #n` /
 * `After: #n`, and the plain "after #n". A PR whose dependency is neither merged nor in the same train WAITS (it is
 * not cut and not ejected). The order is topological, ties broken by the `ready` label time, oldest first, then by
 * number. A cycle waits as a whole.
 */
import type { PrInfo } from './types.ts';

const EDGE_LINE = /^\s*(?:(?:after|depends[- ]on)\s*:|after\s+(?=#))\s*(.+)$/iu;

/** The numbers a body says it comes after (`After: #12, #13`, `Depends-On: #12`, `after #12`). */
export function bodyDependencies(body: string): number[] {
  const found = new Set<number>();
  for (const line of body.split(/\r?\n/u)) {
    const match = EDGE_LINE.exec(line);
    if (match === null) continue;
    for (const ref of (match[1] ?? '').matchAll(/#(\d+)/gu)) found.add(Number(ref[1]));
  }
  return [...found];
}

/** The body with a `Depends-On: #n` line (idempotent: it is not added twice). */
export function withDependsOn(body: string, parent: number): string {
  if (bodyDependencies(body).includes(parent)) return body;
  const line = `Depends-On: #${parent}`;
  return body.trim() === '' ? `${line}\n` : `${body.replace(/\s+$/u, '')}\n\n${line}\n`;
}

export interface Stack {
  /** The open PR whose branch is this PR's base, when there is one. */
  readonly parent?: number;
}

/** The open PR (if any) whose head branch is `pr`'s base: `pr` is stacked on it. */
export function stackParent(pr: PrInfo, base: string, open: readonly PrInfo[]): number | undefined {
  if (pr.baseRef === base) return undefined;
  return open.find(candidate => candidate.headRef === pr.baseRef && candidate.number !== pr.number)?.number;
}

/** Every PR number `pr` must come after: body edges plus its stack parent. */
export function dependenciesOf(pr: PrInfo, base: string, open: readonly PrInfo[]): number[] {
  const deps = new Set(bodyDependencies(pr.body));
  const parent = stackParent(pr, base, open);
  if (parent !== undefined) deps.add(parent);
  deps.delete(pr.number);
  return [...deps];
}

export interface Waiting {
  readonly pr: number;
  readonly reason: 'dependency' | 'cycle';
  /** The numbers it is waiting on. */
  readonly on: readonly number[];
}

export interface Ordered {
  readonly ordered: readonly PrInfo[];
  readonly waiting: readonly Waiting[];
}

const readyKey = (pr: PrInfo): string => pr.readyAt ?? pr.createdAt;
const byAge = (a: PrInfo, b: PrInfo): number =>
  readyKey(a) < readyKey(b) ? -1 : readyKey(a) > readyKey(b) ? 1 : a.number - b.number;

/**
 * Orders `candidates` (already eligible). `merged` is the set of numbers known to be merged; `depsOf` gives each
 * candidate's dependencies (so the caller decides what counts as an edge).
 */
export function order(
  candidates: readonly PrInfo[],
  merged: ReadonlySet<number>,
  depsOf: (pr: PrInfo) => readonly number[],
): Ordered {
  const waiting: Waiting[] = [];
  const alive = new Map(candidates.map(pr => [pr.number, pr] as const));

  // A dependency that is neither merged nor still a candidate makes its dependant wait; that may orphan the next one.
  for (let changed = true; changed; ) {
    changed = false;
    for (const pr of [...alive.values()]) {
      const missing = depsOf(pr).filter(dep => !merged.has(dep) && !alive.has(dep));
      if (missing.length === 0) continue;
      alive.delete(pr.number);
      waiting.push({ pr: pr.number, reason: 'dependency', on: missing });
      changed = true;
    }
  }

  // Kahn, oldest ready first among those whose dependencies are placed.
  const placed = new Set<number>();
  const ordered: PrInfo[] = [];
  while (alive.size > 0) {
    const next = [...alive.values()]
      .filter(pr => depsOf(pr).every(dep => merged.has(dep) || placed.has(dep)))
      .sort(byAge)[0];
    if (next === undefined) break;
    ordered.push(next);
    placed.add(next.number);
    alive.delete(next.number);
  }
  for (const pr of alive.values())
    waiting.push({ pr: pr.number, reason: 'cycle', on: depsOf(pr).filter(dep => alive.has(dep)) });
  return { ordered, waiting };
}

/** `roots` and everything that (transitively) depends on any of them, among `members`. */
export function dependantsOf(
  roots: readonly number[],
  members: readonly PrInfo[],
  depsOf: (pr: PrInfo) => readonly number[],
): number[] {
  const out = new Set(roots);
  for (let changed = true; changed; ) {
    changed = false;
    for (const pr of members)
      if (!out.has(pr.number) && depsOf(pr).some(dep => out.has(dep))) {
        out.add(pr.number);
        changed = true;
      }
  }
  return [...out];
}
