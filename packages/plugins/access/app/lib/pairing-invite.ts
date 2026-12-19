/**
 * ADDING A DEVICE, as sentences and numbers rather than as components.
 *
 * The wording lives here for the reason the grant wording does: the Add-a-device panel, the countdown
 * beside the QR and the refusal a remote browser meets are three places that must not word the same
 * fact three ways. It is pure and total — every function takes the clock as an argument — so a test and
 * a screenshot see the same string, and nothing here can read a credential out of anywhere.
 *
 * WHAT IS DELIBERATELY ABSENT: the code. Nothing in this module stores, caches or logs a pairing code or
 * a pairing URL. The values travel as arguments to a formatter and are dropped; the only thing that
 * holds a live code is the component's own state, for as long as the modal is open.
 */

import { viewerTime } from '@ferretry/app';
import type { CapabilityName } from '@ferretry/core-gate/contract';
import type { CapabilityAxis } from '@ferretry/kernel/contract';
import {
  DEFAULT_DEVICE_FORM,
  type DeviceForm,
  type DeviceGrantsPatch,
  deviceUnlockOn,
  type PairedDevice,
  type PairedDevicesView,
} from '../../contract/index.ts';

import type { DeviceKind } from './device-kind.ts';
import { capabilityLabel, deviceGrantCommand } from './grants.ts';

/**
 * What a reader is told about the two-minute window, once, beside the code.
 *
 * NOT A WARNING, A FACT AND ITS REMEDY. A code that expires while somebody walks to the other room is
 * the ordinary case rather than a failure, and the useful sentence says what to do about it — otherwise
 * a person stares at a dead QR wondering what they did wrong.
 */
export const PAIRING_EXPIRY_NOTE =
  'A code lasts two minutes and works once. When it runs out nothing is broken — ask for another one.';

/** The line beside a code that has already run out, so a stale screen never reads as a live one. */
export const PAIRING_EXPIRED_NOTE = 'This code has expired and can no longer add a device. Ask for another one.';

/** Who the code disclosure can truthfully tell somebody to hand it to. */
export type PairingOfferKind = 'qr' | 'local-only' | 'refusal';

/**
 * What the code actually gives away, said plainly next to it while it is on screen.
 *
 * WORDED TO WHAT THIS OFFER CAN ACTUALLY REACH. The first sentence — the fact being disclosed — never
 * changes, but "show it to the phone you are adding" is a lie beside a `local-only` or `refusal` offer:
 * there is no phone that link works for, and for a `refusal` there is no link at all. Saying so per
 * offer is the same fix `fy pair`'s headline already has (`render.ts:175-178`) applied to this line.
 */
export function pairingCodeDisclosure(offerKind: PairingOfferKind): string {
  const fact = 'Anyone who reads this code within its two minutes can add their device to this machine.';
  switch (offerKind) {
    case 'qr':
      return `${fact} Show it to the phone you are adding and nothing else.`;
    case 'local-only':
      return `${fact} Show it to a browser on this machine and nothing else.`;
    case 'refusal':
      return `${fact} There is no link to hand out, so keep it to yourself.`;
  }
}

/** How the QR is meant to be used, because the in-app scanner is not the intended path on most phones. */
export const PAIRING_SCAN_HINT =
  'Point the phone’s own camera app at this. It opens Ferretry with the code already filled in.';

/** Why the URL is spelled out under the QR, in a form somebody can retype. */
export const PAIRING_TYPE_HINT =
  'Cameras fail. This is the same link, selectable, so it can be typed or sent to the device another way.';

/** The countdown a screen shows, and whether the code is still worth showing at all. */
export interface PairingCountdown {
  readonly expired: boolean;
  /** Whole seconds left, floored, never negative. */
  readonly secondsLeft: number;
  /** `m:ss`, so it reads as a countdown rather than as a number of seconds. */
  readonly label: string;
}

/**
 * How long a minted code has left.
 *
 * FLOOR, NOT ROUND, and the difference matters at the end: rounding shows `0:00` for half a second while
 * the code still works, and a person who reads `0:00` stops trying. `expired` is decided from the same
 * value the label came from, so the two cannot disagree.
 *
 * An unparseable instant reads as EXPIRED. A daemon that answered with something this cannot read has
 * not given a window anybody may rely on, and treating unknown as "plenty of time" would leave a dead
 * code on screen with a confident countdown beside it.
 */
