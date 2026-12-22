/**
 * The meter's one read of the machine (Linux): per process its start, parent, CPU (`stat`) and resident pages
 * (`statm`), and who its children are (`task/<tid>/children`). It opens no other file: never `cmdline`, `environ`,
 * `exe`, `cwd` or `fd`, so a command line, a path or an environment is never in this thread. The process name inside
 * `stat` is skipped by position, never kept. The two blocking calls are this file's alone (the banned-globals and sync-io ledgers say why).
 *
 * The reads are SYNCHRONOUS on purpose, and run only on the meter's own thread: a look is a few dozen tiny reads of
 * memory-backed files, which measured 4x cheaper in CPU than the same reads through the async file API (0.3 ms against
 * 1.2 ms per look), and the thread has nothing else to answer meanwhile.
 */
import { readdirSync, readFileSync } from 'node:fs';
import {
  keyOf,
  type Look,
  parseResident,
  parseStat,
  type Proc,
  type Root,
  TICK_MS,
} from '../../lib/call-meter/proc.ts';

const MAX_PROCS = 500;
const MAX_TASKS = 64;

export function procReads(procRoot = '/proc') {
  const read = (path: string): string | undefined => {
    try {
      return readFileSync(`${procRoot}/${path}`, 'utf8');
    } catch {
      return undefined; // the process ended, or is not ours to read: no number, never a guess
    }
  };

  const childrenOf = (pid: number): number[] => {
    let tasks: string[];
    try {
      tasks = readdirSync(`${procRoot}/${pid}/task`).slice(0, MAX_TASKS);
    } catch {
      return [];
    }
    return tasks
      .flatMap(tid => (read(`${pid}/task/${tid}/children`) ?? '').split(' '))
      .map(Number)
      .filter(n => Number.isSafeInteger(n) && n > 0);
  };

  const one = (pid: number, ppid: number, bootMs: number): Proc | undefined => {
    const stat = read(`${pid}/stat`);
    const statm = read(`${pid}/statm`);
    const s = stat === undefined ? undefined : parseStat(stat);
    const pages = statm === undefined ? undefined : parseResident(statm);
    if (s === undefined || pages === undefined) return undefined;
    return {
      pid,
      start: s.start,
      ppid: s.ppid || ppid,
      startMs: bootMs + s.start * TICK_MS,
      cpu: s.cpu,
      kids: s.kids,
      pages,
    };
  };

  return async (root: Root, others: readonly Root[], now: number): Promise<Look | undefined> => {
    const up = Number(read('uptime')?.split(' ')[0]);
    if (!Number.isFinite(up)) return undefined;
    const bootMs = now - Math.round(up * 1000);
    const head = one(root.pid, 0, bootMs);
    if (head === undefined || head.start !== root.start) return undefined; // gone, or the pid is another process now
    const apart = new Set(others.map(keyOf));
    const procs: Proc[] = [head];
    const seen = new Set([root.pid]);
    // Parents come before their children, so the meter finds a subtree in one pass.
    for (let next = 0; next < procs.length && procs.length < MAX_PROCS; next++) {
      const parent = procs[next];
      if (parent === undefined) break;
      for (const pid of childrenOf(parent.pid)) {
        if (seen.has(pid) || procs.length >= MAX_PROCS) continue;
        seen.add(pid);
        const p = one(pid, parent.pid, bootMs);
        if (p !== undefined && !apart.has(keyOf(p))) procs.push(p);
      }
    }
    return { at: now, procs };
  };
}
