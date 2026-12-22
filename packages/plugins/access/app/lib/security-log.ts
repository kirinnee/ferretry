/**
 * THE SECURITY LOG AND THE NEW-DEVICE NOTICE, in the words a person reads.
 *
 * Both surfaces answer one question — "who can reach this machine, and what have they done" — so the
 * words live in one place. A notice that says "A device was paired" while the log under it says
 * something else about the same event is two answers to one question.
 *
 * Nothing here reads a clock, a store or the network: every instant is an argument, so the tests can
 * hold time still and the components decide where "now" comes from.
 */

import { type AuditActor, type AuditOutcome, type AuditView, auditShortId } from '@ferretry/core-gate/contract';
import { viewerTime } from '@ferretry/app';
import type { PairedDevice, PairedDevicesView } from '../../contract/index.ts';
import type { AuditEvent } from '../shell-grants.ts';

/** One record as `GET /v1/audit` answers it (Gate's view omits the stored `format`). */
type AuditRecord = AuditView['records'][number];

/** What a plugin's own kinds are called to a person (the Claude connector's: `packages/plugins/connector`). */
const PLUGIN_AUDIT_EVENT_WORDS: Readonly<Record<string, string>> = {
  'connector.client-registered': 'A Claude connector client registered',
  'connector.grant-approved': 'A Claude connector sign-in was approved',
  'connector.grant-denied': 'A Claude connector sign-in was turned down',
  'connector.grant-revoked': 'A Claude connector grant was ended',
  'connector.refresh-reused': 'A used Claude connector refresh token was presented again, so its grant was ended',
  'connector.tool': 'A Claude connector tool was called',
};

/** Every event the log can hold, as a sentence. Closed over the wire’s own list, so a new kind fails typecheck here. */
export const AUDIT_EVENT_WORDS: Readonly<Record<AuditEvent, string>> = {
  'device.paired': 'A device was paired',
  'device.revoked': 'A device was removed',
  'host.paired': 'A Tail host was paired',
  'host.linked': 'A paired Tail host opened its link',
  'host.revoked': 'A paired Tail host was revoked, and its link ended',
  'device.expired': 'A device’s access expired',
  'worker.registered': 'A worker machine was registered',
  'worker.revoked': 'A worker machine was removed',
  'device.key-rotated': 'A device’s key was replaced',
  'pairing.code-minted': 'A pairing code was made',
  'pairing.code-revoked': 'A pairing code was withdrawn',
  'pairing.refused': 'A pairing attempt was refused',
  'session.opened': 'An agent session was started',
  // A step-up is a passkey ceremony, not a password: "Password confirmation" told a reader the wrong
  // thing had been tried.
  'step-up.succeeded': 'Passkey confirmation passed',
  'step-up.failed': 'Passkey confirmation failed',
  'step-up.skipped': 'A test build skipped the passkey',
  'passkey.registered': 'A passkey was added',
  'terminal.opened': 'A terminal was opened',
  'terminal.closed': 'A finished ferret’s terminals were closed',
  'terminal.input': 'Keystrokes reached a terminal',
  'fleet.configured': 'Agent settings were changed',
  'grants.changed': 'Remote permissions were changed',
  'secrets.used': 'A secret was used',
  'secrets.revealed': 'A value was revealed',
  'accounts.exported': 'An account was exported',
  'secrets.changed': 'A secret was stored or deleted',
  'registry.public.changed': 'Public sharing for a registry was changed',
  'registry.guest.opened': 'A public registry was opened',
  'registry.changed': 'A registry this machine publishes was changed',
  'registry.exported': 'A registry was exported as a signed file',
  'registry.share.minted': 'A registry share code was made',
  'registry.share.ended': 'A registry share code was ended',
  'registry.member.joined': 'A browser joined and can now read shared registries',
  'registry.member.passkey-added': 'A person who reads shared registries added a passkey',
  'registry.member.unlocked': 'A person who reads shared registries unlocked with a passkey',
  'registry.member.join-refused': 'A share code was turned away',
  'registry.member.join-proved': 'A new browser joined a person after one of their passkeys proved it',
  'registry.member.join-proof-refused': "A browser was turned away because it could not prove the person's passkey",
  'registry.member.new-passkey-used': 'A browser joined a person on an invite approved for a new passkey',
  'registry.share.new-passkey-marked': 'An invite was approved to let a person set up a new passkey',
  'registry.share.new-passkey-cleared': 'The approval for a new passkey was taken off an invite',
  'registry.member.revoked': 'A person who reads shared registries was removed',
  'registry.member.key-removed': 'One browser of a person who reads shared registries was removed',
  'registry.member.registry-removed': 'A shared registry was taken away from a person',
  'registry.member.renamed': 'A person who reads shared registries was given a different name',
  'registry.share.cross-member': "A share code made for one person was used by another person's browser",
  'registry.link.minted': 'A download link was made',
  'registry.link.copied': 'A download link was copied',
  'registry.link.ended': 'A download link was turned off',
  'registry.link.moved': 'A download link was moved to another version',
  'registry.link.changed': "A download link's end or limit was changed",
  'registry.link.revived': 'A download link was put back after the link store let it lapse',
  'security.changed': 'A security setting was changed',
  'push.changed': 'Notifications were turned on or off for a device',
  'warden.configured': 'The supervisor was reconfigured',
  'warden.ran': 'The supervisor was run',
  'browser.opened': 'A browser was opened',
  'browser.proxy-tested': 'The browser proxy was tested',
  'worktree.removed': 'A worktree was removed',
  'agent.prompted': 'An agent was given a message',
  'agent.tool': 'An agent drove a terminal or browser',
  'surface.control': 'A person took over or handed back a terminal or browser',
  'input.requested': 'A ferret asked for a value to be typed',
  'input.delivered': 'A value was typed into a terminal or page for a ferret',
  'input.refused': 'A value for a ferret was not typed',
  'input.rebound': 'A page or terminal changed under a request for a value, and the request was redrawn',
  'input.expired': 'A request for a value ran out of time',
  'input.cancelled': 'A request for a value was cancelled',
  'input.hold-ended': 'A terminal that a ferret was kept out of was opened up again',
  'input.hold-revealed': 'A viewer chose to see a terminal a ferret was kept out of',
  'link.opened': 'A link was opened in this computer’s browser',
  'ferret.credential-refused': "A ferret's own session credential was refused",
  'ferret.credential-revoked': "A ferret's session credential was revoked",
  'phone-approval.raised': 'A ferret asked you to approve a sign-in on your phone',
  'phone-approval.refused': 'A sign-in to approve on your phone was refused: "Not me"',
  'phone-approval.settled': 'A sign-in to approve on your phone ended',
};