export function pairingCountdown(expiresAt: string, nowMs: number): PairingCountdown {
  const expiresAtMs = Date.parse(expiresAt);
  if (Number.isNaN(expiresAtMs)) return { expired: true, secondsLeft: 0, label: '0:00' };
  const secondsLeft = Math.max(0, Math.floor((expiresAtMs - nowMs) / 1_000));
  const minutes = Math.floor(secondsLeft / 60);
  const seconds = secondsLeft % 60;
  return {
    expired: secondsLeft === 0,
    secondsLeft,
    label: `${String(minutes)}:${String(seconds).padStart(2, '0')}`,
  };
}

/**
 * How often the countdown re-renders.
 *
 * One second, matching what it displays. A faster tick would repaint a label that cannot have changed,
 * and a slower one would show a number that is already wrong.
 */
export const PAIRING_TICK_MS = 1_000;

/** One device row's supporting line: when it was added, and when this daemon last heard from it. */
export function pairedDeviceSummary(device: PairedDevice): string {
  const added = new Date(device.createdAt);
  const seen = new Date(device.lastSeenAt);
  const addedLabel = Number.isNaN(added.getTime()) ? 'an unknown time' : viewerTime(added);
  if (Number.isNaN(seen.getTime()) || device.lastSeenAt === device.createdAt) return `Added ${addedLabel}`;
  return `Added ${addedLabel} · last seen ${viewerTime(seen)}`;
}

/**
 * The devices, in a stable order a person can build a habit around.
 *
 * NEWEST FIRST, because the device somebody just added is the one they are looking for, and ties broken
 * by id so two grants created in the same millisecond do not swap places between renders. A daemon is
 * free to serve them in any order; a list that reshuffles is a list where somebody revokes the wrong row.
 */
