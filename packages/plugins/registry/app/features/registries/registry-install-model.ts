/**
 * Installing from a registry file: what the person picks, what must be true before Install lights up,
 * and what each refusal says. Pure functions over what the file and the installing machine answered.
 *
 * THE MACHINE ANSWERS THE REVIEW AND THE APP SHOWS IT. The signature check here runs before anything
 * is shown, and this machine's daemon runs it again before it writes anything.
 */

import {
  type RegistryInstall,
  type RegistryInstallTarget,
  type RegistryInstallPreview,
  type RegistryInstallPreviewRequest,
  type RegistryInstallRequest,
  type RegistrySecretBindings,
  AGE_UNKNOWN,
  ageWords,
  isBrandNew,
  opensWords,
  stillWaiting,
  type InstallHarness,
  installHarnessFacts,
  installHarnessOfKey,
  installHarnesses,
  readSharedRegistryFile,
  SHARED_REGISTRY_FILE_MAX_BYTES,
  type SharedRegistryFile,
  type SharedRegistryManifest,
  type SharedRegistryManifestEntry,
} from '../../../contract/wire/index.ts';
import { DaemonCallError } from '@ferretry/app';
import type { RelayCrypto } from '@ferretry/app';
import { type RegistryVerificationRefusal, verifySharedRegistryFile } from '../../lib/registry-signature.ts';
import { changeRefusalSentence } from '../../shell.ts';
import { isSignInSecretName, type SecretList } from '../../lib/secrets.ts';
import { plural } from './registry-review-model.ts';

// ── Words ────────────────────────────────────────────────────────────────────────────────────────

export const INSTALL_BUTTON = 'Install · confirm with passkey';
export const NO_AUTO_UPDATE = 'It will not update by itself. You will be asked, with a diff.';
export const FIRST_INSTALL_NOTE = 'First install from this publisher. Check the fingerprint with them if this matters.';
export const LEAVE_UNBOUND = 'Leave unbound';
export const CHOOSE_PLACEHOLDER = 'Choose…';
export const FILE_LIMIT_NOTE = 'Up to 32 MB.';
export const DOWNLOAD_NOW_BUTTON = 'Download now';
export const WAIT_NOTE =
  'A public item under 3 days old waits. Download now skips the wait and asks the same confirm as an install.';
export const EXPIRY_NOTE = 'This preview lasts 10 minutes. After that, preview it again.';

// ── Opening a file ───────────────────────────────────────────────────────────────────────────────

/** The sentence for a file over the size bound, or `null`. Checked on `File.size`, before reading a byte. */
export function fileSizeProblem(size: number): string | null {
  return size > SHARED_REGISTRY_FILE_MAX_BYTES ? 'This file is larger than 32 MB, so it was not read.' : null;
}

const VERIFICATION_SENTENCES: Readonly<Record<RegistryVerificationRefusal, string>> = {
  signature_invalid: 'This file was not signed by the machine it names, so it was not opened. Nothing was installed.',
  item_mismatch:
    'An item in this file is not the one its signed list describes, so it was not opened. Nothing was installed.',
  not_canonical: 'An item in this file cannot be checked, so it was not opened. Nothing was installed.',
  manifest_invalid: 'The signed list in this file is not valid, so it was not opened. Nothing was installed.',
  link_mismatch: 'This file is not the link it says it is, so it was not opened. Nothing was installed.',
  link_stale: 'This link has ended, so it was not opened. Nothing was installed.',
};

export interface OpenedRegistryFile {
  readonly file: SharedRegistryFile;
  readonly manifest: SharedRegistryManifest;
}

export type OpenResult =
  | { readonly ok: true; readonly opened: OpenedRegistryFile }
  | { readonly ok: false; readonly sentence: string };

/** Reads the text, then checks the signature and every item it carries. Nothing is shown before both pass. */
export async function openRegistryFile(text: string, crypto: RelayCrypto): Promise<OpenResult> {
  const read = readSharedRegistryFile(text);
  if (!read.ok) return { ok: false, sentence: read.reason };
  const verified = await verifySharedRegistryFile(crypto, read.file);
  if (!verified.ok) return { ok: false, sentence: VERIFICATION_SENTENCES[verified.refusal] };
  return { ok: true, opened: { file: read.file, manifest: verified.value } };
}

