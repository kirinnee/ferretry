/**
 * THE WORDS OF THE SYSTEM PAGE, as pure functions of the daemon's answer (`contract/system.ts`). A number that was not read is
 * "Not known", never 0, and a tile is coloured only when the daemon says it is a problem (never from a limit chosen here).
 */
import type { SystemView } from '../../../contract/index.ts';

/** `6.4 GB`, `820 MB`. */
export function bytesText(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  if (gb >= 10) return `${String(Math.round(gb))} GB`;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${String(Math.max(1, Math.round(bytes / 1024 ** 2)))} MB`;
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
        ? `behind: 99th percentile delay ${String(Math.round(daemon.p99Ms))} ms`
        : daemon.keepingUp === true
          ? `keeping up (${String(Math.round(daemon.p99Ms))} ms delay)`
          : `99th percentile delay ${String(Math.round(daemon.p99Ms))} ms`;
  return [
    {
      id: 'load',
      title: 'Load',
      value: load.perCpu === null ? NOT_KNOWN : `${String(Math.round(load.perCpu * 100))}%`,
      detail:
        load.perCpu === null
          ? 'the load could not be read'
          : load.cpus === null
            ? 'load per core'
            : `load per core, of ${String(load.cpus)} cores`,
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
export function ferretsUnknown(why: Extract<SystemView['ferrets'], { known: false }>['why']): string {
  switch (why) {
    case 'limits-off':
      return 'Not known: ferret limits are off.';
    case 'macos':
      return 'Not known: this computer does not report memory per ferret.';
    case 'no-cgroups':
      return 'Not known: this computer has no memory groups for ferrets.';
    case 'not-yet':
      return 'Not read yet: the first look comes within 30 seconds.';
    case 'unavailable':
      return 'Not known: the terminals did not answer.';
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
