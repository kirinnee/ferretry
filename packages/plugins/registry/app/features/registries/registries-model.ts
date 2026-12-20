/**
 * What the owner's registry screens say and decide, as pure functions over what the daemon answered.
 *
 * Plain words, short lines, one idea each. Nothing here reads a source or recomputes a review: the
 * daemon answers those, and the app shows them.
 */

import {
  type RegistrySourceState,
  RegistryLabelSchema,
  type OwnedRegistry,
  type OwnedRegistryItem,
  type OwnedSharedItem,
  type QuickAddAnswer,
  type QuickAddUndone,
  type SharedItemPreview,
} from '../../../contract/wire/index.ts';

import { DaemonCallError } from '@ferretry/app';
import { changeRefusalSentence, deviceGrantCommand, grantRefusalNotice, PairedDeviceIdSchema } from '../../shell.ts';
import { plural } from './registry-review-model.ts';
import { sameAsVersionSentence } from './versions-model.ts';

// ── Words ────────────────────────────────────────────────────────────────────────────────────────

export const FROZEN_COPY_NOTE = 'A frozen copy is shared. Later edits stay here until you press Publish update.';

export const PUBLISH_COPY_NOTE = 'This freezes a new version. Copies people already have stay as they are.';

export const EXPORT_NOTE = 'The file is signed by this machine. Anyone you send it to can check that, offline.';

export const REGISTRIES_INTRO =
  'Share a registry with someone by link. They read it; nothing on this machine is theirs to change.';

export const SHARING_OFF_TITLE = 'Sharing is off for this device';

/**
 * The command that turns Sharing on for one device.
 *
 * With this device's own id the owner can paste it as it is. A daemon-issued id is safe to put in a
 * command line; a device NAME is not, so a name is never used. Without a valid id it stays `<device>`.
 */
export const sharingGrantCommand = (deviceId: string | null = null): string => {
  const command = deviceGrantCommand('sharing', 'use');
  return deviceId !== null && PairedDeviceIdSchema.safeParse(deviceId).success
    ? command.replace('<device>', deviceId)
    : command;
};

export const SHARING_OFF_LINES: readonly string[] = [
  'This device may not make or export registries yet.',
  'A device that has Sharing on and may manage devices can turn it on for this one in Settings › Devices.',
  'Or run this on the machine itself:',
];

// ── Refusals ─────────────────────────────────────────────────────────────────────────────────────

export interface OwnerRefusal {
  readonly sentence: string;
  /** The source changed under the preview: the next step is to preview it again. */
  readonly previewAgain: boolean;
  /** This device may not use Sharing at all, so the screen explains that instead of the sentence. */
  readonly sharingOff: boolean;
}

const OWNER_REFUSALS: Readonly<Record<string, string>> = {
  changed_since_preview:
    'This changed since you previewed it. Nothing was added. Preview it again to see what it is now.',
  nothing_to_publish: 'Nothing to publish: the source is the same as the version already in the registry.',
  name_taken: 'You already have a registry with that name. Pick another name.',
  registry_full: 'This registry is full. Withdraw an item or start another registry.',
  registry_unknown: 'That registry is gone. Go back to the list and look again.',
  item_unknown: 'That item is gone from this registry.',
  item_withdrawn: 'That item was withdrawn, so it cannot get a new version.',
  public_unavailable: 'A public registry is not available yet.',
  signing_unavailable: 'This machine cannot sign right now. Restart it and try again.',
  export_too_big: 'This registry is too big to export as one file. Withdraw an item or start another registry.',
  registries_full:
    'You already have as many registries as this machine allows (256). Delete one you do not use, then try again.',
  items_full: 'This machine already keeps as many shared items as it allows. Stop sharing one, then try again.',
  item_listed: 'That is already in this registry.',
  current_changed: 'The item has a newer version than the one you read. Here is what it is now.',
  undo_expired: 'Undo ran out of time, so nothing was changed. Withdraw it from the registry if you want it gone.',
  source_ambiguous:
    'This machine shares that more than once, so it cannot tell which one you mean. Pick a registry below.',
  grant_step_up_required: 'Nothing was changed: the passkey wasn’t confirmed. Try again and confirm it.',
  same_as_version: 'That is a version you already keep. Make it current instead of publishing it again.',
  version_current: 'Make another version current first.',
  version_retired: 'That version is retired. Bring it back first, then make it current.',
  version_unknown: 'That version is not there any more. The list is out of date; look again.',
};

/** The daemon's own sentence names the version and the registries: `Version 2 of x is not one A, B may serve: …`. */
const BEFORE_JOIN_DAEMON = /^Version (\d+) of .+? is not one (.+) may serve:/su;

const KEEP_OR_NEWER = 'Keep the current version, or make a newer one current.';

/**
 * Plain words for a version a registry that was added later may not offer. The names come out of the daemon's
 * sentence (the wire carries nothing else); a sentence that does not read that way says the same without them.
 */
