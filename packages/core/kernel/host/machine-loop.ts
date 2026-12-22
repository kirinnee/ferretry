import type { Log, LoopPort, MachinePressure, WorkPort } from '../contract/ports.ts';
import { createLoopMeter, type IoPressureSource, type LoopMeter, type LoopWatchdogPort } from './loop-health.ts';
import { armMachineLoadGuard } from './machine-load-guard.ts';

/** The host opts into measurement; test hosts can supply a private pressure reader or leave it absent. */
export interface MachineLoopHealth {
  readonly disk?: () => Promise<number | undefined>;
  readonly ioPressure?: IoPressureSource;
  readonly watchdog?: () => LoopWatchdogPort;
  readonly pressure?: () => MachinePressure;
}

/** One meter and one machine decision per host. Every plugin receives the same cached hold reading. */
export function createMachineLoopMeter(options: Parameters<typeof createLoopMeter>[0]): LoopMeter & {
  port(health: MachineLoopHealth | undefined, work: { readonly observe: WorkPort['observeWork'] }, log: Log): LoopPort;
  stopMachine(): void;
} {
  const meter = createLoopMeter(options);
  let machine: ReturnType<typeof armMachineLoadGuard> | undefined;
  return {
    ...meter,
    port: (health, work, log) => {
      machine ??= armMachineLoadGuard(meter, health?.pressure, options.monoMs ?? options.nowMs, log, health?.disk);
      return {
        blockedMs: () => (health === undefined ? 0 : meter.blockedMs()),
        observe: observer => (health === undefined ? () => undefined : meter.observe(observer)),
        observeWork: observer => work.observe(observer),
        ...(health?.pressure === undefined ? {} : { pressure: machine.pressure }),
        machineHold: machine.view,
        machineStrain: machine.strain,
      };
    },
    stopMachine: () => machine?.stop(),
  };
}
