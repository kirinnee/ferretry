import type { MachineHold } from '@ferretry/kernel/contract';
import type { LaunchOrigin, StartFailure } from '../../../contract/index.ts';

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
      ? 'The disk is nearly full'
      : hold.reason === 'memory'
        ? 'Memory is low'
        : hold.reason === 'daemon-memory'
          ? 'Ferretry itself is using a lot of memory'
          : hold.reason === 'load' || hold.reason === 'delay'
            ? 'The machine is overloaded'
            : undefined;
  return why === undefined ? undefined : { code: 'runner_unavailable', reason: `${why}; try again in a few minutes.` };
}
