/**
 * WHICH MACHINES A COPY CAN GO TO, AND WHY ONE CANNOT BE CHOSEN NOW.
 *
 * ONLY MACHINES THIS DEVICE HAS PAIRED, BY NAME: the list is the device's own pairings, never a typed address, id, link or pasted
 * offer. The source daemon cannot know which machines are the owner's (it holds no record of another machine's identity), so the
 * passkey proves the person approved the machine they were shown, and the app must show only machines this device pinned. This
 * machine itself and a pairing a newer one replaced (a machine that was reset) are left out. Two machines that share a name are
 * told apart the way the rest of the app tells them apart (`distinctDaemonName`).
 *
 * A machine that cannot be chosen is still SHOWN, with the reason in a few words: offline, locked (the row's own press unlocks it),
 * Vault off or still being reached, or this device may not change its secrets.
 */
import {
  type Authority,
  type DaemonReach,
  distinctDaemonName,
  machineDisplayOrder,
  type NoReach,
  type PairedDaemon,
  replacedPairing,
} from '@ferretry/app';

export type CopyMachineState =
  | { readonly kind: 'ready' }
  | { readonly kind: 'locked'; readonly why: string }
  | { readonly kind: 'blocked'; readonly why: string };

export interface CopyMachine {
  /** The pinned daemon id of the pairing: the one fact a copy trusts about who it is talking to. */
  readonly daemon: string;
  readonly name: string;
  readonly state: CopyMachineState;
}

const WAITING = 'Still connecting…';

/** Why this device cannot change secrets there, or nothing when it can (a step-up is asked when the copy is pressed). */
export function configureBlock(authority: Authority, name: string): string | undefined {
  if (authority.kind === 'open' || authority.kind === 'step-up' || authority.kind === 'locked') return undefined;
  if (authority.kind === 'unknown') return 'Checking what this device may do…';
  if (authority.kind === 'unreadable') return 'This device’s access there can’t be read';
  return `This device may not change secrets on ${name}`;
}

/** One paired machine, as the panel lists it. `row` is the Vault's row there; `none` says why it has none. */
function machineOf(
  paired: PairedDaemon,
  all: readonly PairedDaemon[],
  row: DaemonReach | undefined,
  none: NoReach | undefined,
): CopyMachine {
  const daemon = paired.daemon;
  const name = distinctDaemonName(paired, all);
  const blocked = (why: string): CopyMachine => ({ daemon, name, state: { kind: 'blocked', why } });
  if (row === undefined) return blocked(none === undefined ? 'Not available here' : none.waiting ? WAITING : none.line);
  if (!row.online) return blocked('Offline');
  if (row.locked) return { daemon, name, state: { kind: 'locked', why: 'Locked' } };
  const why = configureBlock(row.authority('secrets', 'configure'), name);
  return why === undefined ? { daemon, name, state: { kind: 'ready' } } : blocked(why);
}

/**
 * Every paired machine a copy could go to, in the order the app lists them. `rows` are the Vault's rows (`useEveryDaemon`),
 * `none` the reasons it has no row on a machine (`useNoReaches`).
 */
export function copyMachines(input: {
  readonly paired: readonly PairedDaemon[];
  readonly here: string;
  readonly rows: readonly DaemonReach[];
  readonly none: ReadonlyMap<string, NoReach>;
}): readonly CopyMachine[] {
  const byDaemon = new Map(input.rows.map(row => [row.daemon, row] as const));
  return machineDisplayOrder(input.paired)
    .filter(paired => paired.daemon !== input.here && !replacedPairing(paired, input.paired))
    .map(paired => machineOf(paired, input.paired, byDaemon.get(paired.daemon), input.none.get(paired.daemon)));
}