function beforeJoinSentence(message: string): string {
  const found = BEFORE_JOIN_DAEMON.exec(message);
  const version = found?.[1];
  const named = found?.[2];
  if (version === undefined || named === undefined)
    return `A registry that was added later can't offer that version. ${KEEP_OR_NEWER}`;
  const names = named.split(', ');
  const one = names.length === 1;
  const list = one ? named : `${names.slice(0, -1).join(', ')} and ${names.at(-1) as string}`;
  return `${list} ${one ? 'was' : 'were'} added after version ${version}, so ${one ? 'it' : 'they'} can't offer version ${version}. ${KEEP_OR_NEWER}`;
}

export function ownerRefusal(error: unknown): OwnerRefusal {
  if (
    grantRefusalNotice(error) !== null &&
    !(error instanceof DaemonCallError && error.code === 'grant_step_up_required')
  )
    return { sentence: SHARING_OFF_TITLE, previewAgain: false, sharingOff: true };
  const code = error instanceof DaemonCallError ? error.code : undefined;
  const known =
    code === 'version_before_join' && error instanceof DaemonCallError
      ? beforeJoinSentence(error.message)
      : code === undefined
        ? undefined
        : OWNER_REFUSALS[code];
  return {
    sentence: known ?? changeRefusalSentence(error),
    previewAgain: code === 'changed_since_preview' || code === 'current_changed',
    sharingOff: false,
  };
}

// ── Registries and items ───────────────────────────────────────────────────────────────────────────

const live = (registry: OwnedRegistry): readonly OwnedRegistryItem[] =>
  registry.items.filter(item => item.withdrawnAt === undefined);

/** "3 items · revision 4" */
export function registrySummary(registry: OwnedRegistry): string {
  return `${plural(live(registry).length, 'item')} · revision ${registry.revision}`;
}

export function latestVersion(item: OwnedRegistryItem): number {
  return item.versions.at(-1)?.version ?? 1;
}

export interface ItemState {
  readonly label: string;
  readonly detail: string | null;
  readonly tone: 'ok' | 'caution' | 'muted';
  /** "Source changed — Publish update" is offered. */
  readonly canPublish: boolean;
}

const STATE_WORDS: Readonly<Record<RegistrySourceState, Omit<ItemState, 'detail'>>> = {
  unchanged: { label: 'Up to date', tone: 'ok', canPublish: false },
  changed: { label: 'Source changed', tone: 'caution', canPublish: true },
  unavailable: { label: 'Source not found', tone: 'caution', canPublish: false },
  withdrawn: { label: 'Withdrawn', tone: 'muted', canPublish: false },
};

/** How one item reads. A withdrawn item is withdrawn whatever the source says; no state yet says nothing. */
export function itemState(item: OwnedRegistryItem): ItemState | null {
  const state: RegistrySourceState | undefined = item.withdrawnAt === undefined ? item.sourceState : 'withdrawn';
  if (state === undefined) return null;
  return { ...STATE_WORDS[state], detail: state === 'unavailable' ? (item.sourceNote ?? null) : null };
}

/** `Team skills` → `Team-skills.registry.json`. Letters and digits of any language stay; the rest becomes `-`. */
export function exportFileName(registryName: string): string {
  const stem = registryName
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^[-.]+|[-.]+$/gu, '');
  return `${stem === '' ? 'registry' : stem}.registry.json`;
}

// ── Choosing where to add ────────────────────────────────────────────────────────────────────────

export type RegistryChoice =
  | { readonly kind: 'existing'; readonly registryId: string }
  | { readonly kind: 'new'; readonly name: string };

/** Why this choice cannot go on, in words, or `null` when it can. */
export function choiceProblem(choice: RegistryChoice | null, registries: readonly OwnedRegistry[]): string | null {
  if (choice === null) return 'Pick a registry, or name a new one.';
  if (choice.kind === 'existing')
    return registries.some(registry => registry.id === choice.registryId)
      ? null
      : 'That registry is gone. Pick another.';
  if (choice.name.trim() === '') return 'Give the new registry a name.';
  const label = RegistryLabelSchema.safeParse(choice.name.trim());
  if (!label.success) return 'Use a shorter name with no line breaks or hidden characters.';
  const taken = registries.some(registry => registry.name.toLowerCase() === choice.name.trim().toLowerCase());
  return taken ? 'You already have a registry with that name. Pick it above, or use another name.' : null;
}

/**
 * Where the preview is read. A preview freezes nothing and does not depend on the registry, so a new
 * registry previews against any existing one and is only made when the person presses Add. The first
 * ever registry has nothing to preview against, so it is made first.
 */
export type PreviewPlan =
  | { readonly kind: 'use'; readonly registryId: string }
  | { readonly kind: 'make-first'; readonly name: string };

export function previewPlan(choice: RegistryChoice, registries: readonly OwnedRegistry[]): PreviewPlan {
  if (choice.kind === 'existing') return { kind: 'use', registryId: choice.registryId };
  const first = registries[0];
  return first === undefined ? { kind: 'make-first', name: choice.name.trim() } : { kind: 'use', registryId: first.id };
}

