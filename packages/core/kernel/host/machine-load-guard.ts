import type {
  DiskSpace,
  Log,
  LogFields,
  LoopPort,
  MachineHold,
  MachinePressure,
  MachineStrain,
} from '../contract/ports.ts';
import { MachineLoadGuard } from './lib/machine-load-guard.ts';
import { MachineDiskReading } from './disk-pressure.ts';

/** The decision as log fields, which are flat: the numbers of a full disk get names of their own. */
const pressureFields = ({ disk, ...hold }: MachineHold): LogFields => ({
  ...hold,
  ...(disk === undefined ? {} : { diskFreeBytes: disk.freeBytes, diskWantBytes: disk.wantBytes }),
});

/** Sample at most once a second; fast loop ticks contribute their worst lag to that sample. */
export function armMachineLoadGuard(
  loop: Pick<LoopPort, 'observe'>,
  pressure: (() => MachinePressure) | undefined,
  monotonicMs: () => number,
  log: Pick<Log, 'info'>,
  readDisk?: () => Promise<DiskSpace | undefined>,
): {
  readonly view: () => MachineHold;
  readonly strain: () => MachineStrain;
  readonly pressure: () => MachinePressure | undefined;
  readonly stop: () => void;
} {
  const guard = new MachineLoadGuard();
  const disk = readDisk === undefined ? undefined : new MachineDiskReading(readDisk, monotonicMs);
  let lastAt = monotonicMs();
  let worstLag = 0;
  // A test host without the optional metrics seam has no machine guard. The production host always supplies it.
  if (pressure === undefined && readDisk === undefined)
    return {
      view: () => guard.view(),
      strain: () => guard.strain(),
      pressure: () => guard.pressure(),
      stop: () => undefined,
    };
  const sample = (lagMs: number): void => {
    const before = guard.view();
    const beforeWithheld = guard.cpuOnlyWithheld();
    const now = monotonicMs();
    let reading: MachinePressure | undefined;
    try {
      reading = pressure?.();
    } catch {
      reading = undefined;
    }
    const after = guard.sample(now, lagMs, reading, disk?.sample());
    if (before.reason !== after.reason || before.shedOptional !== after.shedOptional)
      log.info('kernel.machine_pressure', pressureFields(after));
    const withheld = guard.cpuOnlyWithheld();
    if (withheld !== beforeWithheld) log.info('kernel.cpu_only_withheld', { reason: withheld ?? 'none' });
    lastAt = now;
  };
  sample(0);
  const stop = loop.observe(lagMs => {
    worstLag = Math.max(worstLag, lagMs);
    if (monotonicMs() - lastAt < 1_000) return;
    sample(worstLag);
    worstLag = 0;
  });
  return {
    view: () => guard.view(),
    strain: () => guard.strain(),
    pressure: () => guard.pressure(),
    stop: () => {
      stop();
      disk?.stop();
    },
  };
}