// ── Items in the file ────────────────────────────────────────────────────────────────────────────

export interface FileItemRow {
  readonly entry: SharedRegistryManifestEntry;
  /** Why it cannot be picked, or `null`. */
  readonly unavailable: string | null;
}

/** Every item the signed list names. One the file does not carry is listed but cannot be picked. */
export function fileItemRows(opened: OpenedRegistryFile): readonly FileItemRow[] {
  const carried = new Set(opened.file.items.map(item => item.itemId));
  return opened.manifest.items.map(entry => ({
    entry,
    unavailable: carried.has(entry.itemId) ? null : 'This file does not carry this item.',
  }));
}

/** How many items the publisher took out, or `null` when none. They are not listed: they cannot be installed. */
export function withdrawnNote(opened: OpenedRegistryFile): string | null {
  const count = opened.manifest.withdrawn.length;
  return count === 0 ? null : `${plural(count, 'item')} withdrawn by the publisher, so not listed.`;
}

export const PREVIEW_DISAGREES =
  'This machine reads this file as coming from somewhere other than the file says, so it was not opened. Nothing was installed.';

/**
 * `null` when the machine's review names the same publisher, registry AND item the verified file does
 * (the item chosen from its signed list: id, kind, name, version and digest); else the sentence to
 * show instead.
 */
export function previewDisagreement(
  opened: OpenedRegistryFile,
  itemId: string,
  preview: RegistryInstallPreview,
): string | null {
  const { manifest } = opened;
  const { provenance, publisher } = preview;
  const entry = manifest.items.find(candidate => candidate.itemId === itemId);
  const agrees =
    provenance.source === 'registry' &&
    publisher !== undefined &&
    entry !== undefined &&
    provenance.publisher === manifest.publisher &&
    publisher.daemonId === manifest.publisher &&
    provenance.publisherName === manifest.publisherName &&
    publisher.name === manifest.publisherName &&
    provenance.registryId === manifest.registryId &&
    provenance.registryName === manifest.name &&
    provenance.itemId === entry.itemId &&
    provenance.kind === entry.kind &&
    provenance.name === entry.name &&
    provenance.version === entry.version &&
    provenance.digest === entry.digest;
  return agrees ? null : PREVIEW_DISAGREES;
}

export function fileSummary(opened: OpenedRegistryFile): string {
  const { manifest } = opened;
  return `${manifest.name} · ${plural(manifest.items.length, 'item')}`;
}

// ── Where it lands ───────────────────────────────────────────────────────────────────────────────

export interface TargetOptions {
  readonly projectAllowed?: boolean;
  readonly runtimeAllowed?: boolean;
  readonly machine?: boolean;
  readonly machineOnly?: boolean;
  readonly projects: readonly { readonly root: string; readonly label: string }[];
  /** Each runtime with the profiles it launches with, and the harness PLUGIN KEY it runs when the machine said (`claude-code`). */
  readonly runtimes: readonly {
    readonly runtime: string;
    readonly profiles: readonly string[];
    readonly harness?: string;
  }[];
}

/**
 * The agents a project install can be for: the harnesses the machine's runtimes run (by exact plugin key, in the table's
 * order), plus `keep` (the one already chosen). A machine that cannot say what is installed (none read, or a runtime that
 * did not say) offers every harness rather than none; one that read its runtimes offers only what they run, which is none
 * when none runs a harness Registries can install into.
 */
export function harnessChoices(
  runtimes: readonly { readonly harness?: string }[],
  keep?: InstallHarness,
): readonly InstallHarness[] {
  if (runtimes.length === 0 || runtimes.some(runtime => runtime.harness === undefined)) return installHarnesses();
  const running = new Set(runtimes.flatMap(runtime => installHarnessOfKey(runtime.harness ?? '') ?? []));
  return installHarnesses().filter(word => running.has(word) || word === keep);
}

export type TargetPick = RegistryInstallTarget;

/** What the person has chosen so far. Every field may still be missing. */
export interface TargetDraft {
  readonly scope?: RegistryInstallTarget['scope'];
  readonly projectRoot?: string;
  readonly harness?: InstallHarness;
  readonly runtime?: string;
  readonly profile?: string;
}

