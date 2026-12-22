/**
 * The meter's one read of the machine (Linux): `stat`, `statm` and `task/<tid>/children` per process, and `uptime`; no other
 * file (never `cmdline`, `environ`, `exe`, `cwd` or `fd`), and the name inside `stat` is skipped, never kept. The reads are
 * blocking on purpose and only on the meter's own thread (4x cheaper in CPU than async); a look is stamped AFTER its reads.
 */
import { readdirSync, readFileSync } from 'node:fs';
import type { MeterReads, Root } from '../../lib/call-meter/meter.ts';
import { parseResident, parseStat, TICK_MS } from '../../lib/call-meter/proc.ts';
import type { Look, P } from '../../lib/call-meter/rule.ts';

const MAX_PROCS = 500;
const MAX_TASKS = 256;
/** A pane's start that is an instant (an ACP runner records one) names the same process when it is within this of the process's own start. */
const INSTANT_SLACK_MS = 1_000;

const clock = (): number => performance.timeOrigin + performance.now();

export function procReads(procRoot = '/proc'): MeterReads {
  const read = (path: string): string | undefined => {
    try {
      return readFileSync(`${procRoot}/${path}`, 'utf8');
    } catch {
      return undefined; // the process ended, or is not ours to read: no number, never a guess
    }
  };
  /** The children of `pid`; undefined over the thread cap (no look is better than a cut tree). */
  const childrenOf = (pid: number): number[] | undefined => {
    let tasks: string[];
    try {
      tasks = readdirSync(`${procRoot}/${pid}/task`);
    } catch {
      return [];
    }
    if (tasks.length > MAX_TASKS) return undefined;
    return tasks
      .flatMap(tid => (read(`${pid}/task/${tid}/children`) ?? '').split(' '))
      .map(Number)
      .filter(n => Number.isSafeInteger(n) && n > 0);
  };
  return {
    clock,
    async look(root: Root, only?: readonly number[]): Promise<Look | undefined> {
      const raw: Omit<P, 'startMs'>[] = [];
      const seen = new Set(only ?? [root.pid]);
      const queue = [...seen];
      while (queue.length > 0) {
        const pid = queue.shift() as number;
        const s = parseStat(read(`${pid}/stat`) ?? '');
        const pages = parseResident(read(`${pid}/statm`) ?? '');
        if (s === undefined || pages === undefined) continue;
        raw.push({ pid, start: s.start, ppid: s.ppid, sid: s.sid, cpu: s.cpu, kids: s.kids, pages });
        const kids = childrenOf(pid);
        if (kids === undefined || raw.length > MAX_PROCS) return undefined;
        for (const kid of kids.filter(k => !seen.has(k))) {
          seen.add(kid);
          queue.push(kid);
        }
      }
      const up = Number(read('uptime')?.split(' ')[0]);
      const at = clock();
      if (!Number.isFinite(up)) return undefined;
      const procs = raw.map(p => ({ ...p, startMs: at - up * 1000 + p.start * TICK_MS }));
      const head = procs[0];
      const same =
        head?.pid === root.pid &&
        (head.start === root.start || Math.abs(head.startMs - root.start) <= INSTANT_SLACK_MS);
      if (only === undefined && !same) return undefined; // gone, or the pid is another process now
      return { at, procs, ...(only === undefined ? {} : { partial: true }) };
    },
  };
}
