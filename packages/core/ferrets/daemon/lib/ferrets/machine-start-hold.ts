import type { MachineDiskHold, MachineHold } from '@ferretry/kernel/contract';
import type { LaunchOrigin, StartFailure } from '../../../contract/index.ts';

const GB = 1024 ** 3;
/** A size in GB, one digit after the point under 10; `round` says which way, so what is free never reads as enough. */
const gb = (bytes: number, round: (value: number) => number): string => {
  const size = bytes / GB;
  return `${String(size < 10 ? round(size * 10) / 10 : round(size))} GB`;
};

const fullDisk = (disk: MachineDiskHold | undefined): string =>
  disk === undefined
    ? 'The disk is nearly full'
    : `The disk is nearly full: ${gb(disk.freeBytes, Math.floor)} free, new ferrets wait for ${gb(disk.wantBytes, Math.ceil)}`;

/** The shared machine opinion only refuses new unattended starts; recovery and a person's own act pass. */
export function machineStartRefusal(
  origin: LaunchOrigin,
  replay: boolean,
  read: (() => MachineHold | undefined) | undefined,
): StartFailure | undefined {
  if (origin.kind === 'person' || replay) return;
  let hold: MachineHold | undefined;
  try {
    hold = read?.();
  } catch {
    return;
  }
  if (hold?.holdStarts !== true) return;
  const why =
    hold.reason === 'disk'
      ? fullDisk(hold.disk)
      : hold.reason === 'memory'
        ? 'Memory is low'
        : hold.reason === 'daemon-memory'
          ? 'Ferretry itself is using a lot of memory'
          : hold.reason === 'load' || hold.reason === 'delay'
            ? 'The machine is overloaded'
            : undefined;
  return why === undefined ? undefined : { code: 'runner_unavailable', reason: `${why}; try again in a few minutes.` };
}
