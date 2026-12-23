/**
 * THE WORDS OF THE SYSTEM PAGE, as pure functions of the daemon's answer (`contract/system.ts`). A number that was not read is
 * "Not known", never 0, and a tile is coloured only when the daemon says it is a problem (never from a limit chosen here).
 */
import { bytesText, type SystemView } from '../../../contract/index.ts';

export { bytesText };

export interface SectionLine {
  /** What a closed section's line says besides its title: "26, most memory nora 2.5 GB". */
  readonly says: string;
  /** A problem, in words ("nora slowed"): shown in the problem colour next to the line, open or closed. */
  readonly problem?: string;
}

/** A closed line as the shared fold wants it: the problem first (the whole line takes the problem colour, with its word), then what the line says. */
export function closedLine(line: SectionLine): { readonly summary: string; readonly summaryTone?: 'problem' } {
  const summary = [line.problem, line.says].filter(part => part !== undefined && part !== '').join('; ');
  return line.problem === undefined ? { summary } : { summary, summaryTone: 'problem' };
}

const percent = (part: number, whole: number): number => Math.round((part / whole) * 100);

export interface Tile {
  readonly id: 'load' | 'memory' | 'disk' | 'daemon';
  readonly title: string;
  /** The big figure, or "Not known". */
  readonly value: string;
  readonly detail: string;
  /** The word that comes with the colour when the tile is a problem. */
  readonly flag?: string;
  readonly problem: boolean;
}

const NOT_KNOWN = 'Not known';

export function tilesOf(view: SystemView): readonly Tile[] {
  const { load, memory, disk, daemon } = view;
  const space = (part: { freeBytes: number | null; totalBytes: number | null }, none: string) =>
    part.freeBytes === null
      ? { value: NOT_KNOWN, detail: part.totalBytes === null ? none : `${bytesText(part.totalBytes)} in all; ${none}` }
      : {
          value: `${bytesText(part.freeBytes)} free`,
          detail:
            part.totalBytes === null
              ? 'total not known'
              : `of ${bytesText(part.totalBytes)} (${String(percent(part.freeBytes, part.totalBytes))}% free)`,
        };
  const daemonDetail =
    daemon.p99Ms === null
      ? NOT_KNOWN
      : daemon.keepingUp === false
        ? `behind, ${String(Math.round(daemon.p99Ms))} ms delay`
        : daemon.keepingUp === true
          ? `keeping up, ${String(Math.round(daemon.p99Ms))} ms delay`
          : `99th percentile delay ${String(Math.round(daemon.p99Ms))} ms`;
  return [
    {
      id: 'load',
      title: 'Load',
      value: load.perCpu === null ? NOT_KNOWN : `${String(Math.round(load.perCpu * 100))}%`,
      detail:
        load.perCpu === null ? 'could not be read' : load.cpus === null ? 'per core' : `of ${String(load.cpus)} cores`,
      ...(load.problem ? { flag: 'busy' } : {}),
      problem: load.problem,
    },
    {
      id: 'memory',
      title: 'Memory',
      ...space(memory, 'free memory is not reported here'),
      ...(memory.problem ? { flag: 'low' } : {}),
      problem: memory.problem,
    },
    {
      id: 'disk',
      title: 'Disk',
      ...space(disk, 'free space could not be read'),
      ...(disk.problem ? { flag: 'nearly full' } : {}),
      problem: disk.problem,
    },
    {
      id: 'daemon',
      title: 'Ferretry itself',
      value: daemon.rssBytes === null ? NOT_KNOWN : bytesText(daemon.rssBytes),
      detail: daemonDetail,
      ...(daemon.problem ? { flag: daemon.keepingUp === false ? 'slow' : 'large' } : {}),
      problem: daemon.problem,
    },
  ];
}

