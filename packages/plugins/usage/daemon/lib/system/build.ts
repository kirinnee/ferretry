import type { RestartQueueEntry } from '@ferretry/core-ferrets/contract';
import type { MachineHealth, MachineHold, MachinePressure, MachineStrain } from '@ferretry/kernel/contract';
import type { FerretMemoryView } from '@ferretry/plugin-terminals/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { SYSTEM_LIMITS, type SystemView } from '../../../contract/index.ts';
import { type Cause, headlineOf } from './headline.ts';

/** Everything the answer is built from: what the daemon already holds, each part absent when its source is. */
export interface SystemSources {
  readonly nowMs: number;
  readonly pressure: MachinePressure | undefined;
  readonly hold: MachineHold | undefined;
  /** Which pressures the kernel's decision stands on now, every one of them (not only the winner). */
  readonly strain: MachineStrain | undefined;
  readonly health: MachineHealth | undefined;
  readonly memory: FerretMemoryView | undefined;
  readonly restarts: readonly RestartQueueEntry[] | undefined;
  /** Every ferret Ferrets holds in memory, with whether it is running; `undefined` when Ferrets could not say. */
  readonly ferrets: readonly { readonly id: string; readonly name: string; readonly running: boolean }[] | undefined;
  /** The list is `undefined` because Ferrets does not have the whole roster (a record still loading, or one that cannot be read). */
  readonly rosterLoading?: boolean;
  readonly history: readonly SystemView['history'][number][];
}

const finite = (value: number | undefined): number | null =>
  value !== undefined && Number.isFinite(value) ? value : null;

type Rows = Extract<SystemView['ferrets'], { known: true }>['rows'];

/** The running ferrets of the list, each with what the watcher kept of it: memory `null` where it has no value. Largest first. */
function ferretsOf(sources: SystemSources): SystemView['ferrets'] {
  const { memory } = sources;
  if (sources.ferrets === undefined)
    return { known: false, why: sources.rosterLoading === true ? 'loading' : 'unavailable' };
  const running = sources.ferrets.filter(ferret => ferret.running);
  // With nothing running there is nothing to measure: that is a known answer, whatever the watcher can do on this machine.
  if (running.length === 0) return { known: true, fleetSlowed: false, rows: [] };
  if (memory === undefined) return { known: false, why: 'unavailable' };
  if (!memory.known)
    return {
      known: false,
      why: memory.why,
      ...(memory.lastLookAt === undefined ? {} : { lastLookAt: memory.lastLookAt as SystemView['at'] }),
    };
  const kept = new Map(memory.rows.map(row => [row.ferret, row]));
  const rows: Rows = running
    .map(ferret => {
      const row = kept.get(ferret.id);
      return {
        id: ferret.id,
        name: ferret.name,
        memoryBytes: row?.bytes ?? null,
        ...(row === undefined || row.capBytes === undefined ? {} : { capBytes: row.capBytes }),
        slowed: row?.slowed === true,
      };
    })
    .sort((left, right) => (right.memoryBytes ?? -1) - (left.memoryBytes ?? -1))
    .slice(0, SYSTEM_LIMITS.ferrets);
  return { known: true, readAt: memory.at as SystemView['at'], fleetSlowed: memory.fleetSlowed, rows };
}

