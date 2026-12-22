/** `/proc` text as numbers: a process is its pid and start ticks (a pid is reused); no name, command line, path or environment exists here. */

/** Linux counts CPU in ticks of 1/100 s (`CLK_TCK`) and memory in pages of 4 KiB; a host that differs reads as wrong by that factor, never as a leak. */
export const TICK_MS = 10;
export const PAGE_BYTES = 4096;

/** `/proc/<pid>/stat` as numbers. The name field (in parentheses) is skipped by position and never kept. */
export function parseStat(
  text: string,
): { ppid: number; sid: number; cpu: number; kids: number; start: number } | undefined {
  const close = text.lastIndexOf(')');
  if (close < 0) return undefined;
  const f = text.slice(close + 2).split(' ');
  const [ppid, sid, utime, stime, cutime, cstime, start] = [1, 3, 11, 12, 13, 14, 19].map(i => Number(f[i]));
  const all = [ppid, sid, utime, stime, cutime, cstime, start] as number[];
  if (all.some(n => !Number.isSafeInteger(n) || n < 0)) return undefined;
  return {
    ppid: all[0] as number,
    sid: all[1] as number,
    cpu: (all[2] as number) + (all[3] as number),
    kids: (all[4] as number) + (all[5] as number),
    start: all[6] as number,
  };
}

/** `/proc/<pid>/statm`: the pages a process holds that it does not share (resident minus shared: its 2nd number less its 3rd), so a page shared by many workers is never added once per worker. */
export function parseResident(text: string): number | undefined {
  const f = text.split(' ');
  const pages = Number(f[1]) - Number(f[2]);
  return Number.isSafeInteger(pages) && pages >= 0 ? pages : undefined;
}