export function targetProblem(draft: TargetDraft | null, options: TargetOptions): string | null {
  if (draft === null || draft.scope === undefined) return 'Pick where to install it.';
  if (options.machineOnly === true && draft.scope !== 'machine') return 'A code plugin needs this whole machine.';
  if (draft.scope === 'machine') return options.machine === true ? null : 'This item needs a project or runtime.';
  if (draft.scope === 'project') {
    if (!options.projects.some(project => project.root === draft.projectRoot)) return 'Pick a project.';
    return draft.harness === undefined ? 'Pick Claude or Codex for this project.' : null;
  }
  const runtime = options.runtimes.find(candidate => candidate.runtime === draft.runtime);
  if (runtime === undefined) return 'Pick a runtime.';
  return draft.profile !== undefined && runtime.profiles.includes(draft.profile) ? null : 'Pick a profile.';
}

/** The wire target for a draft that passed {@link targetProblem}, else `null`. */
export function toTarget(draft: TargetDraft): TargetPick | null {
  if (draft.scope === 'machine') return { scope: 'machine' };
  if (draft.scope === 'project')
    return draft.projectRoot === undefined || draft.harness === undefined
      ? null
      : { scope: 'project', projectRoot: draft.projectRoot, harness: draft.harness };
  if (draft.scope === 'runtime')
    return draft.runtime === undefined || draft.profile === undefined
      ? null
      : { scope: 'runtime', runtime: draft.runtime, profile: draft.profile };
  return null;
}

/** The request the preview route takes, or `null` when the file does not carry that item. */
export function previewRequest(
  opened: OpenedRegistryFile,
  itemId: string,
  target: TargetPick,
  allowOlder: boolean,
): RegistryInstallPreviewRequest | null {
  const item = opened.file.items.find(candidate => candidate.itemId === itemId);
  if (item === undefined) return null;
  return {
    signedManifest: opened.file.signedManifest,
    item,
    target,
    ...(allowOlder ? { allowOlder: true as const } : {}),
  };
}

// ── The secrets ──────────────────────────────────────────────────────────────────────────────────

/** `undefined`: nothing chosen yet. `null`: "Leave unbound", chosen. A string: one of this machine's own secrets. */
export type BindingPicks = Readonly<Record<string, string | null | undefined>>;

/** The names this machine can offer: its own secrets, never a sign-in token. Empty when its list could not be read. */
export function bindableSecretNames(list: SecretList | null): readonly string[] {
  if (list === null || list.health !== 'ready') return [];
  return list.secrets
    .map(secret => secret.name)
    .filter(name => !isSignInSecretName(name))
    .toSorted((left, right) => left.localeCompare(right));
}

/** The placeholders still waiting for an explicit choice. */
export function unchosenPlaceholders(preview: RegistryInstallPreview, picks: BindingPicks): readonly string[] {
  return preview.secrets.map(secret => secret.placeholder).filter(placeholder => picks[placeholder] === undefined);
}

export function pickBinding(picks: BindingPicks, placeholder: string, choice: string | null): BindingPicks {
  return { ...picks, [placeholder]: choice };
}

export function unpickBinding(picks: BindingPicks, placeholder: string): BindingPicks {
  const { [placeholder]: _dropped, ...rest } = picks;
  return rest;
}

/** What shows under a pick. Nothing before a choice: no default is ever assumed. */
export function bindingNote(choice: string | null | undefined): string | null {
  if (choice === undefined) return null;
  return choice === null
    ? 'Left unbound. The program runs without it unless its own environment already has it.'
    : `This program will receive your secret ${choice}.`;
}

/** The hint beside a placeholder, only when the daemon said whether this machine holds a secret by that name. */
export function heldHint(held: boolean | undefined): string | null {
  if (held === undefined) return null;
  return held ? 'You have a secret with this name. It is not used unless you pick it.' : null;
}

export interface InstallState {
  readonly enabled: boolean;
  /** Why it is disabled, in words next to the button. */
  readonly reason: string | null;
}

