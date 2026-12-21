import type { MachineHold, MachinePressure } from '../../contract/ports/loop.ts';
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
  private current: MachineHold = Object.freeze({
    shedOptional: false,
    holdStarts: false,
    reason: 'healthy',
  });

  constructor(private readonly limits = LOAD_GUARD_LIMITS) {}

  sample(atMs: number, lagMs: number, pressure: MachinePressure | undefined, freeDiskFraction?: number): MachineHold {
    const disk = this.disk.sample(freeDiskFraction);
    if (
      pressure === undefined ||
      [atMs, lagMs, pressure.loadPerCpu, pressure.daemonRssBytes].some(value => !Number.isFinite(value) || value < 0) ||
      (pressure.freeMemoryRatio !== undefined &&
        (!Number.isFinite(pressure.freeMemoryRatio) || pressure.freeMemoryRatio < 0 || pressure.freeMemoryRatio > 1)) ||
      (this.lastAt !== undefined && atMs < this.lastAt)
    ) {
      this.slowSince = undefined;
      this.reading = undefined;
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
    const shedOptional =
      holdStarts || (this.slowSince !== undefined && atMs - this.slowSince >= this.limits.shedAfterMs);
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

  view(): MachineHold {
    return this.current;
  }

  pressure(): MachinePressure | undefined {
    return this.reading;
  }
}