/** Pure: the same sources always give the same answer; nothing is read, so it is cheap. */
export function buildSystem(sources: SystemSources): SystemView {
  const { pressure, health, memory, strain } = sources;
  const decision = sources.hold;
  const hold: SystemView['hold'] =
    decision === undefined || decision.reason === 'unknown'
      ? null
      : { holdStarts: decision.holdStarts, shedOptional: decision.shedOptional, reason: decision.reason };

  const total = finite(health?.totalMemoryBytes);
  const ratio = pressure?.freeMemoryRatio;
  const freeRatio = ratio !== undefined && Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : undefined;
  const memoryFree = total !== null && freeRatio !== undefined ? Math.round(total * freeRatio) : null;
  // A disk the kernel could not read is "not known", even where an older snapshot exists.
  const disk = strain?.diskUnread === true ? undefined : health?.disk;
  const load = finite(pressure?.loadPerCpu);
  const rss = finite(pressure?.daemonRssBytes);
  const p99 = finite(health?.p99Ms);
  const ferrets = ferretsOf(sources);

  // Every pressure the kernel says is active, whichever one wins the headline: each marks its own tile.
  const reason = hold !== null && (hold.holdStarts || hold.shedOptional) ? hold.reason : undefined;
  const active = {
    'daemon-memory': strain?.daemonMemoryBytes !== undefined || reason === 'daemon-memory',
    memory: strain?.memory !== undefined || reason === 'memory',
    load: strain?.load !== undefined || reason === 'load',
    disk: strain?.disk !== undefined || reason === 'disk',
    delay: strain?.delayed === true || reason === 'delay',
  } satisfies Record<Cause, boolean>;
  const causes = (['daemon-memory', 'memory', 'load', 'disk', 'delay'] as const).filter(cause => active[cause]);

  const restarts =
    sources.restarts === undefined
      ? null
      : sources.restarts.slice(0, SYSTEM_LIMITS.waiting).map(entry => ({
          id: entry.id,
          name: entry.name ?? sources.ferrets?.find(ferret => ferret.id === entry.id)?.name ?? entry.id,
          reason: entry.reason,
          since: entry.since,
        }));
  const stopped =
    memory === undefined || !memory.known
      ? null
      : memory.stopped
          .slice(-SYSTEM_LIMITS.waiting)
          .reverse()
          .map(entry => ({
            id: entry.ferret,
            name: sources.ferrets?.find(ferret => ferret.id === entry.ferret)?.name ?? entry.ferret,
            at: entry.at,
          }));

  // No decision, no strain, or a decision made without the load and memory readings: whether it keeps up is not known.
  const keepingUp = hold === null || strain === undefined || decision?.pressureMissing === true ? null : !active.delay;
  const unreadFerrets = ferrets.known ? ferrets.rows.filter(row => row.memoryBytes === null) : [];
  const unread = [
    ...(memoryFree === null ? ['free memory'] : []),
    ...(disk === undefined ? ['free disk space'] : []),
    ...(ferrets.known ? [] : ['each ferret’s memory']),
    ...(unreadFerrets.length === 0
      ? []
      : [
          unreadFerrets.length === 1
            ? `${unreadFerrets[0]?.name}’s memory`
            : `${String(unreadFerrets.length)} ferrets’ memory`,
        ]),
    ...(restarts === null ? ['which ferrets wait to restart'] : []),
  ];

  return {
    v: 1,
    at: instantFromEpochMs(sources.nowMs),
    headline: headlineOf({
      hold,
      causes,
      freeRatio,
      freeMemoryBytes: memoryFree,
      diskFreeRatio: disk === undefined ? undefined : disk.freeBytes / disk.totalBytes,
      diskHold: decision?.disk,
      loadPercent: load === null ? undefined : Math.round(load * 100),
      daemonRssBytes: rss,
      p99Ms: p99,
      slowed: ferrets.known ? ferrets.rows.filter(row => row.slowed).map(row => row.name) : [],
      fleetSlowed: ferrets.known && ferrets.fleetSlowed,
      unread,
    }),
    load: { perCpu: load, cpus: finite(health?.cpus), problem: active.load },
    memory: { freeBytes: memoryFree, totalBytes: total, problem: active.memory },
    disk: { freeBytes: finite(disk?.freeBytes), totalBytes: finite(disk?.totalBytes), problem: active.disk },
    daemon: {
      rssBytes: rss,
      p99Ms: p99,
      // Only the kernel's own judgement of the loop counts: late is `false`, not late is `true`, and no decision is `null`.
      keepingUp,
      problem: active['daemon-memory'] || active.delay,
    },
    hold,
    ferrets,
    history: [...sources.history],
    waiting: { restarts, stopped },
  };
}