export function installState(preview: RegistryInstallPreview | null, picks: BindingPicks, busy: boolean): InstallState {
  if (preview === null) return { enabled: false, reason: 'Read the review first.' };
  const waiting = unchosenPlaceholders(preview, picks);
  if (waiting.length > 0)
    return {
      enabled: false,
      reason: `Choose a secret, or Leave unbound, for ${waiting.join(', ')}.`,
    };
  return { enabled: !busy, reason: null };
}

/**
 * The apply request, or `null` while any placeholder lacks a choice. `beforeWait` is the person pressing Download now
 * on an item that still waits: it is only sent while the preview says the item waits.
 */
export function installRequest(
  preview: RegistryInstallPreview,
  picks: BindingPicks,
  beforeWait = false,
): RegistryInstallRequest | null {
  if (unchosenPlaceholders(preview, picks).length > 0) return null;
  const secretBindings: RegistrySecretBindings = Object.fromEntries(
    preview.secrets.map(secret => [secret.placeholder, picks[secret.placeholder] ?? null]),
  );
  return {
    previewId: preview.previewId,
    secretBindings,
    ...(beforeWait && preview.waitsUntil !== undefined ? { installBeforeWait: true as const } : {}),
  };
}

/**
 * "Published 2 days ago", and whether it is under 3 days (the line turns yellow). With no trusted date it says
 * "Age unknown", yellow when the item waits as if it were new.
 */
export function ageLine(
  preview: RegistryInstallPreview,
  now: number,
): { readonly text: string; readonly fresh: boolean } {
  return preview.publishedAt === undefined
    ? { text: AGE_UNKNOWN, fresh: preview.waitsUntil !== undefined }
    : { text: ageWords(preview.publishedAt, now), fresh: isBrandNew(preview.publishedAt, now) };
}

/** What the install button says while a public item waits: when it opens. `null` when nothing waits. */
export function waitLine(preview: RegistryInstallPreview, now: number): string | null {
  return stillWaiting(preview.waitsUntil, now) && preview.waitsUntil !== undefined
    ? opensWords(preview.waitsUntil, now)
    : null;
}

// ── Refusals ─────────────────────────────────────────────────────────────────────────────────────

export interface InstallRefusal {
  readonly sentence: string;
  /** The preview is gone or stale: offer "Preview again". */
  readonly previewAgain: boolean;
  /** The version is older than the one installed: offer "Install the older version anyway". */
  readonly olderOffered: boolean;
  /** Files of this install were edited here: offer Keep my edits or Replace my edits. */
  readonly editedOffered: boolean;
}

const INSTALL_REFUSALS: Readonly<Record<string, string>> = {
  registry_signature_invalid: 'This registry was not signed by the machine it names. Nothing was installed.',
  registry_item_mismatch: 'This item is not the version the signed list describes. Nothing was installed.',
  registry_publisher_changed:
    'You installed from this registry before, from a different machine. This file says it is the same registry. Nothing was installed. Ask the publisher which machine is right.',
  registry_revision_older:
    'You have already seen a newer copy of this registry. This file is older. Nothing was installed.',
  registry_downgrade: 'This is an older version than the one you have. Nothing was installed.',
  registry_item_invalid: 'This item breaks a safety rule, so it cannot be installed.',
  registry_not_installable: 'This item cannot be installed here.',
  registry_target_unknown: 'This machine does not know that project, runtime or profile. Pick another place.',
  registry_preview_unknown: 'That preview is gone. Nothing was installed. Preview it again.',
  registry_preview_expired: 'That preview ran out after 10 minutes. Nothing was installed. Preview it again.',
  registry_bindings_invalid: 'The secrets you chose do not fit this item. Nothing was installed.',
  registry_install_conflict:
    'Something is already where this would go, and this install did not put it there. Or it was edited here since. Nothing was changed.',
  registry_install_edited: 'This install was edited here, so it was not updated.',
  registry_install_unknown: 'That install is already gone.',
  registry_waiting:
    'This public item is under 3 days old, so it waits. Nothing was installed. Choose Download now to get it sooner.',
  registry_item_withdrawn: 'The publisher withdrew this item, so it cannot be installed again.',
  registry_publisher_blocked: 'You blocked code plugins from this publisher. Unblock it first. Nothing was installed.',
  grant_step_up_required:
    'Nothing was installed: the passkey wasn’t confirmed. Press Install and confirm again. Each install needs its own passkey.',
};

