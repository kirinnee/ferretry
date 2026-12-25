import type { ProcHandle, ProcSource } from '../../../../daemon/lib/end-outside/proc-facts.ts';

/** One made-up process. Nothing here is real: no file of this computer is read and nothing is signalled. */
export interface FakeProc {
  readonly pid: number;
  readonly ppid?: number;
  readonly comm?: string;
  readonly state?: string;
  readonly start?: string;
  readonly cgroup?: string | undefined;
  readonly exe?: string | undefined;
  readonly uid?: number;
  /** A second start, returned on the SECOND read: a number used again between two reads. */
  readonly startAfter?: string;
}

export const SELF_UID = 4001;

/** `/proc/<pid>/stat` text: the name in brackets (it may hold spaces), then state, ppid and 18 fields up to the start. */
export function statText(proc: FakeProc, start: string): string {
  const fields = Array.from({ length: 22 }, () => '0');
  fields[0] = proc.state ?? 'S';
  fields[1] = String(proc.ppid ?? 1);
  fields[19] = start;
  return `${proc.pid} (${proc.comm ?? 'prog'}) ${fields.join(' ')}`;
}

/** A source whose processes can leave or be replaced while a test runs (the number used again). */
export interface MutableSource {
  readonly source: ProcSource;
  readonly remove: (pid: number) => void;
  readonly replace: (proc: FakeProc) => void;
  /** Reading this number now FAILS with this error code (a busy computer), as opposed to the process being gone. */
  readonly fail: (pid: number, code: string) => void;
  /** Runs before the nth open of a number (1-based): a number used again between two reads. */
  readonly onOpen: (pid: number, nth: number, run: () => void) => void;
}

export function mutableSource(procs: readonly FakeProc[]): MutableSource {
  const byPid = new Map(procs.map(proc => [proc.pid, proc]));
  const failing = new Map<number, string>();
  const hooks = new Map<string, () => void>();
  const opens = new Map<number, number>();
  const inner = sourceOf(byPid);
  return {
    source: {
      list: inner.list,
      open: async pid => {
        const failure = failing.get(pid);
        if (failure !== undefined) throw Object.assign(new Error(`read of ${pid} failed`), { code: failure });
        const nth = (opens.get(pid) ?? 0) + 1;
        opens.set(pid, nth);
        hooks.get(`${pid}:${nth}`)?.();
        return await inner.open(pid);
      },
    },
    remove: pid => void byPid.delete(pid),
    replace: proc => void byPid.set(proc.pid, proc),
    fail: (pid, code) => void failing.set(pid, code),
    onOpen: (pid, nth, run) => void hooks.set(`${pid}:${nth}`, run),
  };
}

export function fakeSource(procs: readonly FakeProc[]): ProcSource {
  return sourceOf(new Map(procs.map(proc => [proc.pid, proc])));
}

function sourceOf(byPid: Map<number, FakeProc>): ProcSource {
  return {
    list: async () => [...byPid.keys()],
    open: async pid => {
      const proc = byPid.get(pid);
      if (proc === undefined) return undefined;
      let statReads = 0;
      const handle: ProcHandle = {
        file: async name => {
          if (name === 'stat') {
            statReads += 1;
            const start =
              statReads > 1 && proc.startAfter !== undefined ? proc.startAfter : (proc.start ?? `${pid}000`);
            return statText(proc, start);
          }
          if (name === 'cgroup') return proc.cgroup === undefined ? undefined : `0::${proc.cgroup}\n`;
          return `Name:\t${proc.comm ?? 'prog'}\nUid:\t${proc.uid ?? SELF_UID}\t${proc.uid ?? SELF_UID}\t0\t0\n`;
        },
        exe: async () => proc.exe,
        close: async () => undefined,
      };
      return handle;
    },
  };
}
