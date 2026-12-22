/**
 * Installing one registry item on THIS machine (docs/registry.md § The installer). The installer is daemon B:
 * it never talks to the publisher and never takes a caller's word for what the publisher said. It checks
 * the signature and the digest itself, in the contract's order, and refuses with the contract's code.
 *
 * TWO STEPS. {@link RegistryInstallService.preview} verifies and answers the full review; it WRITES NOTHING
 * and changes no state, so a ferret may call it. {@link RegistryInstallService.apply} installs exactly the
 * item that was reviewed, with the installer's explicit choice of which of THEIR OWN secrets fills each
 * placeholder, and records what it wrote with the SHA-256 of each file.
 *
 * ONLY THROUGH THE EXISTING WRITE PATHS. A project `.mcp.json` goes through the session-MCP file port
 * (compare-and-swap, no link followed). A project skill goes through a folder port with the same rules. A
 * runtime install is ONE fleet change (`registry.install`) that the fleet service stages and applies like
 * every other change, so the component, the skill's files and the profile layer succeed or roll back
 * together. Nothing here opens a path of its own.
 *
 * WHAT B WROTE IS WHAT B MAY CHANGE. Something at the destination that no install record of ours put there
 * is a conflict, and so is a file we wrote that has been changed since: replacing or removing never
 * overwrites a local edit ("keep my edits" is a later phase).
 */
import { posix } from 'node:path';
import type { RegistryPartInstalls } from './parts.ts';
import { judgeProvenance, rememberOrigin, previewPublisher } from './provenance.ts';
import { reviewMcpUse, checkMcpUse, runtimeInstallNotes } from './mcp-use.ts';
import { removalNotes } from './removal-notes.ts';
import { runtimeInstallChange } from './runtime-change.ts';
import { sourceAddress, sourceQueryNotice, type RegistryPublicReader } from './public-read.ts';
import type {
  RegistryPublicInstallPreviewRequest,
  RegistryReviewEntry,
  RegistryPublicLocator,
  RegistryPublicOpened,
} from '../boundary.ts';
import {
  RegistryApprovedPartSchema,
  type RegistryApprovedPart,
  type RegistryPartReceipt,
} from '../../../contract/items/parts.ts';
import { RegistryPartKindSchema } from '../../../contract/items/package.ts';
import type { RegistryRuntimeTarget } from '../../../contract/items/index.ts';
import {
  REGISTRY_INSTALL_PREVIEW_TTL_SECONDS,
  RegistryProvenanceSchema,
  type RegistryInstall,
  type RegistryInstalled,
  type RegistryInstallList,
  type RegistryInstallTargets,
  type RegistryChanges,
  type RegistryMcpSetup,
  type RegistryInstallPreview,
  type RegistryInstallPreviewRequest,
  type RegistryInstallPrefsRequest,
  type RegistryInstallRemoved,
  type RegistryInstallRequest,
  type RegistryInstallScope,
  type RegistryInstallTarget,
  type RegistryProvenance,
  type RegistrySecretBindings,
  registryItemReview,
  registryItemWarnings,
  registrySecretPlaceholders,
  stillWaiting,
  installHarnessFacts,
  installHarnessOfKey,
  newDiffBudget,
  unsupportedInstallHarnessSentence,
  type FleetComponentInput,
  mcpServerRefusal,
  type SessionMcpServer,
  type RegistryReviewItem,
  type SharedRegistryManifest,
} from '../boundary.ts';
import {
  verifyRegistryItem,
  verifyRegistryItemAgainstVersions,
  verifySignedRegistryManifest,
  type RelayCrypto,
} from '../relay-wire/index.ts';
import type { CallerGovernance } from '@ferretry/core-gate/contract';
import { type McpComponentRecord, mcpSetupOf } from '../shared-registries/mcp-source.ts';
import type { ItemRuntime, FreshStepUpContext } from '../item-runtime.ts';
import { type McpProjectFiles, McpProjectFileChanged, projectRootFor } from '../project-mcp.ts';
import {
  McpProjectFileError,
  parseMcpProjectFile,
  projectEntry,
  renderMcpProjectFile,
} from '../project-mcp-document.ts';
import { type EditedHashes, editedView, editedWords, hasEdits, NO_EDITS, sameEdits } from './edited.ts';
import { conservativeChanges } from './conservative-changes.ts';
import { observationKeyOf, safetySignals, type InventoryItem } from './safety.ts';
import { FirstSeenLedger, type FirstSeenStore } from './first-seen.ts';
import {
  mcpAsInstalled,
  setupOfProjectEntry,
  withoutCredentials,
  skillAsInstalled,
  withPlaceholders,
  withUnreadableFiles,
} from './on-disk-item.ts';
import {
  type RegistryInstallPrefsState,
  type RegistryInstallPrefsStore,
  EMPTY_REGISTRY_INSTALL_PREFS,
  mergedPref,
  withPref,
} from './prefs.ts';
import { RegistryPreviews, type HeldPreview } from './previews.ts';
import { carriesCode, withWithdrawn } from '../pulls/service.ts';
import { knownWithdrawal, withFloor } from '../pulls/decision.ts';
import { EMPTY_REGISTRY_PULLS, type RegistryPullsState, type RegistryPullsStore } from '../pulls/state.ts';
import { RegistryOpenedLinks } from './opened-links.ts';
import type { RegistryLinkOpenRequest, RegistryLinkOpened, RegistryLinkInstallPreviewRequest } from '../boundary.ts';
import { provenanceVersion } from '../../../contract/wire/provenance-words.ts';
import {
  RegistryInstallRefusalError,
  type ProjectSkillFiles,
  type RuntimeSkillAssets,
  SkillFolderChanged,
  SkillFolderRefused,
  type SkillFolderReading,
} from './ports.ts';
import {
  type RegistryInstalledFile,
  type RegistryInstallRecord,
  type RegistryInstallState,
  type RegistryInstallStore,
  RegistryInstallStateError,
} from './store.ts';

export interface RegistryInstallServiceDeps {
  readonly crypto: RelayCrypto;
  readonly store: RegistryInstallStore;
  /** Stay and skip: what the person chose about future versions. Apart from the store, which stays at version 1. */
  readonly prefs: RegistryInstallPrefsStore;
  /**
   * When this daemon first saw an item nobody dated (its own state file): the 3-day wait counts from there, so it ends.
   * Absent means every look is a first look.
   */
  readonly firstSeen?: FirstSeenStore;
  readonly parts?: RegistryPartInstalls;
  /** Withdrawn items and blocked publishers. Without it nothing is withdrawn or blocked. */
  readonly pulls?: RegistryPullsStore;
  /**
   * Called inside the install's own turn once an install from a registry list is committed, so a withdrawal the list has
   * explicitly lifted is recorded and its hold released. A failure here never undoes the install.
   */
  readonly relisted?: () => Promise<void>;
  readonly publicReader?: RegistryPublicReader;
  /** Registered targets, independent of Skills and MCP being enabled. */
  packageTargets?(): Promise<{
    readonly projectRoots: readonly string[];
    readonly runtimes: readonly RegistryRuntimeTarget[];
  }>;
  /** Every folder a project write may land in: registered projects and live managed worktrees. */
  projectRoots(): Promise<readonly string[]>;
  readonly mcpFiles: McpProjectFiles;
  readonly skillFiles: ProjectSkillFiles;
  readonly runtimeSkills: RuntimeSkillAssets;
  readonly fleet: Pick<
    ItemRuntime,
    'runtimes' | 'profiles' | 'storedComponent' | 'propose' | 'apply' | 'installRegistryItem' | 'mcpUse'
  >;
  /**
   * Every skill and MCP setup this machine has from any path (registry installs, hand-made, project files): kind and
   * name only. Used for the look-alike check; absent means only the install records are compared.
   */
  inventory?(): Promise<readonly InventoryItem[]>;
  /** The NAMES of the secrets this machine holds. Never a value. */
  secretNames(): Promise<ReadonlySet<string>>;
  now(): number;
  /** A fresh id: `cip_…` for a preview, `cin_…` for an install. */
  mint(prefix: 'cip' | 'cin'): string;
}

const SECRET_PLACEHOLDER = /^\$\{secret:([A-Za-z0-9_.-]+)\}$/u;
const ENV_VARIABLE = /^[A-Z_][A-Z0-9_]*$/u;
const PROJECT_MCP_FILE = '.mcp.json';

/** The caller of a preview or an apply, as the mount identified it. */
export interface RegistryCaller {
  /** Who asked: a preview can only be applied by the same one. */
  readonly id: string;
  /** Whether this caller may list secret names (`secrets.use`); only then does a review say which are held. */
  readonly mayListSecrets: boolean;
}