/** Codes whose own message names the specific reason, so it follows the general sentence. */
const WITH_REASON = new Set([
  'registry_item_invalid',
  'registry_not_installable',
  'registry_target_unknown',
  'registry_bindings_invalid',
  'registry_install_conflict',
  'registry_install_edited',
]);

/** The machine itself could not be reached, and nothing was written there: the person is told what to do. */
const MACHINE_OFFLINE = 'Your machine is offline. Connect it, then install.';
/** The connection dropped while an install was being made: it may have landed, so nothing says to do it again. */
const INSTALL_RESULT_UNKNOWN =
  'The connection dropped. It may already be installed: check Installed before you try again.';

/**
 * What a refused or failed install call means to the screen. A lost connection reads "offline" only when it surely cost
 * nothing: a READ (`reading`: the review, the preview, opening an item) or a call proved never to have left (`unsent`).
 * After the confirm press the call may have landed, so the sentence stays the unknown-result one and never says to install again.
 */
export function installRefusal(error: unknown, reading = false): InstallRefusal {
  if (error instanceof DaemonCallError && error.carrier === true && (reading || error.delivery === 'unsent'))
    return { sentence: MACHINE_OFFLINE, previewAgain: false, olderOffered: false, editedOffered: false };
  if (error instanceof DaemonCallError && error.carrier === true)
    return { sentence: INSTALL_RESULT_UNKNOWN, previewAgain: false, olderOffered: false, editedOffered: false };
  const code = error instanceof DaemonCallError ? error.code : undefined;
  const known = code === undefined ? undefined : INSTALL_REFUSALS[code];
  const reason =
    error instanceof DaemonCallError && code !== undefined && WITH_REASON.has(code) ? error.message.trim() : '';
  return {
    sentence: known === undefined ? changeRefusalSentence(error) : reason === '' ? known : `${known} ${reason}`,
    previewAgain: code === 'registry_preview_unknown' || code === 'registry_preview_expired',
    olderOffered: code === 'registry_downgrade',
    editedOffered: code === 'registry_install_edited',
  };
}

// ── What is installed ────────────────────────────────────────────────────────────────────────────

/** The installs that wrote this skill or server by name. A row shows each one it matches. */
export function installsFor(
  installs: readonly RegistryInstall[],
  kind: 'skill' | 'mcp',
  name: string,
): readonly RegistryInstall[] {
  return installs.filter(install => install.provenance.kind === kind && install.provenance.name === name);
}

/** Where one skill row's copy lives, as Skills' `skills.row` slot names it. */
export interface SkillLocation {
  /** Absolute path of the copy's SKILL.md. */
  readonly path: string;
  /** 'project', 'user' (the harness home's own folder) or 'ferretry' (a skill item a runtime's profile layers). */
  readonly scope: string;
  /** The runtimes this copy is read by. */
  readonly runtimes: readonly string[];
}

/** An absolute path without `//`, `/./` or a trailing slash, so a root spelled either way names one folder. */
const flatPath = (path: string): string =>
  path
    .split('/')
    .filter(part => part !== '' && part !== '.')
    .join('/');

/**
 * Whether `install` wrote THE copy at `location`, not merely a skill of the same name. A project install wrote
 * `<root>/.claude/skills/<name>/` (Claude) or `<root>/.agents/skills/<name>/` (Codex), so only the project row whose
 * SKILL.md is in that folder is its copy; a runtime install is a skill item the runtime's profile layers, which
 * Skills lists as `ferretry` for the runtimes that read it. A `user` folder is somebody's own and never an install's.
 */
export function installIsAt(install: RegistryInstall, location: SkillLocation): boolean {
  const { target } = install;
  if (target.scope === 'machine') return false;
  if (target.scope === 'runtime') return location.scope === 'ferretry' && location.runtimes.includes(target.runtime);
  const folder = installHarnessFacts(target.harness).projectFolder;
  return (
    location.scope === 'project' &&
    flatPath(location.path) === flatPath(`${target.projectRoot}/${folder}/skills/${install.provenance.name}/SKILL.md`)
  );
}

export const REMOVE_NOTE = 'This takes out what the install wrote. Your other files are not touched.';
