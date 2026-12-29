import type { DiskSpace, MachineHold, MachinePressure, MachineStrain } from '../../contract/ports/loop.ts';
import { DiskStartHold, usableDiskSpace } from './disk-start-hold.ts';

/**
 * The pressure-stall lines, each a CLOSE and a lower REOPEN so a reading that hovers does not flap: a stall closes at its close line
 * and reopens only at or below its reopen line. The numbers are docs/design/ferret-capacity.md §3.1's (memory stalls 10 % / 2 %, CPU 50 % / 25 %,
 * IO 25 % / 10 %), read from the last ten seconds (`avg10`) for every one: the design reads CPU over a minute, but a start line that
 * releases one ferret per look should react to what the machine does now, and the ten-second window is already a smoothed reading.
 */
const STALL_LINES = {
  cpu: { close: 50, reopen: 25 },
  memory: { close: 10, reopen: 2 },
  io: { close: 25, reopen: 10 },
} as const;
type StallKey = keyof typeof STALL_LINES;
const STALL_KEYS = Object.keys(STALL_LINES) as readonly StallKey[];

const LOAD_GUARD_LIMITS = {
  shedLagMs: 500,
  shedAfterMs: 60_000,
  holdLagMs: 2_000,
  maxLoadPerCpu: 2,
  minFreeMemoryRatio: 0.05,
  maxDaemonRssBytes: 4 * 1024 ** 3,
};

/** Pure state driven by a monotonic clock. No stop, interrupt or restart capability. */
export class MachineLoadGuard {
  private readonly disk = new DiskStartHold();
  /** Which stall signals are closed now (each opens again only at its lower line). */
  private readonly stalled: Record<StallKey, boolean> = { cpu: false, memory: false, io: false };
  private slowSince: number | undefined;
  private lastAt: number | undefined;
  private reading: MachinePressure | undefined;
  /** Local diagnostic only, never part of a machine hold, strain or daemon answer. */
  private cpuOnlyBlockedBy: string | undefined;
  private held: MachineStrain = Object.freeze({});
  private current: MachineHold = Object.freeze({
    shedOptional: false,
    holdStarts: false,
    reason: 'healthy',
  });

  constructor(private readonly limits = LOAD_GUARD_LIMITS) {}

  /** Whether any stall signal holds starts after this reading; a signal with no usable reading has no opinion and is open. */
  private stalling(stalls: MachinePressure['stalls']): boolean {
    for (const key of STALL_KEYS) {
      const value = stalls?.[key];
      if (value === undefined || !Number.isFinite(value) || value < 0 || value > 100) {
        this.stalled[key] = false;
        continue;
      }
      const line = STALL_LINES[key];
      this.stalled[key] = value >= line.close || (this.stalled[key] && value > line.reopen);
    }
    return STALL_KEYS.some(key => this.stalled[key]);
  }

