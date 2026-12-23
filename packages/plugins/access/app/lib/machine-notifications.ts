/**
 * ONE ROW PER MACHINE: the model behind the Notifications switch and the "notifications are off" banner.
 *
 * A Web Push subscription is enrolled WITH one daemon, so "are notifications on?" has a separate answer for
 * every machine. That answer is read from the machine itself (its own device list), never guessed from a
 * local switch: a machine whose list is empty has nobody to push to, and a push there goes nowhere — which is
 * the silent failure this model exists to name.
 *
 * Pure and total: facts in, rows out. Copied from today's PWA `lib/machine-notifications.ts`.
 */
import type { PushDeviceView } from '../../contract/index.ts';
import { isRefusedRead } from './read-refusal.ts';

/** What one machine's push device list said, or why it said nothing. */
export type MachinePushReading =
  | { readonly kind: 'devices'; readonly devices: readonly PushDeviceView[] }
  /** `refused`: the machine answered and does not let this device read it (as against not answering at all). */
  | { readonly kind: 'offline'; readonly refused?: true }
  | { readonly kind: 'needs-update' };

/** A daemon that predates push answers the push routes with one of these: "no such route". */
const MISSING_ROUTE_STATUSES: ReadonlySet<number> = new Set([404, 405, 501]);

const statusOf = (error: unknown): number | undefined =>
  typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
    ? error.status
    : undefined;

/** A failed device-list read as a reading: a missing route is an old daemon; anything else, an absent one. */
export const readingFromFailure = (error: unknown): MachinePushReading => {
  const status = statusOf(error);
  if (status !== undefined && MISSING_ROUTE_STATUSES.has(status)) return { kind: 'needs-update' };
  return isRefusedRead(error) ? { kind: 'offline', refused: true } : { kind: 'offline' };
};

export type MachineNotificationStatus = 'checking' | 'on' | 'off' | 'offline' | 'needs-update';

export const MACHINE_STATUS_TEXT: Readonly<Record<MachineNotificationStatus, string>> = {
  checking: 'Checking…',
  on: 'On · this device',
  off: 'Off',
  offline: 'Machine offline',
  'needs-update': 'Needs an update',
};

/** Everything known about one machine, gathered by the caller. */
export interface MachineNotificationFact {
  readonly daemonId: string;
  readonly label: string;
  /** `null` while the first read is still in flight. */
  readonly reading: MachinePushReading | null;
  /** The device id THIS browser answers to for this machine, if it has enrolled. */
  readonly thisDeviceId: string | null;
  /** The reader's local mute for this machine. */
  readonly muted: boolean;
}

export interface MachineNotificationRow {
  readonly daemonId: string;
  readonly label: string;
  readonly status: MachineNotificationStatus;
  readonly statusText: string;
  /** Enrolled devices across EVERY browser, or `null` when the machine could not be asked. */
  readonly enrolledDevices: number | null;
  /** The mute folded into the row: `true` means this browser shows this machine's notifications. */
  readonly shown: boolean;
}

const rowStatus = (fact: MachineNotificationFact): MachineNotificationStatus => {
  const { reading } = fact;
  if (reading === null) return 'checking';
  if (reading.kind !== 'devices') return reading.kind;
  const here = fact.thisDeviceId !== null && reading.devices.some(device => device.id === fact.thisDeviceId);
  return here ? 'on' : 'off';
};

/** Every machine, in the order given. */
export const machineNotificationRows = (facts: readonly MachineNotificationFact[]): readonly MachineNotificationRow[] =>
  facts.map(fact => {
    const status = rowStatus(fact);
    return {
      daemonId: fact.daemonId,
      label: fact.label,
      status,
      statusText: MACHINE_STATUS_TEXT[status],
      enrolledDevices: fact.reading?.kind === 'devices' ? fact.reading.devices.length : null,
      shown: !fact.muted,
    };
  });

/** "Turn on for all machines" reaches only a machine that is answering and is off here. */
export const turnOnAllTargets = (rows: readonly MachineNotificationRow[]): readonly MachineNotificationRow[] =>
  rows.filter(row => row.status === 'off');

/** Machines that answered and have NO enrolled device on any browser: a push there reaches nobody. */
export const machinesOffEverywhere = (rows: readonly MachineNotificationRow[]): readonly MachineNotificationRow[] =>
  rows.filter(row => row.enrolledDevices === 0);

export const offEverywhereSentence = (label: string): string =>
  `Notifications are off for ${label} on every device — turn them on`;