/** A sentence for any event the log holds: a core kind, a plugin's own kind, or (unknown to this build) its raw name. */
export const auditEventWords = (event: string): string =>
  (AUDIT_EVENT_WORDS as Readonly<Record<string, string>>)[event] ?? PLUGIN_AUDIT_EVENT_WORDS[event] ?? event;

/**
 * The devices whose PAIRING a list of records shows: what the Security panel may mark as seen.
 *
 * Only a successful `device.paired` names a device that was paired, so only those count — a device
 * that merely appears as the actor of some other record has not had its pairing shown to anybody.
 */
export function pairedDevicesShown(records: readonly AuditRecord[]): readonly string[] {
  return records
    .filter(record => record.event === 'device.paired' && record.outcome === 'succeeded')
    .flatMap(record => (record.subject === undefined ? [] : [record.subject]));
}

export const SECURITY_LOG_EMPTY = 'Nothing has happened yet.';

/**
 * Who did it, as a person would say it.
 *
 * A DEVICE'S NAME IS A LABEL SOMEBODY CHOSE, so it is never shown bare: it is marked as a device,
 * quoted, and followed by the short id the device list shows. A phone that paired as "this computer"
 * must not read as the machine itself — the daemon refuses the reserved phrases at redemption, and
 * this is the second wall, for a name that predates that rule or merely resembles one.
 */
export function auditActorWords(actor: AuditActor): string {
  if (actor.kind === 'host') return 'this computer';
  if (actor.kind === 'connector') return 'a remote MCP connector';
  if (actor.kind === 'warden') return 'a supervising agent';
  // Somebody presenting a pairing code from a device that is not paired: only ever on a refusal.
  if (actor.kind === 'anonymous') return 'someone who is not paired';
  // A Tail host paired from ANOTHER machine: named as a host, never as this computer or a device.
  if (actor.kind === 'linked-host') {
    const hostId = actor.deviceId === undefined ? '' : ` (${auditShortId(actor.deviceId)})`;
    return actor.deviceName === undefined ? `a linked host${hostId}` : `linked host “${actor.deviceName}”${hostId}`;
  }
  const id = actor.deviceId === undefined ? '' : ` (${auditShortId(actor.deviceId)})`;
  if (actor.deviceName !== undefined) return `device “${actor.deviceName}”${id}`;
  return actor.deviceId === undefined ? 'a paired device' : `device ${auditShortId(actor.deviceId)}`;
}

/** A paired device as the notice names it: the quoted label beside the short id nobody chose. */
export function deviceLabel(device: PairedDevice): string {
  return `“${device.name}” (${auditShortId(device.id)})`;
}

