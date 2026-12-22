import type { RestartQueueEntry } from '@ferretry/core-ferrets/contract';
import type { MachineHealth, MachineHold, MachinePressure } from '@ferretry/kernel/contract';
import type { FerretMemoryView } from '@ferretry/plugin-terminals/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { SYSTEM_LIMITS, type SystemView } from '../../../contract/index.ts';
import { headlineOf } from './headline.ts';

/** Everything the answer is built from: what the daemon already holds, each part absent when its source is. */
export interface SystemSources {
  readonly nowMs: number;
  readonly pressure: MachinePressure | undefined;
  readonly hold: MachineHold | undefined;
  readonly health: MachineHealth | undefined;
  readonly memory: FerretMemoryView | undefined;
  readonly restarts: readonly RestartQueueEntry[] | undefined;
  /** Ferret id to its name, for the ferrets that are in memory now. */
  readonly names: ReadonlyMap<string, string>;
  readonly history: readonly SystemView['history'][number][];
}

const finite = (value: number | undefined): number | null =>
  value !== undefined && Number.isFinite(value) ? value : null;

/** The kernel's reasons that stand on a tile; the tile is a problem exactly when its own reason is what holds or sheds. */
const reasonOf = (hold: SystemView['hold']): string | undefined =>
  hold !== null && (hold.holdStarts || hold.shedOptional) ? hold.reason : undefined;

/** Pure: the same sources always give the same answer; nothing is read, so it is cheap. */
export function buildSystem(sources: SystemSources): SystemView {
  const { pressure, health, memory } = sources;
  const decision = sources.hold;
  const hold: SystemView['hold'] =
    decision === undefined || decision.reason === 'unknown'
      ? null
      : { holdStarts: decision.holdStarts, shedOptional: decision.shedOptional, reason: decision.reason };
  const reason = reasonOf(hold);

  const total = finite(health?.totalMemoryBytes);
  const ratio = pressure?.freeMemoryRatio;
  const freeRatio = ratio !== undefined && Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : undefined;
  const memoryFree = total !== null && freeRatio !== undefined ? Math.round(total * freeRatio) : null;
  const disk = health?.disk;
  const load = finite(pressure?.loadPerCpu);
  const rss = finite(pressure?.daemonRssBytes);
  const p99 = finite(health?.p99Ms);

  const ferrets: SystemView['ferrets'] =
    memory === undefined
      ? { known: false, why: 'unavailable' }
      : !memory.known
        ? { known: false, why: memory.why }
        : {
            known: true,
            readAt: memory.at as SystemView['at'],
            rows: memory.rows
              .flatMap(row => {
                const name = sources.names.get(row.ferret);
                return name === undefined
                  ? []
                  : [{ id: row.ferret, name, memoryBytes: row.bytes, capBytes: row.capBytes, slowed: row.slowed }];
              })
              .sort((left, right) => (right.memoryBytes ?? -1) - (left.memoryBytes ?? -1))
              .slice(0, SYSTEM_LIMITS.ferrets),
          };

  return {
    v: 1,
    at: instantFromEpochMs(sources.nowMs),
    headline: headlineOf({
      hold,
      freeRatio,
      freeMemoryBytes: memoryFree,
      diskFreeRatio: disk === undefined ? undefined : disk.freeBytes / disk.totalBytes,
      loadPercent: load === null ? undefined : Math.round(load * 100),
      daemonRssBytes: rss,
      p99Ms: p99,
      slowed: ferrets.known ? ferrets.rows.filter(row => row.slowed).map(row => row.name) : [],
    }),
    load: { perCpu: load, cpus: finite(health?.cpus), problem: reason === 'load' },
    memory: { freeBytes: memoryFree, totalBytes: total, problem: reason === 'memory' },
    disk: { freeBytes: finite(disk?.freeBytes), totalBytes: finite(disk?.totalBytes), problem: reason === 'disk' },
    daemon: {
      rssBytes: rss,
      p99Ms: p99,
      stalls: finite(health?.stalls),
      keepingUp: hold === null ? null : hold.reason !== 'delay',
      problem: reason === 'delay' || reason === 'daemon-memory',
    },
    hold,
    ferrets,
    history: [...sources.history],
    waiting: {
      restarts:
        sources.restarts === undefined
          ? null
          : sources.restarts.slice(0, SYSTEM_LIMITS.waiting).map(entry => ({
              id: entry.id,
              name: entry.name ?? sources.names.get(entry.id) ?? entry.id,
              reason: entry.reason,
              since: entry.since,
            })),
      stopped:
        memory === undefined || !memory.known
          ? null
          : memory.stopped
              .slice(-SYSTEM_LIMITS.waiting)
              .reverse()
              .map(entry => ({
                id: entry.ferret,
                name: sources.names.get(entry.ferret) ?? entry.ferret,
                at: entry.at,
              })),
    },
  };
}
