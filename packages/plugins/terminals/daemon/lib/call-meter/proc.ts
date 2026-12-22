/**
 * What the call meter knows of a process table: numbers per process, the tree under one root, and the sums it needs.
 * Pure. A process is its pid and start ticks (a pid alone is not an identity: it is reused). No name, command line,
 * path or environment exists in these types, so none can be kept or leaked from here.
 */

/** Linux counts CPU in ticks of 1/100 s (`CLK_TCK`) and memory in pages of 4 KiB; a host that differs reads as wrong by that factor, never as a leak. */
export const TICK_MS = 10;
export const PAGE_BYTES = 4096;

export interface Root {
  readonly pid: number;
  /** Start in ticks since boot, as `/proc/<pid>/stat` field 22 says it. */
  readonly start: number;
}

export interface Proc {
  readonly pid: number;
  readonly start: number;
  readonly ppid: number;
  /** Epoch ms the process began (from its start ticks and the look's time). */
  readonly startMs: number;
  /** Its own utime + stime, in ticks. */
  readonly cpu: number;
  /** The utime + stime of its children that ended and were waited for, in ticks. */
  readonly kids: number;
  /** Resident pages. */
  readonly pages: number;
}

/** One look at a ferret's tree: the root first, then every process under it. */
export interface Look {
  readonly at: number;
  readonly procs: readonly Proc[];
}

export const keyOf = (p: Root): string => `${p.pid}:${p.start}`;

/** `/proc/<pid>/stat` as numbers. The name field (in parentheses) is skipped by position and never kept. */
export function parseStat(text: string): { ppid: number; cpu: number; kids: number; start: number } | undefined {
  const close = text.lastIndexOf(')');
  if (close < 0) return undefined;
  const f = text.slice(close + 2).split(' ');
  const field = (i: number): number => Number(f[i]);
  const [ppid, utime, stime, cutime, cstime, start] = [field(1), field(11), field(12), field(13), field(14), field(19)];
  const all = [ppid, utime, stime, cutime, cstime, start];
  if (all.some(n => !Number.isSafeInteger(n) || (n ?? 0) < 0)) return undefined;
  return {
    ppid: Number(ppid),
    cpu: Number(utime) + Number(stime),
    kids: Number(cutime) + Number(cstime),
    start: Number(start),
  };
}

/** `/proc/<pid>/statm`: the resident pages (its second number). */
export function parseResident(text: string): number | undefined {
  const pages = Number(text.split(' ')[1]);
  return Number.isSafeInteger(pages) && pages >= 0 ? pages : undefined;
}

/**
 * The ferret's work: what every process under its root used, plus what the root's finished children used, less the
 * root's own CPU (the agent itself). A child that ends moves its CPU into its parent's `kids`, so this never loses it.
 */
export function workOf(look: Look): number {
  const [root, ...rest] = look.procs;
  if (root === undefined) return 0;
  return rest.reduce((sum, p) => sum + p.cpu + p.kids, root.kids);
}

/** The processes under `top` (it included), or none when it is not in the look (it ended or its pid was reused). */
export function subtreeOf(look: Look, top: Root): readonly Proc[] {
  const head = look.procs.find(p => p.pid === top.pid && p.start === top.start);
  if (head === undefined) return [];
  const under = new Set([head.pid]);
  const out = [head];
  // `procs` lists parents before children (a walk from the root), so one pass finds every descendant.
  for (const p of look.procs) {
    if (!under.has(p.ppid) || under.has(p.pid)) continue;
    under.add(p.pid);
    out.push(p);
  }
  return out;
}

export const cpuOf = (procs: readonly Proc[]): number => procs.reduce((sum, p) => sum + p.cpu + p.kids, 0);
export const pagesOf = (procs: readonly Proc[]): number => procs.reduce((sum, p) => sum + p.pages, 0);