type DetailValue = string | number | boolean;

/** `reason-given` / `keyId` as quiet lower-case words: "reason given", "key id". */
const tidyWords = (text: string): string =>
  text
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/[-_.]+/gu, ' ')
    .trim()
    .toLowerCase();

const CARRIER_PHRASE: Readonly<Record<string, string>> = {
  direct: 'on the local network',
  relay: 'over the relay',
};

/** What a `scope` / `mode` / `by` value says, where the daemon's own short names are known. */
const SCOPE_PHRASE: Readonly<Record<string, string>> = {
  device: 'for one device',
  project: 'for a project',
  runtime: 'for a runtime',
};
const MODE_PHRASE: Readonly<Record<string, string>> = {
  'process-stop': 'stopped a process',
  permission: 'answered a permission prompt',
  dialog: 'answered a dialog',
  composer: 'typed into a message box',
};
const BY_PHRASE: Readonly<Record<string, string>> = {
  agent: 'done by an agent',
  member: 'done by a person who reads shared registries',
};

const isCapabilityName = (name: string): name is keyof typeof CAPABILITY_WORDS => Object.hasOwn(CAPABILITY_WORDS, name);
const CAPABILITY_WORDS = {
  fleet: 'agent fleet',
  terminal: 'session terminals',
  browser: 'browser',
  filesystem: 'project filesystem',
  warden: 'fleet supervision',
  pairing: 'device pairing',
  secrets: 'secrets',
  sharing: 'sharing',
  device: 'phone screens',
} as const;

/** `fleet.use,terminal.configure` → "agent fleet (use), session terminals (configure)". */
function capabilityPhrase(value: string): string {
  return value
    .split(',')
    .map(entry => entry.trim())
    .filter(entry => entry !== '')
    .map(entry => {
      const [name = '', axis] = entry.split('.');
      const noun = isCapabilityName(name) ? CAPABILITY_WORDS[name] : tidyWords(name);
      return axis === undefined ? noun : `${noun} (${tidyWords(axis)})`;
    })
    .join(', ');
}

/** The ids and counters inside a record: a person cannot read them, and a stranger's id says nothing. */
const INTERNAL_KEY = /(?:Id|Ids|Length|Offset)$|^(?:sequence|subjects|proposal|session|signIn)$/u;

/** One fact as a short phrase, or `null` when there is nothing a person could use. */
function detailPhrase(key: string, value: DetailValue): string | null {
  const text = String(value);
  // The only target a browser-key or registry revocation carries (the row has no subject): kept, under a readable label.
  if (key === 'keyId') return `Browser key ${auditShortId(text)}`;
  if (key === 'registryId') return `Registry ${auditShortId(text)}`;
  if (INTERNAL_KEY.test(key)) return null;
  switch (key) {
    case 'carrier':
    case 'pairedOver':
      return `${key === 'carrier' ? 'reached' : 'paired'} ${CARRIER_PHRASE[text] ?? tidyWords(text)}`;
    case 'count':
      return typeof value === 'number' ? `${String(value)} time${value === 1 ? '' : 's'}` : null;
    case 'repeats':
      return typeof value === 'number' ? `repeated ${String(value)} time${value === 1 ? '' : 's'}` : null;
    case 'action':
      return tidyWords(text);
    case 'scope':
      return SCOPE_PHRASE[text] ?? `for ${tidyWords(text)}`;
    case 'mode':
      return MODE_PHRASE[text] ?? tidyWords(text);
    case 'by':
      return BY_PHRASE[text] ?? `for ${text}`;
    case 'ferret':
      return `for ferret ${text}`;
    case 'reason':
      return `because ${tidyWords(text)}`;
    case 'proof':
      return `proved with a ${tidyWords(text)}`;
    case 'capabilities':
      return capabilityPhrase(text);
    case 'memberLabel':
      return `for “${text}”`;
    case 'clientName':
      return `from “${text}”`;
    case 'keptAllowanceSpent':
      return value === true ? 'the daily allowance for this kind of record ran out' : null;
    default:
      // A key this build has no words for: its own words, tidied — never `key: value`.
      if (typeof value === 'boolean') return value ? tidyWords(key) : `not ${tidyWords(key)}`;
      return `${tidyWords(key)} ${text}`;
  }
}

/**
 * A record's short facts as plain words ("paired over the relay · 3 times · agent fleet (use)"): the
 * carrier, how many times, which action. Sorted by key so the same record always reads the same way; a
 * key this build has no words for is tidied, never printed as `key: value`; empty when there are none.
 */
