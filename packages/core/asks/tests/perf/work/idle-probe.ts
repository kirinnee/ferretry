import { readdirSync, readFileSync } from 'node:fs';

/** Linux counts a thread's time in clock ticks; the tick is 100 per second, so a reading moves in 10 ms steps. */
const TICK_MS = 10;

/** CPU ticks (user + system) of every thread of this process, by thread id, with its name; empty where /proc has no tasks (macOS). */
function threadTicks(): ReadonlyMap<string, { readonly name: string; readonly ticks: number }> {
  const out = new Map<string, { name: string; ticks: number }>();
  try {
    for (const tid of readdirSync('/proc/self/task')) {
      const text = readFileSync(`/proc/self/task/${tid}/stat`, 'utf8');
      const name = text.slice(text.indexOf('(') + 1, text.lastIndexOf(')'));
      const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
      out.set(tid, { name, ticks: Number(fields[11]) + Number(fields[12]) });
    }
  } catch {
    return out;
  }
  return out;
}

export interface IdleReading {
  readonly wallMs: number;
  /** The whole process, every thread (the runtime's GC and helper threads included), microsecond accurate. */
  readonly processPct: number;
  /** The main thread plus every worker thread (the daemon's own): `undefined` where /proc has no thread times (macOS). */
  readonly daemonPct: number | undefined;
  /** Each thread that spent time, `name (tid): ms`. */
  readonly threads: readonly string[];
}

/** Sits idle for `ms` and reports what the process spent: the share the gate judges is the main thread plus the workers. */
export async function idleWindow(ms: number): Promise<IdleReading> {
  Bun.gc(true);
  // The seeding's garbage is the seeder's, not the idle store's: let the runtime's helper threads finish it first.
  await new Promise(resolve => setTimeout(resolve, 3_000));
  const before = threadTicks();
  const cpu = process.cpuUsage();
  const started = performance.now();
  await new Promise(resolve => setTimeout(resolve, ms));
  const wallMs = performance.now() - started;
  const used = process.cpuUsage(cpu);
  const after = threadTicks();
  let daemonMs = 0;
  const threads: string[] = [];
  for (const [tid, now] of after) {
    const spent = (now.ticks - (before.get(tid)?.ticks ?? 0)) * TICK_MS;
    if (spent <= 0) continue;
    threads.push(`${now.name} (${tid}): ${String(spent)} ms`);
    if (tid === String(process.pid) || now.name.includes('Worker')) daemonMs += spent;
  }
  return {
    wallMs,
    processPct: ((used.user + used.system) / 1000 / wallMs) * 100,
    daemonPct: after.size === 0 ? undefined : (daemonMs / wallMs) * 100,
    threads,
  };
}