  sample(atMs: number, lagMs: number, pressure: MachinePressure | undefined, space?: DiskSpace): MachineHold {
    const diskHold = this.disk.sample(space);
    const disk = diskHold !== undefined;
    const diskSaid = diskHold === undefined ? {} : { disk: diskHold };
    const diskStrain = disk && space !== undefined ? { disk: space.freeBytes / space.totalBytes } : {};
    // No usable disk reading is no opinion about the disk, never "the disk is fine".
    const diskUnread = !usableDiskSpace(space);
    const diskNote = diskUnread ? { diskUnread: true as const } : {};
    if (
      pressure === undefined ||
      [atMs, lagMs, pressure.loadPerCpu, pressure.daemonRssBytes].some(value => !Number.isFinite(value) || value < 0) ||
      (pressure.freeMemoryRatio !== undefined &&
        (!Number.isFinite(pressure.freeMemoryRatio) || pressure.freeMemoryRatio < 0 || pressure.freeMemoryRatio > 1)) ||
      (this.lastAt !== undefined && atMs < this.lastAt)
    ) {
      this.slowSince = undefined;
      this.reading = undefined;
      this.cpuOnlyBlockedBy = 'unread reading';
      this.stalling(undefined);
      this.held = Object.freeze({ ...diskStrain, ...diskNote });
      this.current = Object.freeze({
        shedOptional: true,
        holdStarts: disk,
        reason: disk ? 'disk' : 'unknown',
        ...diskSaid,
        ...(disk ? { pressureMissing: true as const } : {}),
      });
      return this.current;
    }
    this.lastAt = atMs;
    this.reading = Object.freeze({
      loadPerCpu: pressure.loadPerCpu,
      freeMemoryRatio: pressure.freeMemoryRatio,
      daemonRssBytes: pressure.daemonRssBytes,
      ...(pressure.stalls === undefined ? {} : { stalls: pressure.stalls }),
    });
    this.slowSince = lagMs > this.limits.shedLagMs ? (this.slowSince ?? atMs) : undefined;
    const daemonMemory = pressure.daemonRssBytes >= this.limits.maxDaemonRssBytes;
    const memory = pressure.freeMemoryRatio !== undefined && pressure.freeMemoryRatio < this.limits.minFreeMemoryRatio;
    // The machine's whole pressure counts, load average and stalls alike: another project's builds stall this one's ferrets too.
    const stall = this.stalling(pressure.stalls);
    const loadHigh = pressure.loadPerCpu >= this.limits.maxLoadPerCpu;
    const load = loadHigh || stall;
    const holdStarts = daemonMemory || memory || load || disk || lagMs > this.limits.holdLagMs;
    // Only the CPU holds: every other signal is READABLE and open (an unread one is no proof), the loop is prompt and the
    // memory and IO stalls are open. The load average or the CPU stall is what holds.
    const slowLong = this.slowSince !== undefined && atMs - this.slowSince >= this.limits.shedAfterMs;
    const blockers = [
      ...(memory ? ['memory'] : []),
      ...(disk ? ['disk'] : []),
      ...(daemonMemory ? ['daemon memory'] : []),
      ...(lagMs > this.limits.holdLagMs || slowLong ? ['lag'] : []),
      ...(this.stalled.memory ? ['memory stall'] : []),
      ...(this.stalled.io ? ['IO stall'] : []),
      ...(diskUnread || pressure.freeMemoryRatio === undefined ? ['unread reading'] : []),
    ];
    const cpuOnly = load && blockers.length === 0;
    this.cpuOnlyBlockedBy = load && blockers.length > 0 ? blockers.join(', ') : undefined;
    const shedOptional = holdStarts || slowLong;
    const delayed = lagMs > this.limits.holdLagMs || slowLong;
    this.held = Object.freeze({
      ...diskStrain,
      ...diskNote,
      ...(memory && pressure.freeMemoryRatio !== undefined ? { memory: pressure.freeMemoryRatio } : {}),
      ...(daemonMemory ? { daemonMemoryBytes: pressure.daemonRssBytes } : {}),
      ...(loadHigh ? { load: pressure.loadPerCpu } : {}),
      ...(delayed ? { delayed: true as const } : {}),
    });
    this.current = Object.freeze({
      shedOptional,
      holdStarts,
      ...(cpuOnly ? { cpuOnly: true as const } : {}),
      reason: daemonMemory
        ? 'daemon-memory'
        : memory
          ? 'memory'
          : load
            ? 'load'
            : disk
              ? 'disk'
              : shedOptional
                ? 'delay'
                : 'healthy',
      ...diskSaid,
    });
    return this.current;
  }

  /** Why a CPU-only exception is withheld, for transition logging inside the guard's arm. */
  cpuOnlyWithheld(): string | undefined {
    return this.cpuOnlyBlockedBy;
  }

  /** Which pressures the last sample stands on, with how full each is (the winning reason of {@link view} hides the others). */
  strain(): MachineStrain {
    return this.held;
  }

  view(): MachineHold {
    return this.current;
  }

  pressure(): MachinePressure | undefined {
    return this.reading;
  }
}