export function auditDetailWords(record: AuditRecord): string {
  const detail = record.detail ?? {};
  return Object.keys(detail)
    .toSorted()
    .flatMap(key => {
      const value = detail[key];
      const phrase = value === undefined ? null : detailPhrase(key, value);
      return phrase === null || phrase === '' ? [] : [phrase];
    })
    .join(' · ');
}

/** The quiet badge a refused or failed record carries; a record that worked carries none. */
export function auditOutcomeBadge(outcome: AuditOutcome): string | null {
  if (outcome === 'refused') return 'Refused';
  if (outcome === 'failed') return 'Failed';
  return null;
}

/**
 * The warning a damaged log earns. Never optional and never softened: a history with a hole in it
 * that reads as a complete one is worse than no history at all.
 */
export function securityLogGapWarning(unreadable: number): string {
  return unreadable === 1
    ? '1 entry in this log could not be read. The history has gaps.'
    : `${String(unreadable)} entries in this log could not be read. The history has gaps.`;
}

const plural = (count: number, unit: string): string => `${String(count)} ${unit}${count === 1 ? '' : 's'} ago`;

/**
 * How long ago an instant was, in words — "just now", "5 minutes ago", "yesterday", "3 days ago".
 *
 * An instant in the future (a clock on the machine running slightly ahead of this one) reads as "just
 * now" rather than as a negative age. An unreadable instant says so instead of guessing.
 */
export function relativeWords(at: string, nowMs: number): string {
  const instant = Date.parse(at);
  if (!Number.isFinite(instant)) return 'at an unknown time';
  const seconds = Math.max(0, Math.round((nowMs - instant) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 24) return plural(hours, 'hour');
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : plural(days, 'day');
}

/** The exact instant, for a title or a tooltip beside the relative phrase. */
export function absoluteWords(at: string): string {
  return viewerTime(at);
}

/**
 * The devices on the list this browser has not yet seen, newest first.
 *
 * KEYED ON THE SET OF IDS, NOT ON AN INSTANT. An instant compared the daemon's `createdAt` with this
 * browser's clock, so a daemon running behind — or a device paired inside the skew — was never news.
 * Ids are the daemon's own facts: a device is new here exactly when this browser has not seen its id.
 *
 * THIS DEVICE IS NEVER NEWS. The browser reading the list is itself a paired device, and the first
 * thing it would otherwise announce is its own arrival.
 */
export function devicesNotSeen(view: PairedDevicesView, seen: ReadonlySet<string>): readonly PairedDevice[] {
  return view.devices
    .filter(device => device.id !== view.thisDeviceId && !seen.has(device.id))
    .toSorted((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
}

/** How recent a device must be, by the DAEMON's clock, for a first look to announce it anyway. */
const NEW_DEVICE_FIRST_LOOK_MS = 24 * 60 * 60_000;

/**
 * What a browser that has never looked counts as already seen.
 *
 * Everything but the devices paired within {@link NEW_DEVICE_FIRST_LOOK_MS} of the NEWEST one on the
 * list — the daemon's time, never this browser's, so a skewed clock cannot hide a device a stranger
 * paired an hour before this browser first opened. Announcing every device paired before the notice
 * shipped would teach people to dismiss it unread; a recent one is exactly the news.
 */
export function firstLookSeen(view: PairedDevicesView): ReadonlySet<string> {
  const newest = view.devices.reduce((latest, device) => Math.max(latest, Date.parse(device.createdAt) || 0), 0);
  return new Set(
    view.devices
      .filter(device => !(Date.parse(device.createdAt) > newest - NEW_DEVICE_FIRST_LOOK_MS))
      .map(device => device.id),
  );
}

/** Every device now on the list. */
export function allSeen(view: PairedDevicesView | null): ReadonlySet<string> {
  return new Set((view?.devices ?? []).map(device => device.id));
}

const CARRIER_WORDS: Readonly<Record<'direct' | 'relay', string>> = {
  direct: 'on the local network',
  relay: 'over the relay',
};

/**
 * The notice: the quoted label, the short id, the carrier when the daemon kept it, and the daemon's
 * own instant beside the relative phrase — every fact but the name is one nobody who paired chose.
 */
export function newDeviceNoticeText(device: PairedDevice, machine: string, nowMs: number): string {
  const over = device.pairedOver === undefined ? '' : ` ${CARRIER_WORDS[device.pairedOver]}`;
  return `A device calling itself ${deviceLabel(device)} was paired with ${machine}${over} ${relativeWords(device.createdAt, nowMs)} (${absoluteWords(device.createdAt)}).`;
}

export function removedDeviceText(device: PairedDevice, machine: string): string {
  return `${deviceLabel(device)} was removed. It can no longer reach ${machine}.`;
}
