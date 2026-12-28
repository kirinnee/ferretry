/**
 * WHICH WINDOWS RUN IN A RUNTIME'S HOME. The system is asked at each question which live programs work there and nothing is kept, so
 * nothing stays behind after a crash or a restart, and a window an older version started is seen like any other.
 *
 * A window is the tool itself: a server somebody began inside it lives on and carries the same home, and is no window. A tool whose home
 * nobody may read could be one, so nobody can tell. A launch file on its way to its tool counts too, but for one that waits for the
 * answer to its question: it looks at the home again when it has it.
 *
 * Not seen: a window in another view of the system, a container with this home mounted.
 */
import type { OpenProgram, ProgramsOn } from '@ferretry/kernel/contract';
import type { KitEndHost, RuntimesHarnessKit } from '../../contract/harness-kit.ts';
import type { HarnessKind } from '../lib/manifest.ts';
import type { HomeAt, OpenWindows, WindowsAt } from '../lib/service/windows.ts';

/** How long another start may take to become its tool, or to ask as well. */
const START_LOOKS = 25;
const START_LOOK_MS = 200;

/** `claude, number 4711, open for 3 hours`. */
export function programWords(name: string, { pid, openForSeconds }: OpenProgram): string {
  const minutes = Math.floor((openForSeconds ?? 0) / 60);
  const [count, unit] =
    minutes >= 2880
      ? [Math.floor(minutes / 1440), 'days']
      : minutes >= 120
        ? [Math.floor(minutes / 60), 'hours']
        : [minutes, 'minutes'];
  return `${name}, number ${pid}${count < 2 ? '' : `, open for ${count} ${unit}`}`;
}

export function openWindows(
  host: KitEndHost,
  kits: () => ReadonlyMap<HarnessKind, RuntimesHarnessKit>,
  /** The names a tool runs under on this computer, the one people know first. */
  named: (harness: HarnessKind) => readonly [string, ...string[]],
): OpenWindows {
  const waiting = new Set<number>();
  const programs = async ({ harness, home, wrapper }: HomeAt): Promise<ProgramsOn | undefined> => {
    const variable = kits().get(harness)?.homeEnv;
    const homes = `${host.homesDirectory()}/`;
    if (variable === undefined || !home.startsWith(homes)) return undefined;
    const folder = host.fleet.resolve(`homes/${home.slice(homes.length)}`);
    const launcher = host.fleet.resolve(`bin/${wrapper.slice(wrapper.lastIndexOf('/') + 1)}`);
    if (!folder.ok || !launcher.ok) return undefined;
    return await host.processes
      .programsOn(
        variable,
        { root: host.fleet, path: folder.value },
        { named: named(harness), launcher: { root: host.fleet, path: launcher.value } },
      )
      .catch(() => undefined);
  };
  const look = async (at: HomeAt): Promise<WindowsAt> => {
    const found = await programs(at);
    if (found === undefined) return { now: 'unknown' };
    const [name] = named(at.harness);
    const [open] = found.running;
    if (open !== undefined) return { now: 'open', found: programWords(name, open) };
    const [hidden] = found.hidden;
    if (hidden !== undefined) return { now: 'hidden', found: programWords(name, hidden) };
    return { now: found.starting.some(({ pid }) => !waiting.has(pid)) ? 'starting' : 'none' };
  };
  return {
    look,
    settled: async at => {
      await kits().get(at.harness)?.endLeftovers?.(host, at.wrapper);
      let found = await look(at);
      for (let looks = 1; found.now === 'starting' && looks < START_LOOKS; looks += 1) {
        await host.sleep(START_LOOK_MS);
        found = await look(at);
      }
      return found;
    },
    asking: async (pid, work) => {
      waiting.add(pid);
      try {
        return await work();
      } finally {
        waiting.delete(pid);
      }
    },
  };
}