/** Why the per-ferret memory is not shown, in a sentence that starts "Not known". */
export function ferretsUnknown(
  why: Extract<SystemView['ferrets'], { known: false }>['why'],
  lastLook?: string,
): string {
  switch (why) {
    case 'limits-off':
      return 'Not known: ferret limits are off.';
    case 'macos':
      return 'Not known: this computer does not report memory per ferret.';
    case 'no-cgroups':
      return 'Not known: this computer has no memory groups for ferrets.';
    case 'not-yet':
      return 'Not read yet: the first look comes within a minute.';
    case 'no-look':
      return lastLook === undefined
        ? 'Not known: the memory watcher has made no look.'
        : `The last look at memory was at ${lastLook}. That is too old to show.`;
    case 'loading':
      return 'Ferretry does not have its full list of ferrets.';
    case 'unavailable':
      return 'Not known: Ferretry could not read it.';
  }
}

export const RESTART_WHY: Readonly<Record<NonNullable<SystemView['waiting']['restarts']>[number]['reason'], string>> = {
  'mid-turn': 'busy in the middle of a turn',
  'in-flight': 'work in progress a restart would lose',
  'own-session': 'restarts when its own turn ends',
  blocked: 'its sign-in or runtime cannot start yet',
};

/** What a held start or a paused job stands on, in a few words. */
export const HOLD_WHY: Readonly<Record<NonNullable<SystemView['hold']>['reason'], string>> = {
  healthy: 'the machine is fine',
  memory: 'memory is low',
  'daemon-memory': 'Ferretry itself holds a lot of memory',
  load: 'the machine is busy',
  delay: 'Ferretry is slow to answer',
  disk: 'the disk is nearly full',
};

/** The closed line of "Each ferret now": how many, which holds the most memory, how many are not known, and who is slowed. */
export function ferretsLine(view: SystemView): SectionLine {
  const { ferrets } = view;
  if (!ferrets.known) return { says: 'not known' };
  if (ferrets.rows.length === 0) return { says: 'no ferret is running' };
  const total = ferrets.rows.length;
  const unread = ferrets.rows.filter(row => row.memoryBytes === null).length;
  const top = ferrets.rows.find(row => row.memoryBytes !== null);
  const says =
    top === undefined || top.memoryBytes === null
      ? `${String(total)}, memory not known`
      : `${String(total)}, most memory ${top.name} ${bytesText(top.memoryBytes)}${unread === 0 ? '' : `, ${String(unread)} not known`}`;
  const slowed = ferrets.rows.filter(row => row.slowed).map(row => row.name);
  if (ferrets.fleetSlowed) return { says, problem: 'all slowed' };
  if (slowed.length === 0) return { says };
  return { says, problem: slowed.length <= 2 ? `${slowed.join(' and ')} slowed` : `${String(slowed.length)} slowed` };
}

/**
 * The closed line of "What is waiting": each kind named, never "waiting" for all of them. Only what is a problem NOW (starts held,
 * background work paused) is a `problem`; a restart waiting or a process stopped earlier is said in the normal colour, with its time.
 */
export function waitingLine(view: SystemView, at: (iso: string) => string): SectionLine {
  const { hold, waiting } = view;
  const restarts = waiting.restarts ?? [];
  const stopped = waiting.stopped ?? [];
  const parts = [
    ...(restarts.length === 0
      ? []
      : [`${String(restarts.length)} ${restarts.length === 1 ? 'waits' : 'wait'} to restart`]),
    ...(stopped.length === 0
      ? []
      : [
          stopped.length === 1
            ? `${stopped[0]?.name} had a process stopped, ${at(stopped[0]?.at ?? '')}`
            : `${String(stopped.length)} processes stopped for too much memory, newest ${at(stopped[0]?.at ?? '')}`,
        ]),
    ...(hold === null || waiting.restarts === null || waiting.stopped === null ? ['not all known'] : []),
  ];
  const problem =
    hold !== null && hold.holdStarts
      ? 'Starts held'
      : hold !== null && hold.shedOptional
        ? 'Background work paused'
        : undefined;
  return { says: parts.join(', '), ...(problem === undefined ? {} : { problem }) };
}

/** The closed line of "Last hour": the range of the load over it, or why there is none. */
export function hourLine(view: SystemView): SectionLine {
  const loads = view.history.flatMap(row => (row.load === null ? [] : [Math.round(row.load * 100)]));
  if (view.history.length === 0) return { says: 'filling in, one point every 30 seconds' };
  if (loads.length === 0) return { says: 'load not read' };
  return { says: `load ${String(Math.min(...loads))}% to ${String(Math.max(...loads))}%` };
}