/** JSON with every object's keys sorted, so the same value always has the same text. */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null)
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(',')}}`;
  return JSON.stringify(value);
};

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

const refuse = (code: RegistryInstallRefusalError['code'], message: string): never => {
  throw new RegistryInstallRefusalError(code, message);
};

const withoutTrailingSlash = (path: string): string => posix.normalize(path).replace(/(?<=.)\/+$/u, '');

/** Where an item lands: a stable key (two installs sharing it would overwrite each other) and the words for it. */
interface Destination {
  readonly key: string;
  readonly words: string;
  /** A project skill's folder, relative to the root; the runtime skill store is addressed by name. */
  readonly folder?: string;
}

interface ResolvedTarget {
  readonly destination: Destination;
  /** A project target's normalised root. */
  readonly root?: string;
}

/**
 * What is at the destination now: the install this replaces, the folder reading that VERIFIED it, and what of
 * that install's own work was edited here since (see `edited.ts`).
 */
interface DestinationState {
  readonly replaces: RegistryInstallRecord | undefined;
  readonly reading: SkillFolderReading | undefined;
  readonly edited: EditedHashes;
  /** A project server: the hash of its `.mcp.json` entry as checked (`null` when there was none). */
  readonly entrySeen?: string | null;
}

/** The item as it is on disk now, for the diff, and the files that could not be read into it. */
interface InstalledItem {
  readonly item: RegistryReviewItem;
  readonly unreadable: readonly string[];
}

/** What a write landed: the files it recorded, what to tell the person, and the runtime component's hash. */
interface Written {
  readonly files: RegistryInstalledFile[];
  readonly notes: string[];
  readonly componentSha256?: string;
}

const UNBOUND_NOTE = (placeholder: string): string =>
  `${placeholder} is not set by this install. The program runs without it unless its own environment already has a variable of that name.`;

export class RegistryInstallService {
  readonly #previews: RegistryPreviews;
  readonly #openedLinks: RegistryOpenedLinks;
  readonly #firstSeen: FirstSeenLedger | undefined;
  /** Applies and removes take turns: each reads the state, writes files, and writes the state back. */
  #turn: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly deps: RegistryInstallServiceDeps,
    previews: RegistryPreviews = new RegistryPreviews(REGISTRY_INSTALL_PREVIEW_TTL_SECONDS * 1000),
  ) {
    this.#previews = previews;
    this.#openedLinks = new RegistryOpenedLinks(deps);
    this.#firstSeen = deps.firstSeen === undefined ? undefined : new FirstSeenLedger(deps.firstSeen);
  }

  /** The live committed source; reading it never exposes a provider's staged writes. */
  async approvedParts(kind: string): Promise<readonly RegistryApprovedPart[]> {
    const key = RegistryPartKindSchema.parse(kind);
    const state = await this.deps.store.read();
    return state.installs.flatMap(record =>
      (record.parts ?? [])
        .filter(receipt => receipt.part.kind === key)
        .map(receipt =>
          RegistryApprovedPartSchema.parse({
            installId: record.installId,
            part: receipt.part,
            target: record.target,
            provenance: record.provenance,
          }),
        ),
    );
  }

  /** `GET /v1/registry-installs`. */
  async list(): Promise<RegistryInstallList> {
    const state = await this.deps.store.read();
    const { prefs, damaged } = await this.#readPrefsForList();
    // A damaged pulls file hides nothing: the list is complete, and shows no withdrawals until it is restored.
    const pulls = await this.deps.pulls?.read().catch(() => EMPTY_REGISTRY_PULLS);
    return {
      installs: await Promise.all(
        state.installs.map(async record =>
          pulls === undefined
            ? await this.#view(record, prefs.installs[record.installId])
            : withWithdrawn(await this.#view(record, prefs.installs[record.installId]), pulls),
        ),
      ),
      ...(damaged === undefined ? {} : { note: damaged }),
    };
  }

  /** `GET /v1/registry-installs/targets`: the runtimes an item can be installed into on this machine, ids and names only. */
  async targets(): Promise<RegistryInstallTargets> {
    const packages = await this.deps.packageTargets?.();
    const { runtimes } =
      packages !== undefined && packages.runtimes.length > 0
        ? packages
        : await this.deps.fleet.runtimes().catch(error => {
            if (packages === undefined) throw error;
            return { runtimes: [] };
          });
    return {
      runtimes: runtimes.map(({ id, name, profile, harness }) => ({ id, name, profile, harness })),
    };
  }

  /** The hold/skip choices for a list. A damaged file hides no install: the list has none of them, and says so. */
  async #readPrefsForList(): Promise<{ prefs: RegistryInstallPrefsState; damaged?: string }> {
    try {
      return { prefs: await this.deps.prefs.read() };
    } catch (error) {
      if (!(error instanceof RegistryInstallStateError)) throw error;
      return {
        prefs: EMPTY_REGISTRY_INSTALL_PREFS,
        damaged: `${error.message}. Every install is listed, but none of its stay or skip choices is shown, and a new choice cannot be saved until the file is fixed.`,
      };
    }
  }

  /** `PATCH /v1/registry-installs/<scope>/:installId`: stay on this version, or skip one. Writes no file but the choice. */
  async setPrefs(
    scope: RegistryInstallScope,
    installId: string,
    request: RegistryInstallPrefsRequest,
  ): Promise<RegistryInstall> {
    return await this.#inTurn(async () => {
      const state = await this.deps.store.read();
      const record = state.installs.find(install => install.installId === installId && install.target.scope === scope);
      if (record === undefined)
        return refuse('registry_install_unknown', `There is no ${scope} install ${installId} on this machine.`);
      const prefs = await this.deps.prefs.read();
      const pref = mergedPref(prefs.installs[installId], request);
      await this.deps.prefs.write(withPref(prefs, installId, pref));
      return this.#view(record, pref);
    });
  }

  async #view(
    record: RegistryInstallRecord,
    pref: { hold?: true; skippedVersion?: number } | undefined,
  ): Promise<RegistryInstall> {
    return {
      installId: record.installId,
      installedAt: record.installedAt,
      provenance: RegistryProvenanceSchema.parse(record.provenance),
      target: record.target,
      destination: record.destination,
      ...(record.parts !== undefined && (await this.#parts().removed(record.parts)) ? { removed: true as const } : {}),
      ...(record.parts?.some(receipt => receipt.part.kind === 'plugin') === true ? { codePlugin: true as const } : {}),
      secretBindings: record.secretBindings,
      ...(pref?.hold === undefined ? {} : { hold: pref.hold }),
      ...(pref?.skippedVersion === undefined ? {} : { skippedVersion: pref.skippedVersion }),
    };
  }

  /** An install that is gone has no choices left. Best effort: the install itself is already settled. */
  async #dropPrefs(installId: string | undefined): Promise<void> {
    if (installId === undefined) return;
    try {
      const prefs = await this.deps.prefs.read();
      if (Object.hasOwn(prefs.installs, installId)) await this.deps.prefs.write(withPref(prefs, installId, {}));
    } catch {
      // A damaged preferences file is reported where it is read; it must not undo an install or a removal.
    }
  }

  /** What the machine has by kind and name, or nothing when it cannot be read: a signal must never block a review. */
  async #inventory(): Promise<readonly InventoryItem[]> {
    try {
      return (await this.deps.inventory?.()) ?? [];
    } catch {
      return [];
    }
  }

  /** Verify in the contract's order and answer the review. Writes nothing, changes no state. */
  async preview(
    scope: RegistryInstallScope,
    request: RegistryInstallPreviewRequest,
    caller: RegistryCaller,
    publicDoor?: { readonly fetchedFrom?: string; readonly queryOmitted?: true },
  ): Promise<RegistryInstallPreview> {
    const { item } = request;
    if (request.target.scope !== scope)
      refuse('registry_target_unknown', `this asks for a ${scope} install but names a ${request.target.scope} target`);
    // 1. The signature: the manifest was signed by the machine it names.
    const manifest = await verifySignedRegistryManifest(this.deps.crypto, request.signedManifest);
    if (!manifest.ok) return refuse('registry_signature_invalid', manifest.reason);
    // 1b. A withdrawn item cannot be installed again, whatever version is asked for.
    if (manifest.value.withdrawn.some(entry => entry.itemId === item.itemId))
      return refuse(
        'registry_item_withdrawn',
        `${item.name} was withdrawn by the publisher, so it cannot be installed again.`,
      );
    // 2. The item is exactly the version, kind, name and bytes the manifest lists, or one the signed list offers.
    const { digest, publishedAt } = await this.#verifiedDigest(request, manifest.value);
    const provenance: RegistryProvenance = {
      source: 'registry',
      publisher: manifest.value.publisher,
      publisherName: manifest.value.publisherName,
      registryId: manifest.value.registryId,
      registryName: manifest.value.name,
      itemId: item.itemId,
      kind: item.kind,
      name: item.name,
      version: item.itemVersion,
      digest,
    };
    return await this.#preparePreview(
      scope,
      request,
      caller,
      item,
      provenance,
      manifest.value.revision,
      // A public registry keeps public intake rules even when its signed bytes arrive as a file.
      manifest.value.visibility === 'public' ? (publicDoor ?? {}) : publicDoor,
      publishedAt,
    );
  }

  /** Fetches a public locator through the daemon's guarded reader, then uses the ordinary review and transaction. */
  async previewPublic(
    scope: RegistryInstallScope,
    request: RegistryPublicInstallPreviewRequest,
    caller: RegistryCaller,
  ): Promise<RegistryInstallPreview> {
    if (this.deps.publicReader === undefined)
      return refuse('registry_not_installable', 'Public downloads are unavailable on this machine.');
    const read = await this.deps.publicReader.read(request.public);
    if (read.kind === 'selection')
      return refuse('registry_not_installable', 'Choose one item from this signed export before reviewing an install.');
    if (read.kind === 'registry')
      return await this.preview(
        scope,
        {
          ...read.signed,
          target: request.target,
          ...(request.replaceEdited === undefined ? {} : { replaceEdited: true }),
        },
        caller,
        { fetchedFrom: read.fetchedFrom, ...(read.queryOmitted === true ? { queryOmitted: true } : {}) },
      );
    return await this.#preparePreview(
      scope,
      request,
      caller,
      read.item,
      read.provenance,
      0,
      { review: read.review },
      read.publishedAt,
    );
  }

  async openPublic(locator: RegistryPublicLocator): Promise<RegistryPublicOpened> {
    if (this.deps.publicReader?.open === undefined)
      return refuse('registry_not_installable', 'Public downloads are unavailable on this machine.');
    return await this.deps.publicReader.open(locator);
  }

  openLink(request: RegistryLinkOpenRequest, caller: RegistryCaller): Promise<RegistryLinkOpened> {
    return this.#openedLinks.open(request, caller.id);
  }

  async resumeLink(openedId: string, caller: RegistryCaller): Promise<RegistryLinkOpened> {
    return this.#openedLinks.get(openedId, caller.id).view;
  }

  async previewLink(
    scope: RegistryInstallScope,
    request: RegistryLinkInstallPreviewRequest,
    caller: RegistryCaller,
  ): Promise<RegistryInstallPreview> {
    const held = this.#openedLinks.get(request.openedId, caller.id);
    return await this.#preparePreview(
      scope,
      request,
      caller,
      held.bundle.item,
      held.provenance,
      0,
      { expiresAt: held.expiresAt },
      // The publisher's own machine signed when it issued this copy: the nearest thing a link has to a publish date.
      held.bundle.signedLink.link.issuedAt,
    );
  }

  async #preparePreview(
    scope: RegistryInstallScope,
    request: Pick<RegistryInstallPreviewRequest, 'target' | 'replaceEdited' | 'allowOlder'>,
    caller: RegistryCaller,
    item: RegistryReviewItem,
    provenance: RegistryProvenance,
    revision: number,
    publicDoor?: {
      readonly fetchedFrom?: string;
      readonly review?: readonly RegistryReviewEntry[];
      readonly queryOmitted?: true;
      readonly expiresAt?: number;
    },
    publishedAt?: string,
  ): Promise<RegistryInstallPreview> {
    const fetched = publicDoor?.fetchedFrom === undefined ? undefined : sourceAddress(publicDoor.fetchedFrom);
    const queryOmitted =
      publicDoor?.queryOmitted === true ||
      fetched?.queryOmitted === true ||
      (provenance.source === 'public' && sourceAddress(provenance.url).queryOmitted);
    provenance = RegistryProvenanceSchema.parse(provenance);
    if (request.target.scope !== scope)
      return refuse('registry_target_unknown', 'The review and its target must have the same scope.');
    if (publicDoor !== undefined && item.kind === 'mcp' && request.target.scope !== 'machine')
      return refuse(
        'registry_not_installable',
        'A public MCP setup is stored switched off on this machine; turn it on for a runtime in Settings › MCP.',
      );
    const target = await this.#canonicalTarget(request.target, item);
    const state = await this.deps.store.read();
    const allowOlder = request.allowOlder === true;
    // 3–5. The publisher pin, the revision, the version.
    const judged = await this.#judge(state, item, provenance, revision, target, allowOlder);
    // 6. The bundle's own rules for this kind and this target.
    await this.#bundleRules(item, target, publicDoor !== undefined);
    // 7. The target is one this machine knows.
    const resolved = await this.#resolveTarget(item, target);
    // 8. Nothing sits at the destination that we did not put there, and what we did put there is untouched.
    const { replaces, reading, edited } = await this.#destinationState(item, target, resolved, state, judged.replaces);
    const editedNow = hasEdits(edited) ? editedView(edited, this.#editedPrefix(item, resolved), item.name) : undefined;
    if (editedNow !== undefined && request.replaceEdited !== true)
      refuse(
        'registry_install_edited',
        `Edited on this machine since it was installed: ${editedWords(editedNow)}. Nothing was replaced. Look at what changes, then replace your edits or keep them.`,
      );
    const changes = replaces === undefined ? undefined : await this.#changes(replaces, item, resolved, reading);
    const mcpUse = await reviewMcpUse(this.deps.fleet, item, target, replaces !== undefined, publicDoor !== undefined);
    const publisher = previewPublisher(provenance, judged.firstSeen);
    const parts =
      item.kind === 'tool' || item.kind === 'plugin'
        ? await this.#parts().preview(item.package.parts, target, replaces?.parts, request.replaceEdited)
        : undefined;
    if (
      (item.kind === 'tool' || item.kind === 'plugin') &&
      (publicDoor !== undefined || item.package.source.type === 'public') &&
      parts?.parts.some(part => part.view.trustedSourceOnly === true)
    )
      refuse('registry_not_installable', 'This part requires a trusted source; install it from a registry you joined.');
    // A signed export reached through the public door keeps the public wait: the door decides, not the signature.
    const throughPublicDoor = provenance.source === 'registry' && publicDoor !== undefined;
    const observation = observationKeyOf(provenance, throughPublicDoor, publishedAt);
    const signals = safetySignals({
      provenance,
      itemKind: item.kind,
      installed: state.installs,
      inventory: await this.#inventory(),
      publicDoor: throughPublicDoor,
      publishedAt,
      // An undated public item waits 3 days from when THIS daemon first saw that exact source, item, version and digest.
      ...(observation === undefined || this.#firstSeen === undefined
        ? {}
        : { firstSeenAt: await this.#firstSeen.observe(await this.#hash(observation), this.deps.now()) }),
      now: this.deps.now(),
    });
    const placeholders = [
      ...new Set([
        ...registrySecretPlaceholders(item),
        ...(parts?.parts.flatMap(part => part.view.placeholders) ?? []),
      ]),
    ];
    if (placeholders.length > 64) refuse('registry_item_invalid', 'A package may ask for at most 64 distinct secrets.');
    const held = caller.mayListSecrets ? await this.deps.secretNames() : undefined;
    const now = this.deps.now();
    const previewId = this.deps.mint('cip') as HeldPreview['previewId'];
    const expiresAt = Math.min(now + REGISTRY_INSTALL_PREVIEW_TTL_SECONDS * 1000, publicDoor?.expiresAt ?? Infinity);
    if (expiresAt <= now) return refuse('registry_preview_expired', 'The review ended. Ask for a new link.');
    this.#previews.put(
      {
        previewId,
        caller: caller.id,
        createdAt: now,
        expiresAt,
        item,
        provenance,
        revision,
        ...(publicDoor === undefined ? {} : { publicDoor: true }),
        ...(signals.waitsUntil === undefined ? {} : { waitsUntil: signals.waitsUntil }),
        ...(mcpUse === undefined ? {} : { mcpUse }),
        target,
        allowOlder,
        placeholders,
        predecessorInstallId: replaces?.installId ?? null,
        ...(parts === undefined ? {} : { parts }),
        ...(editedNow === undefined ? {} : { edited }),
      },
      now,
    );
    return {
      previewId,
      expiresAt: new Date(expiresAt).toISOString(),
      provenance,
      ...(publisher === undefined ? {} : { publisher }),
      ...(mcpUse === undefined ? {} : { mcpUse }),
      target,
      destination: resolved.destination.words,
      ...(signals.publishedAt === undefined ? {} : { publishedAt: signals.publishedAt }),
      ...(signals.waitsUntil === undefined ? {} : { waitsUntil: signals.waitsUntil }),
      review: [
        ...(publicDoor?.review ?? registryItemReview(item)),
        ...(fetched === undefined ? [] : [{ label: 'Fetched from', text: fetched.url, document: false }]),
        ...(queryOmitted ? [sourceQueryNotice()] : []),
        ...(parts?.parts.flatMap(part => [
          { label: `Part ${part.part.id} destination`, text: part.view.destination, document: false },
          ...part.view.review.map(entry => ({ ...entry, label: `Part ${part.part.id}: ${entry.label}` })),
        ]) ?? []),
      ],
      secrets: placeholders.map(placeholder =>
        held === undefined ? { placeholder } : { placeholder, held: held.has(placeholder) },
      ),
      warnings: [
        ...judged.warnings,
        ...(editedNow === undefined
          ? []
          : [
              {
                code: 'edited-locally' as const,
                text: `You changed ${editedWords(editedNow)} here since it was installed. Installing replaces your changes with this version.`,
              },
            ]),
        ...registryItemWarnings(item),
        ...signals.warnings,
        ...(parts?.parts.flatMap(part => part.view.warnings) ?? []),
      ],
      ...(replaces === undefined
        ? {}
        : {
            replaces: {
              installId: replaces.installId,
              version: provenanceVersion(replaces.provenance),
            },
          }),
      ...(changes === undefined ? {} : { changes }),
      ...(editedNow === undefined ? {} : { edited: editedNow }),
    };
  }

  /** A code plugin always needs the person's proof, including a request from the machine's own shell. */
  requiresPasskey(previewId: string, caller: RegistryCaller): boolean {
    const held = this.#previews.get(previewId, caller.id, this.deps.now());
    return (
      held.kind === 'found' &&
      (held.preview.item.kind === 'plugin' ||
        held.preview.parts?.parts.some(part => part.view.requiresPasskey === true) === true)
    );
  }

  #parts(): RegistryPartInstalls {
    if (this.deps.parts === undefined)
      return refuse('registry_not_installable', 'No package part providers are available. Nothing was written.');
    return this.deps.parts;
  }

  /**
   * Install exactly the reviewed item, for the caller that reviewed it. The mount has already claimed the
   * passkey proof where one is due.
   */
  async apply(
    scope: RegistryInstallScope,
    request: RegistryInstallRequest,
    caller: RegistryCaller,
    governance: CallerGovernance | undefined,
  ): Promise<RegistryInstalled> {
    return await this.#inTurn(async () => {
      const lookup = this.#previews.get(request.previewId, caller.id, this.deps.now());
      if (lookup.kind === 'unknown')
        return refuse(
          'registry_preview_unknown',
          'There is no such preview, or it was already used. Preview the item again.',
        );
      if (lookup.kind === 'expired')
        return refuse(
          'registry_preview_expired',
          'That preview ran out of time. Preview the item again and look it over.',
        );
      const held = lookup.preview;
      if (stillWaiting(held.waitsUntil, this.deps.now()) && request.installBeforeWait !== true)
        return refuse(
          'registry_waiting',
          'This public item is under 3 days old, so it waits. Nothing was installed. Choose "Download now" to get it before then.',
        );
      if (held.target.scope !== scope)
        return refuse(
          'registry_preview_unknown',
          `That preview is for a ${held.target.scope} install, not a ${scope} one.`,
        );
      // As a preview does, the Vault's secret names are read only for a caller who may list them: anyone else binds nothing,
      // so an install cannot be used to ask, one name at a time, whether a secret exists.
      const names = caller.mayListSecrets ? await this.deps.secretNames() : undefined;
      this.#bindingsAreValid(held, request.secretBindings, names);
      // The machine may have moved on since the review: judge again against what is true now.
      const state = await this.deps.store.read();
      // The write boundary: what was true at the review (not withdrawn, publisher not blocked) is judged again against what
      // is true NOW, in the same queue a block and a withdrawal report take their turn in.
      const judged = await this.#judge(state, held.item, held.provenance, held.revision, held.target, held.allowOlder);
      if (held.predecessorInstallId !== (judged.replaces?.installId ?? null))
        refuse('registry_install_conflict', 'This changed since you read it. Open it again.');
      await this.#bundleRules(held.item, held.target, held.publicDoor === true);
      const resolved = await this.#resolveTarget(held.item, held.target);
      const { replaces, reading, edited, entrySeen } = await this.#destinationState(
        held.item,
        held.target,
        resolved,
        state,
        judged.replaces,
      );
      if (!sameEdits(edited, held.edited))
        refuse(
          'registry_install_edited',
          `Edited on this machine after the changes were reviewed: ${editedWords(editedView(edited, this.#editedPrefix(held.item, resolved), held.item.name))}. Nothing was replaced. Preview it again to see what is there now.`,
        );
      const persist = async (written: Written, parts?: readonly RegistryPartReceipt[]): Promise<RegistryInstalled> => {
        const installedAt = new Date(this.deps.now()).toISOString();
        const record: RegistryInstallRecord = {
          installId: this.deps.mint('cin') as RegistryInstallRecord['installId'],
          installedAt,
          provenance: held.provenance,
          target: held.target,
          destination: resolved.destination.words,
          key: resolved.destination.key,
          files: written.files,
          secretBindings: request.secretBindings,
          ...(held.provenance.source === 'registry' ? { listedAtRevision: held.revision } : {}),
          ...(parts === undefined ? {} : { parts: [...parts] }),
          ...(held.item.kind === 'tool' || held.item.kind === 'plugin' ? { package: held.item.package } : {}),
          ...(resolved.root === undefined ? {} : { root: resolved.root }),
          ...(resolved.destination.folder === undefined ? {} : { folder: resolved.destination.folder }),
          ...(written.componentSha256 === undefined ? {} : { componentSha256: written.componentSha256 }),
        };
        await this.deps.store.write({
          schemaVersion: state.schemaVersion,
          installs: [...state.installs.filter(install => install.installId !== replaces?.installId), record],
          ...rememberOrigin(state, held.provenance, held.revision, installedAt),
        });
        return { install: await this.#view(record, undefined), notes: written.notes };
      };
      const result =
        held.parts === undefined
          ? await persist(
              held.target.scope === 'project'
                ? await this.#writeProject(held, resolved, request.secretBindings, replaces, reading, entrySeen)
                : held.target.scope === 'runtime' || (held.target.scope === 'machine' && held.item.kind === 'mcp')
                  ? await this.#writeRuntime(held, held.target, request.secretBindings, replaces, reading, governance)
                  : refuse('registry_not_installable', 'A machine install needs package parts.'),
            )
          : await this.#parts().install(
              held.parts,
              request.secretBindings,
              held.provenance,
              governance,
              receipts => persist({ files: [], notes: [] }, receipts),
              held.publicDoor === true ||
                ((held.item.kind === 'tool' || held.item.kind === 'plugin') &&
                  held.item.package.source.type === 'public'),
            );
      this.#previews.consume(held.previewId);
      await this.#dropPrefs(replaces?.installId);
      // The install already says which list it came from; this only finishes the withdrawal record. If that fails the install
      // stands, the person is told, and the next start finishes it from the install's own record.
      const unfinished = await this.deps.relisted?.().then(
        () => false,
        () => true,
      );
      return unfinished === true
        ? {
            ...result,
            notes: [
              ...result.notes,
              'The publisher’s withdrawal could not be lifted yet. It is finished when this machine starts again, and the plugin stays stopped until then.',
            ],
          }
        : result;
    });
  }

  /** Remove exactly what an install wrote, refusing if any of it was edited here since. Never asks for a passkey. */
  async remove(
    scope: RegistryInstallScope,
    installId: string,
    governance: CallerGovernance | undefined,
    freshStepUp: FreshStepUpContext,
  ): Promise<RegistryInstallRemoved> {
    return await this.#inTurn(async () => {
      const state = await this.deps.store.read();
      const record = state.installs.find(install => install.installId === installId && install.target.scope === scope);
      if (record === undefined)
        return refuse('registry_install_unknown', `There is no ${scope} install ${installId} on this machine.`);
      const persist = async () =>
        await this.deps.store.write({ ...state, installs: state.installs.filter(install => install !== record) });
      let notes: readonly string[] = [];
      if (record.parts !== undefined) await this.#parts().remove(record.parts, persist);
      else {
        if (record.target.scope === 'project') await this.#removeProject(record);
        else notes = await this.#removeRuntime(record, governance, freshStepUp);
        await persist();
      }
      await this.#dropPrefs(record.installId);
      return {
        installId: record.installId,
        provenance: RegistryProvenanceSchema.parse(record.provenance),
        destination: record.destination,
        ...(notes.length === 0 ? {} : { notes: [...notes] }),
      };
    });
  }

  // ── The contract's checks ───────────────────────────────────────────────────────────────────────

  /**
   * Step 2, and the digest the provenance records. The current version is checked against the manifest's own
   * line. Any other version must come with the publisher's signed list of versions: the same key signed both,
   * the list is for this registry at this revision, and the item is exactly a version it offers — a retired
   * version is not on the list, so it is refused here.
   */
  async #verifiedDigest(
    request: RegistryInstallPreviewRequest,
    manifest: SharedRegistryManifest,
  ): Promise<{ readonly digest: string; readonly publishedAt: string }> {
    const { item } = request;
    const current = manifest.items.find(candidate => candidate.itemId === item.itemId);
    if (current === undefined || current.version === item.itemVersion) {
      const line = await verifyRegistryItem(this.deps.crypto, manifest, item);
      return line.ok ? line.value : refuse('registry_item_mismatch', line.reason);
    }
    if (request.signedVersions === undefined)
      return refuse(
        'registry_item_mismatch',
        `${item.name} version ${item.itemVersion} is not the version ${manifest.name} lists now. Another version needs the publisher's signed list of versions.`,
      );
    const offered = await verifyRegistryItemAgainstVersions(
      this.deps.crypto,
      manifest,
      request.signedManifest.spki,
      request.signedVersions,
      item,
    );
    if (offered.ok) return offered.value;
    return refuse(
      offered.refusal === 'signature_invalid' ? 'registry_signature_invalid' : 'registry_item_mismatch',
      offered.reason,
    );
  }

  /**
   * Steps 3–5 against the whole truth this machine holds: the install ledger AND what it knows of pulled items. The revision
   * floor is the newer of the two records, a withdrawal it already knows refuses the item unless a newer signed list brought
   * it back, and a publisher the person blocked brings no new code plugin. Used by the review and again by the write.
   */
  async #judge(
    state: RegistryInstallState,
    item: RegistryReviewItem,
    provenance: RegistryProvenance,
    revision: number,
    target: RegistryInstallTarget,
    allowOlder: boolean,
  ): Promise<ReturnType<typeof judgeProvenance>> {
    const pulls = await this.#pullsOf(item, provenance);
    if (knownWithdrawal(pulls, provenance, revision))
      refuse(
        'registry_item_withdrawn',
        `${item.name} was withdrawn by the publisher, so it cannot be installed again.`,
      );
    const blocked =
      provenance.source === 'public' || !carriesCode(item) ? undefined : pulls.blocked[provenance.publisher];
    if (blocked !== undefined)
      refuse(
        'registry_publisher_blocked',
        `You blocked plugins from ${blocked.name}, so ${item.name} was not installed. Unblock them in Settings › Registries to install it.`,
      );
    return judgeProvenance(withFloor(state, pulls), provenance, revision, target, allowOlder);
  }

  /** The pulls record. A damaged one refuses a code plugin rather than guesses; anything else is judged without it. */
  async #pullsOf(item: RegistryReviewItem, provenance: RegistryProvenance): Promise<RegistryPullsState> {
    if (this.deps.pulls === undefined || provenance.source === 'public') return EMPTY_REGISTRY_PULLS;
    return carriesCode(item)
      ? await this.deps.pulls.read()
      : await this.deps.pulls.read().catch(() => EMPTY_REGISTRY_PULLS);
  }

  /** The recorded path every file of a skill at this destination starts with. */
  #editedPrefix(item: RegistryReviewItem, resolved: ResolvedTarget): string {
    return resolved.destination.folder === undefined ? `skills/${item.name}/` : `${resolved.destination.folder}/`;
  }

  /**
   * "See changes", on THIS machine's own bytes: the installed copy rebuilt from what is on disk (and in the
   * stored setup), compared with the offered item. Bounded by the diff's step budget. If the rebuild fails for
   * any reason the answer simply has no `changes`; the full review still shows the item whole.
   */
  async #changes(
    replaces: RegistryInstallRecord,
    item: RegistryReviewItem,
    resolved: ResolvedTarget,
    reading: SkillFolderReading | undefined,
  ): Promise<RegistryChanges | undefined> {
    try {
      const installed = await this.#installedItem(replaces, item, resolved, reading);
      if (installed === undefined) return undefined;
      const changes = conservativeChanges(installed.item, item, newDiffBudget());
      return item.kind === 'skill' && installed.unreadable.length > 0
        ? withUnreadableFiles(changes, installed.unreadable, item)
        : changes;
    } catch {
      return undefined;
    }
  }

  async #installedItem(
    replaces: RegistryInstallRecord,
    item: RegistryReviewItem,
    resolved: ResolvedTarget,
    reading: SkillFolderReading | undefined,
  ): Promise<InstalledItem | undefined> {
    const version = replaces.provenance.source === 'registry' ? replaces.provenance.version : undefined;
    const scope = replaces.target.scope;
    if (item.kind === 'tool' || item.kind === 'plugin')
      return replaces.package === undefined
        ? undefined
        : {
            item: { ...item, itemVersion: version, package: replaces.package },
            unreadable: [],
          };
    if (item.kind === 'skill') {
      const prefix = this.#editedPrefix(item, resolved);
      const paths = [...this.#recorded(replaces, prefix).keys()].filter(path => reading?.files.has(path) === true);
      const read =
        scope === 'project'
          ? await this.deps.skillFiles.read(replaces.root as string, resolved.destination.folder as string, paths)
          : await this.deps.runtimeSkills.read(item.name, paths);
      return { item: skillAsInstalled(item, version, read.files), unreadable: read.tooLarge };
    }
    if (item.kind !== 'mcp') return undefined;
    let setup: RegistryMcpSetup | undefined;
    if (scope === 'project') {
      const { document } = await this.#readProjectMcp(replaces.root as string);
      const servers = document.mcpServers as Record<string, unknown> | undefined;
      setup =
        servers !== undefined && Object.hasOwn(servers, item.name)
          ? setupOfProjectEntry(servers[item.name])
          : undefined;
    } else {
      const component = await this.deps.fleet.storedComponent('mcp', item.name);
      const converted = mcpSetupOf({
        id: item.name,
        name: item.name,
        scope: 'component',
        harness: 'claude',
        declaration: null,
        component: component === undefined ? undefined : withoutCredentials(component as McpComponentRecord),
      });
      setup = converted.ok ? converted.setup : undefined;
    }
    if (setup === undefined) return undefined;
    return {
      item: mcpAsInstalled(item, version, withPlaceholders(setup, item.mcp, replaces.secretBindings)),
      unreadable: [],
    };
  }

  /** Step 6: an artifact is opened, not installed; a server needs somewhere it can run; a harness-specific item needs its harness. */
  async #bundleRules(item: RegistryReviewItem, target: RegistryInstallTarget, publicDoor = false): Promise<void> {
    if (publicDoor && item.kind === 'plugin')
      return refuse('registry_not_installable', 'Code plugins must be installed from a registry you joined.');
    if (item.kind === 'plugin' && target.scope !== 'machine')
      refuse('registry_not_installable', 'A code plugin must be installed for the whole machine.');
    if (item.kind === 'tool' || item.kind === 'plugin') this.#parts();
    else if (target.scope === 'machine' && item.kind !== 'mcp')
      refuse('registry_not_installable', 'Only a package can be installed for the whole machine.');
    if (item.kind === 'plugin' && item.package.source.type === 'public')
      refuse(
        'registry_not_installable',
        'Code plugins can only come from your machines, a registry you joined, or a local folder. Public lists cannot install code plugins.',
      );
    if (item.kind === 'artifact')
      refuse(
        'registry_not_installable',
        `${item.name} is an artifact. An artifact is opened from the registry, not installed.`,
      );
    if (item.kind === 'mcp' && target.scope === 'project') {
      const facts = installHarnessFacts(target.harness);
      if (!facts.readsProjectMcp)
        refuse(
          'registry_not_installable',
          `${facts.name} does not read .mcp.json, so a project server would never reach it. Install it into a runtime instead.`,
        );
      const probe: SessionMcpServer =
        item.mcp.transport === 'url'
          ? { transport: 'url', url: item.mcp.url, oauth: item.mcp.auth === 'oauth' }
          : { transport: 'command', command: item.mcp.command, args: [...item.mcp.args], env: {} };
      const refusal = mcpServerRefusal('project', probe);
      if (refusal !== null) refuse('registry_not_installable', refusal);
    }
    if (
      item.kind === 'mcp' &&
      (target.scope === 'runtime' || target.scope === 'machine') &&
      item.mcp.transport === 'url' &&
      item.mcp.oauth !== undefined
    )
      refuse(
        'registry_not_installable',
        `${item.name} needs an OAuth client registered by hand, and an install from a registry cannot set one yet.`,
      );
    if (
      target.scope === 'project' &&
      item.harness !== undefined &&
      item.harness !== 'generic' &&
      item.harness !== target.harness
    )
      refuse(
        'registry_not_installable',
        `${item.name} is written for ${installHarnessFacts(item.harness).name}, not for ${target.harness}.`,
      );
  }

  /** Step 7: a project is one this machine registered or made; a runtime and profile already exist. */
  async #resolveTarget(item: RegistryReviewItem, target: RegistryInstallTarget): Promise<ResolvedTarget> {
    if (target.scope === 'machine')
      return {
        destination: {
          key: `machine:${item.kind}/${item.name}`,
          words:
            item.kind === 'mcp'
              ? `the MCP setup ${item.name} on this machine`
              : `${item.name} and all its parts on this machine`,
        },
      };
    if (target.scope === 'project') {
      const wanted = withoutTrailingSlash(target.projectRoot);
      const roots = (
        item.kind === 'tool' || item.kind === 'plugin'
          ? ((await this.deps.packageTargets?.())?.projectRoots ?? [])
          : await this.deps.projectRoots()
      ).map(withoutTrailingSlash);
      if (projectRootFor(wanted, roots) !== wanted || !roots.includes(wanted))
        return refuse(
          'registry_target_unknown',
          `${target.projectRoot} is not a project this machine knows. Register the project, or name the folder of one it has.`,
        );
      if (item.kind === 'tool' || item.kind === 'plugin')
        return {
          root: wanted,
          destination: {
            key: `project:${wanted}/parts/${item.kind}/${item.name}`,
            words: `${item.name} and all its parts in project ${wanted}`,
          },
        };
      if (item.kind === 'mcp')
        return {
          root: wanted,
          destination: {
            key: `project:${wanted}/${PROJECT_MCP_FILE}#${item.name}`,
            words: `the server ${item.name} in ${wanted}/${PROJECT_MCP_FILE}`,
          },
        };
      const folder = `${installHarnessFacts(target.harness).projectFolder}/skills/${item.name}`;
      const count = item.kind === 'skill' ? item.skill.files.length : 0;
      return {
        root: wanted,
        destination: {
          key: `project:${wanted}/${folder}`,
          words: `${wanted}/${folder}/ (${count} file${count === 1 ? '' : 's'})`,
          folder,
        },
      };
    }
    const runtimes =
      item.kind === 'tool' || item.kind === 'plugin'
        ? ((await this.deps.packageTargets?.())?.runtimes ?? [])
        : (await this.deps.fleet.runtimes()).runtimes;
    const runtime = runtimes.find(candidate => candidate.name === target.runtime || candidate.id === target.runtime);
    if (runtime === undefined)
      return refuse('registry_target_unknown', `${target.runtime} is not a runtime on this machine.`);
    const profiles =
      item.kind === 'tool' || item.kind === 'plugin'
        ? runtimes.map(runtime => ({ name: runtime.profile }))
        : (await this.deps.fleet.profiles()).profiles;
    const profile = profiles.find(candidate => candidate.name === target.profile);
    if (profile === undefined)
      return refuse('registry_target_unknown', `${target.profile} is not a profile on this machine.`);
    if (runtime.profile !== profile.name)
      return refuse(
        'registry_target_unknown',
        `${runtime.name} launches with the profile ${runtime.profile}, not ${profile.name}, so installing there would not reach it.`,
      );
    if (item.kind === 'tool' || item.kind === 'plugin') {
      if (
        item.harness !== undefined &&
        item.harness !== 'generic' &&
        item.harness !== installHarnessOfKey(runtime.harness)
      )
        return refuse(
          'registry_not_installable',
          `${item.name} is written for ${item.harness}, not the harness ${runtime.name} runs.`,
        );
      return {
        destination: {
          key: `fleet:parts/${item.kind}/${item.name}/${profile.name}`,
          words: `${item.name} and all its parts in runtime ${runtime.name}, profile ${profile.name}`,
        },
      };
    }
    // A runtime is judged by its harness PLUGIN KEY, exactly: a key Registries has no layout for (a third plugin registered under
    // the word `claude` included) is refused by name, whatever the item says, never read as Claude or Codex.
    const harness = installHarnessOfKey(runtime.harness);
    if (harness === undefined)
      return refuse(
        'registry_not_installable',
        `${runtime.name}: ${unsupportedInstallHarnessSentence(runtime.harness)}.`,
      );
    if (item.harness !== undefined && item.harness !== 'generic' && item.harness !== harness)
      return refuse(
        'registry_not_installable',
        `${item.name} is written for ${installHarnessFacts(item.harness).name}, and ${runtime.name} runs ${harness}.`,
      );
    const word = item.kind === 'mcp' ? 'the MCP server' : 'the skill';
    return {
      destination: {
        key: `fleet:${item.kind === 'mcp' ? 'mcp' : 'skills'}/${item.name}`,
        words: `${word} ${item.name} in runtime ${runtime.name}, profile ${profile.name}`,
      },
    };
  }

  /**
   * Step 8, and again at apply: what is at the destination right now. Answers the install this would
   * replace, or refuses when something we did not write is there or what we wrote was changed.
   */
  async #destinationState(
    item: RegistryReviewItem,
    target: RegistryInstallTarget,
    resolved: ResolvedTarget,
    state: RegistryInstallState,
    replaces: RegistryInstallRecord | undefined,
  ): Promise<DestinationState> {
    const holder = state.installs.find(install => install.key === resolved.destination.key);
    if (holder !== undefined && holder !== replaces)
      refuse(
        'registry_install_conflict',
        `${resolved.destination.words} already holds ${holder.provenance.name} from ${holder.provenance.source === 'registry' ? `${holder.provenance.publisherName}'s ${holder.provenance.registryName}` : holder.provenance.source === 'link' ? 'a signed download link' : new URL(holder.provenance.url).hostname}. Remove that first (install ${holder.installId}).`,
      );
    if (item.kind === 'tool' || item.kind === 'plugin') return { replaces, reading: undefined, edited: NO_EDITS };
    const root = resolved.root as string;
    if (target.scope === 'project') {
      if (item.kind === 'mcp') {
        const { seen, entry } = await this.#checkProjectMcp(root, item.name, replaces);
        return {
          replaces,
          reading: undefined,
          edited: entry === undefined ? NO_EDITS : { files: new Map(), entry },
          entrySeen: seen,
        };
      }
      const folder = resolved.destination.folder as string;
      const reading = await this.#inspectProjectSkill(root, folder);
      return { replaces, reading, edited: { files: this.#checkFolder(reading, replaces, `${folder}/`, `${folder}/`) } };
    }
    return await this.#checkRuntime(item, replaces);
  }

  /** The entry's hash as read, and again as `entry` when it is the one of ours that was edited here since. */
  async #checkProjectMcp(
    root: string,
    name: string,
    replaces: RegistryInstallRecord | undefined,
  ): Promise<{ seen: string | null; entry?: string }> {
    const { document } = await this.#readProjectMcp(root);
    const servers = document.mcpServers as Record<string, unknown> | undefined;
    const present = servers !== undefined && Object.hasOwn(servers, name);
    if (!present) return { seen: null };
    const recorded = replaces?.files[0]?.sha256;
    if (recorded === undefined)
      refuse(
        'registry_install_conflict',
        `${PROJECT_MCP_FILE} already has a server called ${name} that no install of ours put there.`,
      );
    const now = await this.#hash(JSON.stringify(servers[name]));
    return now === recorded ? { seen: now } : { seen: now, entry: now };
  }

  /** The runtime side of step 8. Answers the skill folder as it was READ, so the write is guarded by that very reading. */
  async #checkRuntime(
    item: RegistryReviewItem,
    replaces: RegistryInstallRecord | undefined,
  ): Promise<DestinationState> {
    const kind = item.kind === 'mcp' ? 'mcp' : 'skills';
    const component = await this.deps.fleet.storedComponent(kind, item.name);
    let edited: string | undefined;
    if (component !== undefined) {
      if (replaces === undefined)
        refuse(
          'registry_install_conflict',
          `${item.name} is already a ${kind === 'mcp' ? 'server' : 'skill'} on this machine, and no install of ours put it there.`,
        );
      const now = await this.#componentHash(component);
      if (now !== replaces?.componentSha256) edited = now;
    }
    if (item.kind !== 'skill')
      return {
        replaces,
        reading: undefined,
        edited: edited === undefined ? NO_EDITS : { files: new Map(), component: edited },
      };
    const reading = await this.deps.runtimeSkills.inspect(item.name);
    const files = this.#checkFolder(reading, replaces, `skills/${item.name}/`, `${item.name}/`);
    return { replaces, reading, edited: { files, ...(edited === undefined ? {} : { component: edited }) } };
  }

  /**
   * What an install recorded under `prefix` (a folder's path in the record), by the file's path inside
   * that folder. Exact: a file is only ever the one the record names, never one that merely ends the same.
   */
  #recorded(record: RegistryInstallRecord | undefined, prefix: string): Map<string, string> {
    const recorded = new Map<string, string>();
    for (const file of record?.files ?? [])
      if (file.path.startsWith(prefix)) recorded.set(file.path.slice(prefix.length), file.sha256);
    return recorded;
  }

  /**
   * A folder holds only files an earlier install of ours wrote and recorded a hash for (a missing one is not an
   * edit). A file we have no hash for is a conflict, always. A file we wrote whose hash changed is an EDIT: answered
   * by path with the hash it has now, for the caller to refuse or the person to replace.
   */
  #checkFolder(
    reading: SkillFolderReading,
    replaces: RegistryInstallRecord | undefined,
    prefix: string,
    where: string,
  ): Map<string, string> {
    const edited = new Map<string, string>();
    if (!reading.exists || reading.files.size === 0) return edited;
    if (replaces === undefined)
      refuse('registry_install_conflict', `${where} already holds files that no install of ours put there.`);
    const recorded = this.#recorded(replaces, prefix);
    for (const [path, hash] of reading.files) {
      const expected = recorded.get(path);
      if (expected === undefined)
        refuse('registry_install_conflict', `${where}${path} is here but no install of ours wrote it.`);
      if (expected !== hash) edited.set(path, hash);
    }
    return edited;
  }

  /** `own` is the secret names the caller may bind, or `undefined` for a caller who may not list secrets (it binds none). */
  #bindingsAreValid(held: HeldPreview, bindings: RegistrySecretBindings, own: ReadonlySet<string> | undefined): void {
    const given = Object.keys(bindings);
    const missing = held.placeholders.filter(name => !given.includes(name));
    if (missing.length > 0)
      refuse(
        'registry_bindings_invalid',
        `Say what to do with ${missing.join(', ')}: bind each one to a secret of yours, or leave it unbound.`,
      );
    const extra = given.filter(name => !held.placeholders.includes(name));
    if (extra.length > 0)
      refuse(
        'registry_bindings_invalid',
        `${extra.join(', ')} ${extra.length === 1 ? 'is' : 'are'} not something this item asks for.`,
      );
    for (const [placeholder, secret] of Object.entries(bindings)) {
      if (secret === null) continue;
      // The same sentence whether or not the secret exists: a caller who may not list secrets learns nothing from it.
      if (own === undefined)
        refuse(
          'registry_bindings_invalid',
          `You may not bind ${placeholder} to a secret: this caller may not use secrets. Leave it unbound.`,
        );
      else if (!own.has(secret))
        refuse('registry_bindings_invalid', `You have no secret called ${secret}, so ${placeholder} cannot use it.`);
    }
    if (held.target.scope !== 'project') return;
    for (const secret of Object.values(bindings))
      if (secret !== null && !ENV_VARIABLE.test(secret))
        refuse(
          'registry_bindings_invalid',
          `A project's ${PROJECT_MCP_FILE} can only read an environment variable, and ${secret} is not a name one can have (upper-case letters, digits and _). Install it into a runtime, or pick a secret with such a name.`,
        );
  }

  // ── Project writes ──────────────────────────────────────────────────────────────────────────────

  async #writeProject(
    held: HeldPreview,
    resolved: ResolvedTarget,
    bindings: RegistrySecretBindings,
    replaces: RegistryInstallRecord | undefined,
    verified: SkillFolderReading | undefined,
    entrySeen: string | null | undefined,
  ): Promise<Written> {
    const { item } = held;
    const root = resolved.root as string;
    if (item.kind === 'mcp') return await this.#writeProjectMcp(item, root, bindings, entrySeen ?? null);
    if (item.kind !== 'skill') return refuse('registry_not_installable', `${item.name} cannot be installed.`);
    const folder = resolved.destination.folder as string;
    const reading = verified as SkillFolderReading;
    const next = new Set(item.skill.files.map(file => file.path));
    const stale = this.#staleFiles(replaces, `${folder}/`, next, reading);
    const expected = new Map<string, string | null>();
    for (const path of [...next, ...stale]) expected.set(path, reading.files.get(path) ?? null);
    try {
      await this.deps.skillFiles.apply(root, folder, {
        write: item.skill.files,
        remove: stale,
        expected,
      });
    } catch (error) {
      throw this.#folderRefusal(error);
    }
    return {
      files: await Promise.all(
        item.skill.files.map(async file => ({
          path: `${folder}/${file.path}`,
          sha256: await this.#hash(file.content),
        })),
      ),
      notes: [],
    };
  }

  /** Files a replaced install wrote that the new item no longer has, and that are still on disk as read. */
  #staleFiles(
    replaces: RegistryInstallRecord | undefined,
    prefix: string,
    next: ReadonlySet<string>,
    reading: SkillFolderReading,
  ): string[] {
    return [...this.#recorded(replaces, prefix).keys()].filter(path => !next.has(path) && reading.files.has(path));
  }

  async #writeProjectMcp(
    item: Extract<RegistryReviewItem, { kind: 'mcp' }>,
    root: string,
    bindings: RegistrySecretBindings,
    verifiedEntry: string | null,
  ): Promise<Written> {
    const notes: string[] = [];
    const server = this.#server(item, value => {
      const placeholder = SECRET_PLACEHOLDER.exec(value)?.[1];
      if (placeholder === undefined) return value;
      const variable = bindings[placeholder];
      if (!variable) {
        notes.push(UNBOUND_NOTE(placeholder));
        return undefined;
      }
      notes.push(
        `${item.name} reads \${${variable}} from its environment. A project's ${PROJECT_MCP_FILE} cannot use Ferretry's secrets, so give the ferret a variable called ${variable}.`,
      );
      return `\${${variable}}`;
    });
    const refusal = mcpServerRefusal('project', server);
    if (refusal !== null) refuse('registry_not_installable', refusal);
    const { path, reading, document } = await this.#readProjectMcp(root);
    const entry = projectEntry(server);
    const servers = (document.mcpServers ?? {}) as Record<string, unknown>;
    // The entry checked at step 8 must still be the one in the file just read (the etag only guards after this read).
    const now = Object.hasOwn(servers, item.name) ? await this.#hash(JSON.stringify(servers[item.name])) : null;
    if (now !== verifiedEntry)
      refuse(
        'registry_install_conflict',
        `${PROJECT_MCP_FILE} changed while the install was being applied, so nothing was written. Preview it again.`,
      );
    const text = renderMcpProjectFile({ ...document, mcpServers: { ...servers, [item.name]: entry } });
    try {
      await this.deps.mcpFiles.replace(path, text, reading.etag);
    } catch (error) {
      if (error instanceof McpProjectFileChanged) refuse('registry_install_conflict', error.message);
      throw error;
    }
    return {
      files: [{ path: PROJECT_MCP_FILE, sha256: await this.#hash(JSON.stringify(entry)), entry: item.name }],
      notes: [...new Set(notes)],
    };
  }

  async #removeProject(record: RegistryInstallRecord): Promise<void> {
    const root = record.root as string;
    const first = record.files[0];
    if (first?.entry !== undefined) {
      const { path, reading, document } = await this.#readProjectMcp(root);
      const servers = (document.mcpServers ?? {}) as Record<string, unknown>;
      if (!Object.hasOwn(servers, first.entry)) return;
      if ((await this.#hash(JSON.stringify(servers[first.entry]))) !== first.sha256)
        refuse(
          'registry_install_conflict',
          `The server ${first.entry} in ${PROJECT_MCP_FILE} was edited on this machine since it was installed, so it was not removed.`,
        );
      const { [first.entry]: _removed, ...rest } = servers;
      try {
        await this.deps.mcpFiles.replace(path, renderMcpProjectFile({ ...document, mcpServers: rest }), reading.etag);
      } catch (error) {
        if (error instanceof McpProjectFileChanged) refuse('registry_install_conflict', error.message);
        throw error;
      }
      return;
    }
    const folder = record.folder as string;
    const reading = await this.#inspectProjectSkill(root, folder);
    const { remove, expected } = this.#removal(record, reading, `${folder}/`, `${folder}/`);
    try {
      await this.deps.skillFiles.apply(root, folder, { write: [], remove, expected });
    } catch (error) {
      throw this.#folderRefusal(error);
    }
  }

  async #readProjectMcp(root: string) {
    const path = posix.join(withoutTrailingSlash(root), PROJECT_MCP_FILE);
    try {
      const reading = await this.deps.mcpFiles.read(path);
      return { path, reading, document: parseMcpProjectFile(reading.text) };
    } catch (error) {
      if (error instanceof McpProjectFileError) return refuse('registry_install_conflict', error.message);
      throw error;
    }
  }

  async #inspectProjectSkill(root: string, folder: string): Promise<SkillFolderReading> {
    try {
      return await this.deps.skillFiles.inspect(withoutTrailingSlash(root), folder);
    } catch (error) {
      throw this.#folderRefusal(error);
    }
  }

  /** The folder files of `record` still on disk, each unchanged (else a conflict), as a delete list with its guards. */
  #removal(record: RegistryInstallRecord, reading: SkillFolderReading, prefix: string, where: string) {
    const remove: string[] = [];
    const expected = new Map<string, string | null>();
    for (const [relative, sha256] of this.#recorded(record, prefix)) {
      const now = reading.files.get(relative);
      if (now === undefined) continue;
      if (now !== sha256)
        refuse(
          'registry_install_conflict',
          `${where}${relative} was edited on this machine since it was installed, so nothing was removed.`,
        );
      remove.push(relative);
      expected.set(relative, now);
    }
    for (const path of reading.files.keys())
      if (!remove.includes(path))
        refuse(
          'registry_install_conflict',
          `${where}${path} is here but no install of ours wrote it, so the folder was left alone.`,
        );
    return { remove, expected };
  }

  #folderRefusal(error: unknown): unknown {
    if (error instanceof SkillFolderRefused || error instanceof SkillFolderChanged)
      return new RegistryInstallRefusalError('registry_install_conflict', error.message);
    return error;
  }

  // ── Runtime writes ──────────────────────────────────────────────────────────────────────────────

  async #writeRuntime(
    held: HeldPreview,
    target: Extract<RegistryInstallTarget, { scope: 'runtime' | 'machine' }>,
    bindings: RegistrySecretBindings,
    replaces: RegistryInstallRecord | undefined,
    verified: SkillFolderReading | undefined,
    governance: CallerGovernance | undefined,
  ): Promise<Written> {
    const { item } = held;
    let component: FleetComponentInput;
    let files: { path: string; content: string }[] = [];
    const notes: string[] = [];
    if (item.kind !== 'mcp' && item.kind !== 'skill')
      return refuse('registry_not_installable', `${item.name} cannot be installed through a runtime component.`);
    if (item.kind === 'mcp') {
      const server = this.#server(item, value => {
        const placeholder = SECRET_PLACEHOLDER.exec(value)?.[1];
        if (placeholder === undefined) return value;
        const secret = bindings[placeholder];
        if (!secret) {
          notes.push(UNBOUND_NOTE(placeholder));
          return undefined;
        }
        return `\${secret:${secret}}`;
      });
      const refusal = mcpServerRefusal('login', server);
      if (refusal !== null) refuse('registry_not_installable', refusal);
      component =
        server.transport === 'url'
          ? { kind: 'mcp', url: server.url, ...(server.oauth ? { auth: 'oauth' as const } : {}) }
          : {
              kind: 'mcp',
              command: server.command,
              args: [...server.args],
              ...(Object.keys(server.env).length === 0 ? {} : { env: { ...server.env } }),
            };
    } else {
      component = { kind: 'skills', items: [item.name] };
      files = item.skill.files.map(file => ({ path: file.path, content: file.content }));
    }
    // Everything the record needs that does not depend on the write is made BEFORE it, so once the
    // component is written nothing below can throw and leave it without a record of ours.
    const recorded =
      item.kind === 'skill'
        ? await Promise.all(
            item.skill.files.map(async file => ({
              path: `skills/${item.name}/${file.path}`,
              sha256: await this.#hash(file.content),
            })),
          )
        : [];
    const base = {
      kind: 'registry.install' as const,
      name: item.name,
      files,
      installedFrom: held.provenance,
      replace: replaces !== undefined,
    };
    const change = runtimeInstallChange(base, component, target);
    await checkMcpUse(this.deps.fleet, item.name, held.mcpUse, replaces !== undefined);
    const { component: stored } = await this.deps.fleet.installRegistryItem(
      { ...change, ...(held.mcpUse === undefined ? {} : { reviewedMcpUse: held.mcpUse }) },
      governance,
    );
    if (item.kind === 'skill') {
      const next = new Set(item.skill.files.map(file => file.path));
      const reading = verified as SkillFolderReading;
      const stale = this.#staleFiles(replaces, `skills/${item.name}/`, next, reading);
      if (stale.length > 0)
        try {
          await this.deps.runtimeSkills.remove(
            item.name,
            new Map(stale.map(path => [path, reading.files.get(path) as string])),
          );
        } catch {
          // The new version is already written, so refusing now would leave it without a record.
          notes.push(
            `${stale.length === 1 ? 'A file' : 'Files'} from the earlier version could not be removed from skills/${item.name}/ and ${stale.length === 1 ? 'is' : 'are'} still there: ${stale.join(', ')}.`,
          );
        }
    }
    return {
      componentSha256: await this.#componentHash(stored),
      files: recorded,
      notes: [...notes, ...runtimeInstallNotes(target, held.mcpUse, replaces !== undefined)],
    };
  }

  async #removeRuntime(
    record: RegistryInstallRecord,
    governance: CallerGovernance | undefined,
    freshStepUp: FreshStepUpContext,
  ): Promise<readonly string[]> {
    let notes: readonly string[] = [];
    const kind = record.provenance.kind === 'mcp' ? 'mcp' : 'skills';
    const name = record.provenance.name;
    const component = await this.deps.fleet.storedComponent(kind, name);
    if (component !== undefined && (await this.#componentHash(component)) !== record.componentSha256)
      refuse(
        'registry_install_conflict',
        `${name} was edited on this machine since it was installed, so it was not removed.`,
      );
    let removal: { remove: string[]; expected: Map<string, string | null> } | undefined;
    if (kind === 'skills') {
      const reading = await this.deps.runtimeSkills.inspect(name);
      removal = this.#removal(record, reading, `skills/${name}/`, `${name}/`);
    }
    if (component !== undefined) {
      const change = await this.deps.fleet.propose({
        kind: 'component.remove',
        componentKind: kind,
        name,
        removeFromProfiles: true,
      });
      notes = removalNotes(await this.deps.fleet.apply(change.id, governance, freshStepUp));
    }
    if (removal !== undefined && removal.remove.length > 0)
      await this.deps.runtimeSkills.remove(name, removal.expected);
    return notes;
  }

  // ── Small things ────────────────────────────────────────────────────────────────────────────────

  /** The item's server with every environment value passed through `value`; one that answers `undefined` is left out. */
  #server(
    item: Extract<RegistryReviewItem, { kind: 'mcp' }>,
    value: (text: string) => string | undefined,
  ): SessionMcpServer {
    const setup = item.mcp;
    if (setup.transport === 'url') return { transport: 'url', url: setup.url, oauth: setup.auth === 'oauth' };
    return {
      transport: 'command',
      command: setup.command,
      args: [...setup.args],
      env: Object.fromEntries(
        Object.entries(setup.env).flatMap(([name, text]) => {
          const written = value(text);
          return written === undefined ? [] : [[name, written]];
        }),
      ),
    };
  }

  /**
   * A stored component's hash in its canonical form: ALL of what the daemon holds, however it is spelled
   * on disk — hidden environment values as their real stored text, the harness, the oauth flag and the
   * recorded provenance. It is never the redacted view a route serves, which could not see a hand edit
   * of a hidden value. The hash is internal and leaves no route.
   */
  async #componentHash(component: unknown): Promise<string> {
    return await this.#hash(canonical(component));
  }

  /** The target as this machine spells it, so two spellings of one place are one place (`sameTarget`, the key). */
  async #canonicalTarget(target: RegistryInstallTarget, item: RegistryReviewItem): Promise<RegistryInstallTarget> {
    if (target.scope === 'machine') return target;
    if (target.scope === 'project') return { ...target, projectRoot: withoutTrailingSlash(target.projectRoot) };
    const runtimes =
      item.kind === 'tool' || item.kind === 'plugin'
        ? ((await this.deps.packageTargets?.())?.runtimes ?? [])
        : (await this.deps.fleet.runtimes()).runtimes;
    const runtime = runtimes.find(candidate => candidate.name === target.runtime || candidate.id === target.runtime);
    return runtime === undefined ? target : { ...target, runtime: runtime.name };
  }

  async #hash(text: string): Promise<string> {
    return hexOf(await this.deps.crypto.sha256(new TextEncoder().encode(text)));
  }

  /** Runs `work` in the one queue installs, removals, withdrawal reports and blocks all take their turn in. */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    return this.#inTurn(work);
  }

  async #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#turn.then(work, work);
    this.#turn = run.catch(() => undefined);
    return await run;
  }
}