/** The label on the button that reads the source. */
export function previewButtonLabel(plan: PreviewPlan): string {
  return plan.kind === 'make-first' ? 'Make the registry and preview' : 'Preview';
}

/** What Add may do, from the preview in hand. Add is bound to exactly that preview's digest. */
export function addState(
  preview: SharedItemPreview | null,
  busy: boolean,
  canMakeCurrent = false,
): { enabled: boolean; reason: string | null } {
  if (preview === null) return { enabled: false, reason: 'Preview it first, so you can read what will be shared.' };
  if (preview.sameAsVersion !== undefined)
    return {
      enabled: false,
      reason: canMakeCurrent
        ? sameAsVersionSentence(preview.sameAsVersion)
        : `This is the same as version ${preview.sameAsVersion}. There is nothing new to publish.`,
    };
  return { enabled: !busy, reason: null };
}

// ── The default registry, and one-tap Add ─────────────────────────────────────────────────────────

/** How long the Added toast waits for an Undo. The daemon keeps the token longer (60 s), so a slow link still lands. */
export const ADDED_TOAST_MS = 10_000;

/** How long the plain toasts ("Already in …", what Undo did) stay. */
export const NOTE_TOAST_MS = 4_000;

/** "default" on the registry one tap adds to; the others say nothing. */
export const roleLabel = (registry: OwnedRegistry, defaultRegistryId?: string): string | null =>
  registry.role === 'default' || registry.id === defaultRegistryId ? 'default' : null;

/** The registry one tap adds to, if this machine has made one. */
export const defaultRegistryOf = (
  registries: readonly OwnedRegistry[],
  defaultRegistryId: string | undefined,
): OwnedRegistry | undefined =>
  registries.find(registry => registry.id === defaultRegistryId) ??
  registries.find(registry => registry.role === 'default');

/**
 * The name the machine gives the default registry the first time one tap makes it ("kirin-box's skills"). The
 * daemon has the final say; this is what the app says will happen, and the name it offers in the sheet.
 */
export function defaultRegistryName(machineName: string | undefined): string {
  const label = [...(machineName?.trim() ?? '')].slice(0, 71).join('');
  return label === '' ? 'My skills' : `${label}’s skills`;
}

/** What the one-tap Publish item says it does. Never claims a registry the machine has not made yet. */
export function publishDestination(
  defaultRegistry: OwnedRegistry | undefined,
  machineName: string | undefined,
): string {
  return defaultRegistry === undefined
    ? `Publish in a new registry, ${defaultRegistryName(machineName)}`
    : `Publish in ${defaultRegistry.name}`;
}

/** What a tap did, as the row shows it. Nothing here decides: the daemon already did. */
export type QuickAddOutcome =
  | { readonly kind: 'added'; readonly registryName: string; readonly token: string }
  | { readonly kind: 'already'; readonly registryName: string }
  | { readonly kind: 'review'; readonly preview: SharedItemPreview | undefined; readonly reasons: readonly string[] };

/** Turns the answer into row state. `registries` names a registry the answer only gave an id for. */
export function quickAddOutcome(answer: QuickAddAnswer, registries: readonly OwnedRegistry[]): QuickAddOutcome {
  if (answer.outcome === 'added')
    return { kind: 'added', registryName: answer.registry.name, token: answer.undo.token };
  if (answer.outcome === 'already')
    return {
      kind: 'already',
      registryName: registries.find(registry => registry.id === answer.registryId)?.name ?? 'your default registry',
    };
  return { kind: 'review', preview: answer.preview, reasons: answer.reasons };
}

const REVIEW_REASONS: Readonly<Record<string, string>> = {
  warnings: 'It has something to read first.',
  problems: 'Some files were left out, so read what is shared first.',
  'needs-summary': 'It needs a one-line summary before it can be shared.',
};

/** Why one tap stopped and opened the review, in one sentence. */
export const reviewSentence = (reasons: readonly string[]): string =>
  reasons
    .map(reason => REVIEW_REASONS[reason])
    .filter((sentence): sentence is string => sentence !== undefined)
    .join(' ');

export const addedSentence = (registryName: string): string => `Published in ${registryName}`;
export const alreadySentence = (registryName: string): string => `Already in ${registryName}`;

/** What Undo did. A retraction left no trace; a withdrawal is the ordinary one, which a member may have seen. */
export const undoneSentence = (undone: QuickAddUndone, registryName: string): string =>
  undone.mode === 'retracted'
    ? `Taken back. It was never in ${registryName} for anyone.`
    : `Withdrawn from ${registryName}. Someone may have seen it, so it shows as withdrawn.`;

/** The registries that still list the item live, which are not where it could go next. */
export const listedLive = (item: OwnedSharedItem): readonly string[] =>
  item.registries.filter(entry => entry.state === 'live').map(entry => entry.registryId);
