import type { DiskSpace, Log, LoopPort, MachineHealth, MachinePressure, WorkPort } from '../contract/ports.ts';
import { createLoopMeter, type IoPressureSource, type LoopMeter, type LoopWatchdogPort } from './loop-health.ts';
import { MachineSpaceReading } from './disk-pressure.ts';
import { armMachineLoadGuard } from './machine-load-guard.ts';

/** The host opts into measurement; test hosts can supply a private pressure reader or leave it absent. */
export interface MachineLoopHealth {
  /** The disk Ferretry's state lives on, one snapshot: what the machine decision holds starts on. */
  readonly disk?: () => Promise<DiskSpace | undefined>;
  /** The machine's cores and memory, read once from the host facts. */
  readonly machine?: { readonly cpus: number; readonly totalMemoryBytes: number };
  /** The same disk as bytes, one snapshot; `machineHealth` hands out the last good numbers, never the folder, and never waits for this. */
  readonly diskSpace?: () => Promise<DiskSpace | undefined>;
  readonly ioPressure?: IoPressureSource;
  readonly watchdog?: () => LoopWatchdogPort;
  readonly pressure?: () => MachinePressure;
  /** The cached pressure-stall readings (`/proc/pressure/cpu`, `/proc/pressure/memory`); the IO one is {@link ioPressure}. Absent where the platform has none. */
  readonly stalls?: { readonly cpu?: IoPressureSource; readonly memory?: IoPressureSource };
}

/** The machine pressure with the cached stall readings put in: a reading a source does not have is left out, never zero. */
export function withStalls(health: MachineLoopHealth, read: () => MachinePressure): () => MachinePressure {
  return () => {
    const reading = read();
    const cpu = health.stalls?.cpu?.current()?.some.avg10;
    const memory = health.stalls?.memory?.current()?.some.avg10;
    const io = health.ioPressure?.current()?.full?.avg10;
    if (cpu === undefined && memory === undefined && io === undefined) return reading;
    return {
      ...reading,
      stalls: {
        ...(cpu === undefined ? {} : { cpu }),
        ...(memory === undefined ? {} : { memory }),
        ...(io === undefined ? {} : { io }),
      },
    };
  };
}

/** One meter and one machine decision per host. Every plugin receives the same cached hold reading. */
export function createMachineLoopMeter(options: Parameters<typeof createLoopMeter>[0]): LoopMeter & {
  port(health: MachineLoopHealth | undefined, work: { readonly observe: WorkPort['observeWork'] }, log: Log): LoopPort;
  stopMachine(): void;
} {
  const meter = createLoopMeter(options);
  let machine: ReturnType<typeof armMachineLoadGuard> | undefined;
  let spaceReading: MachineSpaceReading | undefined;
  return {
    ...meter,
    port: (health, work, log) => {
      if (spaceReading === undefined && health?.diskSpace !== undefined) {
        spaceReading = new MachineSpaceReading(health.diskSpace, options.monoMs ?? options.nowMs);
        spaceReading.current();
      }
      machine ??= armMachineLoadGuard(
        meter,
        health?.pressure === undefined ? undefined : withStalls(health, health.pressure),
        options.monoMs ?? options.nowMs,
        log,
        health?.disk,
      );
      return {
        blockedMs: () => (health === undefined ? 0 : meter.blockedMs()),
        observe: observer => (health === undefined ? () => undefined : meter.observe(observer)),
        observeWork: observer => work.observe(observer),
        ...(health?.pressure === undefined ? {} : { pressure: machine.pressure }),
        machineHold: machine.view,
        machineStrain: machine.strain,
        machineHealth: (): MachineHealth => {
          const view = meter.view();
          const space = spaceReading?.current();
          return {
            p99Ms: view.p99Ms,
            ...(health?.machine === undefined || !(health.machine.cpus > 0) || !(health.machine.totalMemoryBytes > 0)
              ? {}
              : { cpus: health.machine.cpus, totalMemoryBytes: health.machine.totalMemoryBytes }),
            ...(space === undefined ? {} : { disk: space }),
          };
        },
      };
    },
    stopMachine: () => {
      machine?.stop();
      spaceReading?.stop();
    },
  };
}
