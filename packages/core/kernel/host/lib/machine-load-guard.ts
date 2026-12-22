import type { MachineHold, MachinePressure, MachineStrain } from '../../contract/ports/loop.ts';
import { DiskStartHold } from './disk-start-hold.ts';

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
  private slowSince: number | undefined;
  private lastAt: number | undefined;
  private reading: MachinePressure | undefined;
  private held: MachineStrain = Object.freeze({});
  private current: MachineHold = Object.freeze({
    shedOptional: false,
    holdStarts: false,
    reason: 'healthy',
  });

  constructor(private readonly limits = LOAD_GUARD_LIMITS) {}

  sample(atMs: number, lagMs: number, pressure: MachinePressure | undefined, freeDiskFraction?: number): MachineHold {
    const disk = this.disk.sample(freeDiskFraction);
    const diskStrain = disk && freeDiskFraction !== undefined ? { disk: freeDiskFraction } : {};
    // No usable disk reading is no opinion about the disk, never "the disk is fine".
    const diskUnread =
      freeDiskFraction === undefined ||
      !Number.isFinite(freeDiskFraction) ||
      freeDiskFraction < 0 ||
      freeDiskFraction > 1;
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
      this.held = Object.freeze({ ...diskStrain, ...diskNote });
      this.current = Object.freeze({
        shedOptional: true,
        holdStarts: disk,
        reason: disk ? 'disk' : 'unknown',
        ...(disk ? { pressureMissing: true as const } : {}),
      });
      return this.current;
    }
    this.lastAt = atMs;
    this.reading = Object.freeze({
      loadPerCpu: pressure.loadPerCpu,
      freeMemoryRatio: pressure.freeMemoryRatio,
      daemonRssBytes: pressure.daemonRssBytes,
    });
    this.slowSince = lagMs > this.limits.shedLagMs ? (this.slowSince ?? atMs) : undefined;
    const daemonMemory = pressure.daemonRssBytes >= this.limits.maxDaemonRssBytes;
    const memory = pressure.freeMemoryRatio !== undefined && pressure.freeMemoryRatio < this.limits.minFreeMemoryRatio;
    const load = pressure.loadPerCpu >= this.limits.maxLoadPerCpu;
    const holdStarts = daemonMemory || memory || load || disk || lagMs > this.limits.holdLagMs;
    const slowLong = this.slowSince !== undefined && atMs - this.slowSince >= this.limits.shedAfterMs;
    const shedOptional = holdStarts || slowLong;
    const delayed = lagMs > this.limits.holdLagMs || slowLong;
    this.held = Object.freeze({
      ...diskStrain,
      ...diskNote,
      ...(memory && pressure.freeMemoryRatio !== undefined ? { memory: pressure.freeMemoryRatio } : {}),
      ...(daemonMemory ? { daemonMemoryBytes: pressure.daemonRssBytes } : {}),
      ...(load ? { load: pressure.loadPerCpu } : {}),
      ...(delayed ? { delayed: true as const } : {}),
    });
    this.current = Object.freeze({
      shedOptional,
      holdStarts,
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
    });
    return this.current;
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