export function orderedPairedDevices(view: PairedDevicesView): readonly PairedDevice[] {
  return [...view.devices].sort((left, right) => {
    const difference = Date.parse(right.createdAt) - Date.parse(left.createdAt);
    if (Number.isFinite(difference) && difference !== 0) return difference;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
}

/** Whether this row is the credential the reader is holding right now. */
export function isThisDevice(device: PairedDevice, view: PairedDevicesView): boolean {
  return view.thisDeviceId !== undefined && view.thisDeviceId === device.id;
}

/**
 * What revoking this row will do, said BEFORE the press rather than discovered after it.
 *
 * Revoking the credential you are currently using is a legitimate act — signing this browser out of a
 * machine is exactly how somebody hands a laptop back — so it is offered rather than blocked. What is not
 * acceptable is being surprised by it, so the row says what will happen in the same breath as the button.
 */
export function revokeConsequence(device: PairedDevice, view: PairedDevicesView): string {
  return isThisDevice(device, view)
    ? 'This is the device you are using. Revoking it signs this browser out of this machine immediately.'
    : `Revoking removes ${device.name}’s access to this machine straight away. It can be added again with a new code.`;
}

/**
 * The one sentence that explains an Add-a-device panel a caller may not use.
 *
 * THE DAEMON'S OWN REASON IS PREFERRED, WHOLE. It already names the command a person runs, composed by
 * the layer that knows what this product's client is called, and replacing it with wording invented here
 * would either repeat it or contradict it, so nothing is added to it.
 *
 * The fallback is used when a request failed for a reason that is not a refusal at all — a daemon that
 * could not be reached. It says so rather than implying a permission problem, because sending somebody
 * to hunt for a grant they already have is worse than saying "this did not answer".
 */
export function pairingRefusal(reason: string): string {
  const trimmed = reason.trim();
  const detail = trimmed === '' ? 'This daemon did not say why.' : trimmed;
  return detail;
}

/**
 * The partial patch one toggle sends.
 *
 * `configure` implies `use`, because a device that may change how a capability behaves but not use it
 * is a state the daemon would judge as two widens anyway: turning `configure` on also sends `use: true`,
 * and turning `use` off also sends `configure: false`. Everything else is the single axis touched.
 */
export function deviceGrantPatch(capability: CapabilityName, axis: CapabilityAxis, next: boolean): DeviceGrantsPatch {
  if (axis === 'configure' && next) return { [capability]: { use: true, configure: true } };
  if (axis === 'use' && !next) return { [capability]: { use: false, configure: false } };
  return { [capability]: { [axis]: next } };
}

/** What one toggle on one device row is, decided from the view the daemon served and nothing else. */
export interface DeviceAxisControl {
  readonly checked: boolean;
  /** True when pressing it would widen something this caller may not widen. */
  readonly blocked: boolean;
  /** The sentence beside a blocked toggle: why, and the host command that does it instead. */
  readonly reason: string | null;
}

/**
 * Whether a toggle is offered, or stands as a statement with its remedy.
 *
 * TURNING OFF IS ALWAYS OFFERED — it needs a step-up and nothing else. Turning ON needs the axis in
 * `mayWiden`, and turning `configure` on also turns `use` on, so it needs that too when `use` is off.
 * Reading `mayWiden` rather than restating the daemon's rule is the point: a second copy of the rule
 * is a second thing that can disagree with it, and the disagreement shows up as a control that fails.
 */
export function deviceAxisControl(
  view: PairedDevicesView,
  device: PairedDevice,
  capability: CapabilityName,
  axis: CapabilityAxis,
  clientName = 'fy',
): DeviceAxisControl {
  const checked = device.grants[capability][axis];
  if (checked) return { checked, blocked: false, reason: null };
  const needsUse = axis === 'configure' && !device.grants[capability].use;
  const missing: CapabilityAxis | null = !view.mayWiden[capability][axis]
    ? axis
    : needsUse && !view.mayWiden[capability].use
      ? 'use'
      : null;
  if (missing === null) return { checked, blocked: false, reason: null };
  return {
    checked,
    blocked: true,
    reason: `Only at the machine, or from a device that holds ${capabilityLabel(capability)} ${missing} and can configure pairing: run \`${deviceGrantCommand(capability, missing, clientName)}\`.`,
  };
}

/** The warning a device is shown before narrowing ITSELF: only the machine, or another holder, undoes it. */
export const SELF_NARROW_NOTE =
  'This is the device you are using. Switching something off here can only be switched back on at the machine, or from another device that holds it and can configure pairing.';

/** The two answers to "Phone or laptop?", in the order they are drawn: the common one first. */
export const DEVICE_FORM_CHOICES: readonly { readonly form: DeviceForm; readonly label: string }[] = [
  { form: 'phone', label: 'Phone' },
  { form: 'laptop', label: 'Laptop' },
];

/**
 * What each answer means, in one plain sentence (owner ruling 2026-12-17). Said BESIDE the choice, before the mint: a
 * person who picks without reading has made the decision these sentences are for.
 */
export const DEVICE_FORM_SENTENCE: Readonly<Record<DeviceForm, string>> = {
  phone: 'A phone has no unlock screen: your phone’s own lock is the check.',
  laptop: 'A laptop unlocks with a passkey first: a browser left open has no phone lock to lean on.',
};

/**
 * The choice this screen starts on, from what the MINTING device's browser says about itself.
 *
 * ONLY A PREFILL. The minting device is a guess about the device being added, not evidence of it — the person is
 * about to name it — and the machine never reads the guess: the choice sent is whatever the person left or changed.
 */
export const prefillDeviceForm = (kind: DeviceKind): DeviceForm => (kind === 'mobile' ? 'phone' : 'laptop');

/** What a paired device's unlock switch shows and whether it may be pressed. */
export interface DeviceUnlockControl {
  readonly on: boolean;
  /** The switch is dead for this caller: turning the unlock off is not theirs to do. */
  readonly blocked: boolean;
  /** One sentence under the switch: what it does, or why it is dead. `null` when there is nothing to add. */
  readonly note: string | null;
}

/** What the switch means, said under it whatever its position. */
export const DEVICE_UNLOCK_HINT =
  'On: this device unlocks the machine with a passkey first. Off: its own screen lock is the check.';

/** The sentence a caller who may not turn it off is given instead of a press that would fail. */
export const DEVICE_UNLOCK_AT_MACHINE_NOTE =
  'Turning this off is done at the machine, or on that device with its own passkey.';

/** The sentence beside a switch that will ask for the passkey when it is turned off. */
export const DEVICE_UNLOCK_PASSKEY_NOTE = 'Turning it off asks for your passkey.';

/**
 * The unlock switch of one device, read from the view.
 *
 * TURNING ON IS ALWAYS OFFERED (a narrowing is free). Turning OFF is a loosening: the machine allows it for anyone at
 * the machine, and remotely only for the device itself, with a passkey the carrier asks for. A row for another device,
 * seen remotely, says so rather than offering a press the daemon would refuse. Absent reads ON, as the daemon reads it.
 */
export function deviceUnlockControl(view: PairedDevicesView, device: PairedDevice): DeviceUnlockControl {
  const on = deviceUnlockOn(device);
  if (!on) return { on, blocked: false, note: null };
  if (view.hostLocal) return { on, blocked: false, note: null };
  if (isThisDevice(device, view)) return { on, blocked: false, note: DEVICE_UNLOCK_PASSKEY_NOTE };
  return { on, blocked: true, note: DEVICE_UNLOCK_AT_MACHINE_NOTE };
}

/** What a device is, for the row's supporting line. A record from before the form was kept reads as a laptop. */
export const deviceFormLabel = (device: PairedDevice): string =>
  (device.form ?? DEFAULT_DEVICE_FORM) === 'phone' ? 'Phone' : 'Laptop';
