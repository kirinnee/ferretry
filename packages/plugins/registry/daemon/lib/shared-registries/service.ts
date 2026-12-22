/**
 * The publisher side of registries (docs/registry.md § The publisher side): make a registry, freeze skills,
 * MCP setups and tool bundles into it, publish new versions, withdraw, and export a signed file.
 *
 * ## What the person read is what gets frozen
 *
 * A preview answers a content digest. Adding an item or publishing a version sends it back; the service
 * reads the source AGAIN and refuses unless it hashes the same. The source is read twice because the
 * source is not ours: a skill is a folder somebody can edit between the review and the click.
 *
 * ## Writes are one at a time
 *
 * The document is read, changed and written whole, so two writes at once would lose one. They queue.
 */
import type { RegistryPartProvider } from '../../../contract/index.ts';
import { checkPluginSource } from './plugin-source.ts';
import { checkToolSource, checkToolSummary, readPublisherItem } from './tool-source.ts';
import {
  readSource,
  resolveSource,
  storedSource,
  sourcePreparation,
  toolUpdateNotice,
  type SourcePreparation,
  type ResolvedSource,
} from './sources.ts';
import {
  type AddRegistryItemRequest,
  REGISTRY_PUBLIC_UNAVAILABLE,
  type RegistryChanges,
  type RegistryItemPreview,
  type RegistryItemPreviewRequest,
  type RegistryItemSource,
  RegistryLabelSchema,
  type RegistrySourceProblem,
  type RegistrySourceState,
  type CreateRegistryRequest,
  registryItemChanges,
  type DeletedRegistry,
  type ExportRegistryRequest,
  type OwnedRegistry,
  type OwnedRegistryItem,
  type OwnedRegistryList,
  type OwnedSharedItem,
  type OwnedSharedItemList,
  type PublishedRegistryItem,
  type PublishedSharedItem,
  type QuickAddAnswer,
  type QuickAddRequest,
  type QuickAddUndone,
  type RetiredVersion,
  SHARED_REGISTRY_FILE_FORMAT,
  SHARED_REGISTRY_FILE_MAX_BYTES,
  SHARED_REGISTRY_MANIFEST_FORMAT,
  type SharedRegistryFile,
  SharedRegistryFileSchema,
  type SharedRegistryItem,
  type SharedRegistryItemVersions,
  SharedRegistryItemSchema,
  SHARED_REGISTRY_VERSIONS_FORMAT,
  type SharedRegistryManifestEntry,
  type SharedItemPreview,
  type SharedItemVersionDetail,
  type SignedRegistryItemVersions,
  type SignedRegistryManifest,
  type UpdateRegistryRequest,
  type WithdrawnRegistryItem,
} from '../boundary.ts';
import {
  type RegistrySigningIdentity,
  type RelayCrypto,
  signRegistryItemVersions,
  signRegistryManifest,
  verifySharedRegistryFile,
} from '../relay-wire/index.ts';
import {
  bindingOf,
  canBeMadeCurrent,
  type RegistryBinding,
  type RegistryEntry,
  type RegistryDocument,
  RegistryDocumentSchema,
  registriesListing,
  currentVersion,
  EMPTY_REGISTRIES_DOCUMENT,
  findRegistry,
  findEntry,
  findItem,
  itemOf,
  latestVersion,
  liveEntries,
  mayServe,
  offeredVersions,
  revisionsOf,
  roleOf,
  type StoredRegistry,
  type StoredSharedItem,
  type StoredVersion,
  withRegistry,
  withRegistryPatch,
  withCurrentVersion,
  withDefault,
  withListedItem,
  withNewItem,
  withUnlistedItem,
  withoutRegistry,
  withoutEntry,
  withPublishedVersion,
  withRetired,
  withWithdrawn,
} from './document.ts';
import {
  canonicalCopy,
  canonicalOrRefuse,
  defaultMcpSummary,
  type FrozenBody,
  fileCountOf,
  fingerprint,
  freezeItem,
  itemForRegistry,
  NORMALISED_REGISTRY_ID,
  NORMALISED_ITEM_ID,
  sharedCopy,
} from './freeze.ts';
import type {
  RegistryBlobStore,
  RegistryDocumentStore,
  RegistryIdentitySource,
  LinkUsage,
  McpDirectory,
  SkillDirectory,
} from './ports.ts';
import { PublicReadBusy, RegistryRefusal } from './refusal.ts';
import type { SkillTreePort } from './skill-source.ts';
import { UndoLedger } from './undo-ledger.ts';
/** How long a signed answer made for guests is reused: a cap, since every write drops them sooner. */
const PUBLIC_ANSWER_TTL_MS = 60_000;
/** After a refresh of which registries are public failed, how long before another is tried. */
const VISIBILITY_FAILURE_COOLDOWN_MS = 60_000;
const MAX_PUBLIC_ANSWERS = 256;
/** How many cache misses a guest's reads may compute at once, and how many may wait; past both, a guest is told to retry. */
const GUEST_READ_CONCURRENCY = 2;
const GUEST_READ_QUEUE = 16;
/** How many times a guest read is redone because a write superseded it before the answer was given. */
const GUEST_READ_ATTEMPTS = 3;
export interface SharedRegistryDeps {
  readonly guests?: { closeRegistry(registryId: string): void };
  readonly documents: RegistryDocumentStore;
  readonly blobs: RegistryBlobStore;
  readonly skillTree: SkillTreePort;
  readonly parts?: (kind: string) => RegistryPartProvider | undefined;
  readonly skills: SkillDirectory;
  readonly mcp: McpDirectory;
  readonly identity: RegistryIdentitySource;
  readonly crypto: RelayCrypto;
  /** Milliseconds since the epoch. */
  readonly now: () => number;
  /** The most an exported file may hold. A reader refuses more, so the file is not made. Defaults to the contract's. */
  readonly exportMaxBytes?: number;
  /** The people a registry is shared with: told when a registry is deleted so none keeps a name for it. */
  readonly membership?: RegistryMembership;
  /** The links that serve a version: a retire of one is refused, and the item list names them. */
  readonly linkUsage?: LinkUsage;
}

/** What the member side does when a registry goes (`RegistryMemberService.forgetRegistry`). */
export interface RegistryMembership {
  forgetRegistry(registryId: string): Promise<void>;
}

/** A source read and frozen as far as a preview goes. */
interface Prepared {
  readonly existing: StoredSharedItem | undefined;
  readonly reference: ResolvedSource;
  readonly body: FrozenBody;
  readonly name: string;
  readonly harness: StoredSharedItem['harness'];
  readonly summary: string;
  readonly ownSummary: boolean;
  readonly version: number;
  readonly location: string;
  readonly problems: readonly RegistrySourceProblem[];
  readonly sourceReview?: readonly import('../boundary.ts').RegistryReviewEntry[];
  readonly sourceWarnings?: readonly import('../boundary.ts').RegistryInstallWarning[];
}

/** A kept source changed since the item was shared, so no link can carry "the same" item: a registry publishes the new version. */
export class LinkSourceChanged extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LinkSourceChanged';
  }
}

/** The one item a download link carries, read and frozen. Nothing of it is written until `keep` runs. */
export interface LinkSubject {
  readonly itemId: string;
  readonly version: number;
  /** True when no kept item has this item yet: `keep` writes it, unlisted. */
  readonly newItem: boolean;
  readonly kind: 'skill' | 'mcp';
  readonly name: string;
  readonly summary: string;
  readonly harness?: StoredSharedItem['harness'];
  readonly location: string;
  /** The digest of the shared copy: what the person previewed and confirms. */
  readonly contentDigest: string;
  readonly publishedAt: string;
  /** The shared copy, under the placeholder registry, item and version. */
  readonly shared: SharedRegistryItem;
  readonly problems: readonly RegistrySourceProblem[];
  readonly keep: (() => Promise<void>) | undefined;
}

/** An id of 128 random bits in the characters base64url writes — never the placeholder a shared copy is stored under. */
function randomId(crypto: RelayCrypto, prefix: 'cat_' | 'itm_'): string {
  const placeholder = prefix === 'cat_' ? NORMALISED_REGISTRY_ID : NORMALISED_ITEM_ID;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const bytes = crypto.randomBytes(16);
    const text = btoa(String.fromCharCode(...bytes))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '');
    if (`${prefix}${text}` !== placeholder) return `${prefix}${text}`;
  }
  throw new Error('The random source gave the placeholder id three times, so no id could be made.');
}

const instant = (ms: number): string => new Date(ms).toISOString();

/** A source with nothing to say about itself and no summary given: one-tap Add answers `review` instead of failing. */
class NeedsSummary extends RegistryRefusal {}

const sameSource = (left: ResolvedSource, right: ResolvedSource): boolean =>
  left.kind === 'skill'
    ? right.kind === 'skill' && left.path === right.path
    : left.kind === 'mcp'
      ? right.kind === 'mcp' && left.id === right.id
      : right.kind === left.kind && left.name === right.name;

/** The label cut by whole characters until `around(cut)` is a label the contract accepts (it counts UTF-16 units, not characters). */
function cutToFit(label: string, around: (cut: string) => string): string {
  const characters = Array.from(label);
  while (characters.length > 0 && !RegistryLabelSchema.safeParse(around(characters.join('').trimEnd())).success)
    characters.pop();
  return characters.join('').trimEnd();
}

/** The names the default registry may take, in order: "<label>'s skills", then the same with 2 to 9, each a valid label. */
export function defaultRegistryNames(label: string): readonly string[] {
  return [
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(number => {
      const tail = number === 1 ? "'s skills" : `'s skills ${number}`;
      return `${cutToFit(label, cut => `${cut}${tail}`)}${tail}`;
    }),
  ];
}

/** The name this machine gives itself as a publisher: one clean line, at most 80 characters. */
export function publisherLabel(name: string): string {
  const cleaned = Array.from(name.trim())
    .filter(character => RegistryLabelSchema.safeParse(character).success)
    .join('')
    .trim();
  const bounded = cutToFit(cleaned, cut => cut);
  return bounded === '' ? 'This machine' : bounded;
}

/** Who a signed copy is cut for: a member (or an owner export of a private registry) or a public guest. */
type RegistryAudience = 'members' | 'public';

export type PluginAuthorization = (previewId: `pcp_${string}`, digest: string) => void;

const holdsPlugin = (item: SharedRegistryItem): boolean =>
  (item.kind === 'plugin' || item.kind === 'tool') && item.package.parts.some(part => part.kind === 'plugin');

export class SharedRegistryService {
  #queue: Promise<unknown> = Promise.resolve();
  readonly #ledger: UndoLedger;
  readonly #codeReviews = new Map<string, { readonly id: `pcp_${string}`; readonly until: number }>();

  #authorizePlugin(item: SharedRegistryItem, binding: string, digest: string, authorize?: PluginAuthorization): void {
    if (!holdsPlugin(item)) return;
    if (authorize === undefined)
      throw new RegistryRefusal(
        'source_refused',
        'Publishing or exporting a plugin requires a fresh passkey confirmation.',
      );
    const now = this.deps.now();
    for (const [key, review] of this.#codeReviews) if (review.until <= now) this.#codeReviews.delete(key);
    const key = JSON.stringify([binding, digest]);
    let review = this.#codeReviews.get(key);
    if (review === undefined) {
      if (this.#codeReviews.size >= 128) this.#codeReviews.delete(this.#codeReviews.keys().next().value!);
      const bytes = this.deps.crypto.randomBytes(12);
      review = {
        id: `pcp_${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`,
        until: now + 120_000,
      };
      this.#codeReviews.set(key, review);
    }
    // The request has just been re-read and digest-bound. Hold its exact operation while the owner proves it.
    authorize(review.id, digest);
    this.#codeReviews.delete(key);
  }

  constructor(private readonly deps: SharedRegistryDeps) {
    this.#ledger = new UndoLedger(deps.crypto);
  }

  // ── Reads ──────────────────────────────────────────────────────────────────────────────────────

  /**
   * Every registry. Whether each source has changed is worked out only when asked: it re-reads every live
   * item's skill folder or MCP declaration, and the list is open to a ferret, which could ask in a loop.
   */
  async list(options: { readonly sourceState: boolean } = { sourceState: false }): Promise<OwnedRegistryList> {
    const identity = await this.#identity();
    const document = await this.#document();
    const registries: OwnedRegistry[] = [];
    for (const registry of document.registries)
      registries.push(await this.#owned(document, registry, identity, options.sourceState));
    return {
      publisher: identity.daemonId,
      ...(document.defaultRegistryId === undefined ? {} : { defaultRegistryId: document.defaultRegistryId }),
      registries,
    };
  }

  /** Every item this machine keeps, once, with the registries that list it. */
  async listItems(options: { readonly sourceState: boolean } = { sourceState: false }): Promise<OwnedSharedItemList> {
    const identity = await this.#identity();
    const document = await this.#document();
    const items: OwnedSharedItem[] = [];
    for (const item of document.items)
      items.push(await this.#sharedItem(document, identity, item, options.sourceState));
    return {
      publisher: identity.daemonId,
      ...(document.defaultRegistryId === undefined ? {} : { defaultRegistryId: document.defaultRegistryId }),
      items,
    };
  }

  async previewItem(registryId: string, request: RegistryItemPreviewRequest): Promise<RegistryItemPreview> {
    const identity = await this.#identity();
    const document = await this.#document();
    const registry = findRegistry(document, registryId);
    if ('itemId' in request) {
      const listed = registry.entries.find(entry => entry.itemId === request.itemId);
      if (listed === undefined || listed.withdrawnAt !== undefined)
        return await this.#reviewCurrent(registry, findItem(document, request.itemId));
    }
    const prepared =
      'itemId' in request
        ? await this.#prepare({ ...this.#listed(document, registry, request.itemId) })
        : await this.#prepare(sourcePreparation(document, registry, request));
    const preview = await this.#preview(identity, document, prepared);
    return { registryId: registry.id, ...preview, ...toolUpdateNotice(registry, request, prepared.existing, preview) };
  }

  /** One shared item, as the list shows it. */
  async getItem(itemId: string, options: { readonly sourceState: boolean }): Promise<OwnedSharedItem> {
    const identity = await this.#identity();
    const document = await this.#document();
    return await this.#sharedItem(document, identity, findItem(document, itemId), options.sourceState);
  }

  /** The version every registry that lists this item serves. */
  async currentOf(itemId: string): Promise<number> {
    return findItem(await this.#document(), itemId).current;
  }

  /** One frozen version in full: what an installer of exactly that version is shown, read from the kept copy. */
  async itemVersion(itemId: string, version: number): Promise<SharedItemVersionDetail> {
    const item = findItem(await this.#document(), itemId);
    const stored = this.#versionOfItem(item, version);
    const shared = await this.#sharedCopy(item, stored);
    return {
      itemId,
      version: stored.version,
      kind: item.kind,
      name: item.name,
      summary: stored.summary,
      ...(item.harness === undefined ? {} : { harness: item.harness }),
      size: stored.size,
      publishedAt: stored.publishedAt,
      ...(stored.retiredAt === undefined ? {} : { retiredAt: stored.retiredAt }),
      ...readPublisherItem(shared),
    };
  }

  /** What a person would read differently in version `to` than in version `from`. */
  async itemChanges(itemId: string, from: number, to: number): Promise<RegistryChanges> {
    const item = findItem(await this.#document(), itemId);
    const before = await this.#sharedCopy(item, this.#versionOfItem(item, from));
    const after = await this.#sharedCopy(item, this.#versionOfItem(item, to));
    return registryItemChanges(before, after);
  }

  /** The next version of an item, read from the source it remembers, with what would change from the current one. */
  async previewItemVersion(itemId: string): Promise<SharedItemPreview> {
    const identity = await this.#identity();
    const document = await this.#document();
    const item = findItem(document, itemId);
    return await this.#preview(identity, document, await this.#prepare({ item }));
  }

  #versionOfItem(item: StoredSharedItem, version: number): StoredVersion {
    const stored = item.versions.find(candidate => candidate.version === version);
    if (stored === undefined)
      throw new RegistryRefusal('version_unknown', `${item.name} has no version ${String(version)}.`);
    return stored;
  }

  /**
   * What the next version of an item (or a new item) would be: the candidate frozen from the source as it reads
   * now, its digest, and — against the CURRENT version, the one every registry serves — what changed.
   */
  async #preview(
    identity: RegistrySigningIdentity,
    document: RegistryDocument,
    prepared: Prepared,
  ): Promise<SharedItemPreview> {
    const item = freezeItem(
      this.#input(identity, NORMALISED_REGISTRY_ID, prepared, NORMALISED_ITEM_ID, prepared.version),
    );
    const print = await fingerprint(this.deps.crypto, item);
    const existing = prepared.existing;
    const current = existing === undefined ? undefined : currentVersion(existing);
    const same =
      existing === undefined
        ? undefined
        : [currentVersion(existing), ...existing.versions.toReversed()].find(
            version => version.contentDigest === print.contentDigest && canBeMadeCurrent(document, existing, version),
          );
    const retired =
      existing === undefined || same !== undefined
        ? undefined
        : existing.versions
            .toReversed()
            .find(version => version.retiredAt !== undefined && version.contentDigest === print.contentDigest);
    return {
      ...(existing === undefined ? {} : { itemId: existing.itemId }),
      kind: prepared.body.kind,
      name: prepared.name,
      summary: prepared.summary,
      ...(prepared.harness === undefined ? {} : { harness: prepared.harness }),
      location: prepared.location,
      version: prepared.version,
      ...(same === undefined ? {} : { sameAsVersion: same.version }),
      ...(retired === undefined ? {} : { sameAsRetiredVersion: retired.version }),
      digest: print.contentDigest,
      size: print.size,
      ...readPublisherItem(item),
      ...(prepared.sourceReview === undefined
        ? {}
        : {
            review: [...readPublisherItem(item).review.slice(0, 3), ...prepared.sourceReview],
            warnings: [...readPublisherItem(item).warnings, ...(prepared.sourceWarnings ?? [])],
          }),
      problems: prepared.problems,
      ...(existing === undefined || current === undefined
        ? {}
        : { changes: registryItemChanges(await this.#sharedCopy(existing, current), item) }),
    };
  }

  // ── Download links ─────────────────────────────────────────────────────────────────────────────

  /**
   * The one item a download link would carry, read and frozen, and NOTHING written: the preview calls this, and
   * a mint calls it and keeps the item only once the link store has accepted the upload.
   *
   * A kept item and version are named by `itemId` and `version`. A source is resolved to what this machine keeps:
   * no kept item has this source, so a new unlisted item at version 1; a kept item whose current version hashes
   * the same, so that item; otherwise `item_source_changed`, because publishing a version is a registry's act and
   * a link never makes one.
   */
  async linkSubject(
    selection: { readonly itemId: string; readonly version: number } | { readonly source: RegistryItemSource },
    summary?: string,
  ): Promise<LinkSubject> {
    const identity = await this.#identity();
    const document = await this.#document();
    if ('itemId' in selection) {
      const item = findItem(document, selection.itemId);
      if (item.kind === 'tool' || item.kind === 'plugin')
        throw new RegistryRefusal('source_refused', 'Share code plugins and tool bundles as a signed registry file.');
      const stored = this.#versionOfItem(item, selection.version);
      if (stored.retiredAt !== undefined)
        throw new RegistryRefusal('version_retired', `${item.name} version ${stored.version} was retired.`);
      const shared = await this.#sharedCopy(item, stored);
      return {
        itemId: item.itemId,
        version: stored.version,
        newItem: false,
        kind: item.kind,
        name: item.name,
        summary: stored.summary,
        ...(item.harness === undefined ? {} : { harness: item.harness }),
        location: stored.source.kind === 'skill' ? stored.source.path : stored.source.name,
        contentDigest: stored.contentDigest,
        publishedAt: stored.publishedAt,
        shared,
        problems: [],
        keep: undefined,
      };
    }
    const reference = await this.#resolve(selection.source);
    const kept = document.items.filter(candidate => sameSource(currentVersion(candidate).source, reference));
    const prepared = await this.#prepare({ reference, summary });
    if (prepared.body.kind === 'tool' || prepared.body.kind === 'plugin')
      throw new RegistryRefusal('source_refused', 'Share code plugins and tool bundles as a signed registry file.');
    const frozen = freezeItem(this.#input(identity, NORMALISED_REGISTRY_ID, prepared, NORMALISED_ITEM_ID, 1));
    const print = await fingerprint(this.deps.crypto, frozen);
    const same = kept.filter(candidate => currentVersion(candidate).contentDigest === print.contentDigest);
    if (kept.length > 0 && same.length === 0)
      throw new LinkSourceChanged(
        `${prepared.name} changed since it was shared. Publish a new version of it from a registry, then share that version.`,
      );
    const reused = same[0];
    if (same.length > 1)
      throw new RegistryRefusal(
        'source_ambiguous',
        `More than one kept item is ${prepared.name}. Share one by its version.`,
      );
    if (reused !== undefined)
      return await this.linkSubject({ itemId: reused.itemId, version: currentVersion(reused).version });
    const itemId = randomId(this.deps.crypto, 'itm_');
    const version = await this.#versionOf(frozen, prepared, itemId, 1, []);
    const now = instant(this.deps.now());
    return {
      itemId,
      version: 1,
      newItem: true,
      kind: prepared.body.kind,
      name: prepared.name,
      summary: prepared.summary,
      ...(prepared.harness === undefined ? {} : { harness: prepared.harness }),
      location: prepared.location,
      contentDigest: version.contentDigest,
      publishedAt: now,
      shared: sharedCopy(frozen),
      problems: prepared.problems,
      keep: () =>
        this.#serially(async () => {
          const writable = await this.#writable();
          if (writable.items.some(candidate => candidate.itemId === itemId)) return;
          const item: StoredSharedItem = {
            itemId,
            kind: prepared.body.kind,
            name: prepared.name,
            ...(prepared.harness === undefined ? {} : { harness: prepared.harness }),
            ownSummary: summary !== undefined,
            createdAt: now,
            current: 1,
            versions: [version.stored(now)],
          };
          await this.deps.blobs.put(version.contentDigest, version.text);
          await this.#commit(withUnlistedItem(writable, item));
        }),
    };
  }

  /** Whether this machine keeps this version of this item, unretired: what a pending public link needs before it is committed. */
  holdsLinkVersion(itemId: string, version: number): Promise<boolean> {
    // In the queue, so a retire already in flight finishes before this reads: it then sees the retired version.
    return this.#serially(async () => {
      const item = (await this.#writable()).items.find(candidate => candidate.itemId === itemId);
      const stored = item?.versions.find(candidate => candidate.version === version);
      return stored !== undefined && stored.retiredAt === undefined;
    });
  }

  // ── Registries ───────────────────────────────────────────────────────────────────────────────────

  create(request: CreateRegistryRequest): Promise<OwnedRegistry> {
    if (request.visibility === 'public') throw new RegistryRefusal('public_unavailable', REGISTRY_PUBLIC_UNAVAILABLE);
    return this.#serially(async () => {
      const identity = await this.#identity();
      const id = randomId(this.deps.crypto, 'cat_');
      const next = withRegistry(await this.#writable(), {
        id,
        name: request.name,
        description: request.description ?? '',
        publisherName: publisherLabel(this.deps.identity.publisherName()),
        now: instant(this.deps.now()),
      });
      await this.#commit(next);
      return await this.#owned(next, findRegistry(next, id), identity);
    });
  }

  update(registryId: string, request: UpdateRegistryRequest): Promise<OwnedRegistry> {
    if (request.visibility === 'public') throw new RegistryRefusal('public_unavailable', REGISTRY_PUBLIC_UNAVAILABLE);
    return this.#serially(async () => {
      const identity = await this.#identity();
      const document = await this.#writable();
      const patched = withRegistryPatch(document, registryId, request, instant(this.deps.now()));
      const next = request.role === 'default' ? withDefault(patched, registryId) : patched;
      if (next !== document) await this.#commit(next);
      if (request.visibility === 'members') this.deps.guests?.closeRegistry(registryId);
      return await this.#owned(next, findRegistry(next, registryId), identity);
    });
  }

  readonly #publicIds = new Set<string>();
  #documentGeneration = 0;

  publicGeneration(): number {
    return this.#documentGeneration;
  }

  publicRegistryNow(registryId: string): boolean {
    return this.#publicIds.has(registryId);
  }

  /** When {@link #publicIds} last came from the file or from an owner write; undefined while it is not known. */
  #visibilityAt: number | undefined;
  /** When the last refresh of {@link #publicIds} failed; undefined once one has succeeded. */
  #visibilityFailedAt: number | undefined;
  #visibilityRefreshing = false;
  #visibilityBoot: Promise<void> | undefined;

  #rememberPublic(document: RegistryDocument): void {
    this.#publicIds.clear();
    for (const registry of document.registries) if (registry.visibility === 'public') this.#publicIds.add(registry.id);
    this.#visibilityAt = this.deps.now();
    this.#visibilityFailedAt = undefined;
  }

  /**
   * Learns which registries are public, once, before the first guest is accepted: the daemon calls it at start so a
   * handshake never has to be the one that reads the file. It never fails (an unreadable file leaves nothing public and
   * starts the failure cooldown) and every call shares the one read.
   */
  initPublicVisibility(): Promise<void> {
    this.#visibilityBoot ??= this.#committed().then(
      () => undefined,
      () => undefined,
    );
    return this.#visibilityBoot;
  }

  /**
   * Whether a guest may be seated for this registry. A handshake NEVER reads or validates the registries file: it
   * answers from what is already known, which every owner write updates directly. Only when that has gone
   * {@link PUBLIC_ANSWER_TTL_MS} without being confirmed does one shared refresh start in the background (the answer
   * given now is the known one), and after a failed refresh nothing is public and no further try is made for
   * {@link VISIBILITY_FAILURE_COOLDOWN_MS}, so a flood of strangers costs at most one read per cooldown.
   */
  async publicRegistry(registryId: string): Promise<boolean> {
    if (this.#visibilityBoot !== undefined) await this.#visibilityBoot;
    const now = this.deps.now();
    if (this.#visibilityAt === undefined || now - this.#visibilityAt >= PUBLIC_ANSWER_TTL_MS)
      this.#refreshPublicVisibility(now);
    return this.#publicIds.has(registryId);
  }

  #refreshPublicVisibility(now: number): void {
    if (this.#visibilityRefreshing) return;
    if (this.#visibilityFailedAt !== undefined && now - this.#visibilityFailedAt < VISIBILITY_FAILURE_COOLDOWN_MS)
      return;
    this.#visibilityRefreshing = true;
    const done = (): void => {
      this.#visibilityRefreshing = false;
    };
    this.#committed().then(done, done);
  }

  setVisibility(registryId: string, visibility: 'members' | 'public'): Promise<OwnedRegistry> {
    return this.#serially(async () => {
      const identity = await this.#identity();
      const document = await this.#writable();
      const next = withRegistryPatch(document, registryId, { visibility }, instant(this.deps.now()));
      if (next !== document) await this.#commit(next);
      if (visibility === 'members') this.deps.guests?.closeRegistry(registryId);
      return await this.#owned(next, findRegistry(next, registryId), identity);
    });
  }

  remove(registryId: string): Promise<DeletedRegistry> {
    return this.#serially(async () => {
      const next = withoutRegistry(await this.#writable(), registryId);
      // BEFORE the registry's own file changes: a failure in between leaves people without a registry that still
      // exists, never holding a name for one that is gone.
      await this.deps.membership?.forgetRegistry(registryId);
      await this.#commit(next);
      this.deps.guests?.closeRegistry(registryId);
      return { registryId };
    });
  }

  // ── Items ──────────────────────────────────────────────────────────────────────────────────────

  addItem(
    registryId: string,
    request: AddRegistryItemRequest,
    authorize?: PluginAuthorization,
  ): Promise<PublishedRegistryItem> {
    if ('itemId' in request) return this.#addExisting(registryId, request.itemId, request.version, authorize);
    return this.#serially(async () => {
      const identity = await this.#identity();
      const document = await this.#writable();
      const registry = findRegistry(document, registryId);
      const prepared = await this.#prepare(sourcePreparation(document, registry, request));
      if (prepared.existing !== undefined) {
        const listed = this.#listed(document, registry, prepared.existing.itemId);
        const next = await this.#publish(identity, document, listed, request.digest, prepared, authorize);
        return await this.#published(next, identity, findRegistry(next, registryId), prepared.existing.itemId);
      }
      await this.#bind(identity, prepared, request.digest);
      this.#authorizePlugin(
        freezeItem(this.#input(identity, registry.id, prepared, NORMALISED_ITEM_ID, 1)),
        `add:${registryId}:${prepared.name}`,
        request.digest,
        authorize,
      );
      const itemId = randomId(this.deps.crypto, 'itm_');
      const version = await this.#version(identity, registry.id, prepared, itemId, 1, [registry.id]);
      const now = instant(this.deps.now());
      const item: StoredSharedItem = {
        itemId,
        kind: prepared.body.kind,
        name: prepared.name,
        ...(prepared.harness === undefined ? {} : { harness: prepared.harness }),
        ownSummary: prepared.ownSummary,
        createdAt: now,
        current: 1,
        versions: [version.stored(now)],
      };
      const next = withNewItem(document, registryId, item, now);
      await this.deps.blobs.put(version.contentDigest, version.text);
      await this.#commit(next);
      return await this.#published(next, identity, findRegistry(next, registryId), itemId);
    });
  }

  #addExisting(
    registryId: string,
    itemId: string,
    version: number,
    authorize?: PluginAuthorization,
  ): Promise<PublishedRegistryItem> {
    return this.#serially(async () => {
      const identity = await this.#identity();
      const document = await this.#writable();
      const registry = findRegistry(document, registryId);
      const item = findItem(document, itemId);
      const next = await this.#listExisting(document, registry.id, item, version);
      const stored = this.#versionOfItem(item, version);
      this.#authorizePlugin(
        await this.#sharedCopy(item, stored),
        `list:${registryId}:${itemId}`,
        stored.contentDigest,
        authorize,
      );
      await this.#commit(next);
      return await this.#published(next, identity, findRegistry(next, registryId), itemId);
    });
  }

  /** An item this machine keeps, listed by one more registry (or again): every version bound for it, current as the floor. */
  async #listExisting(
    document: RegistryDocument,
    registryId: string,
    item: StoredSharedItem,
    version: number,
  ): Promise<RegistryDocument> {
    const registry = findRegistry(document, registryId);
    const bindings: Record<number, RegistryBinding> = {};
    if (!registry.entries.some(candidate => candidate.itemId === item.itemId))
      for (const stored of item.versions) {
        const shared = await this.#sharedCopy(item, stored);
        const own = await canonicalOrRefuse(
          this.deps.crypto,
          itemForRegistry(shared, { registryId, itemId: item.itemId, itemVersion: stored.version }),
        );
        bindings[stored.version] = { digest: own.digest, size: own.size };
      }
    return withListedItem(document, registryId, item.itemId, version, bindings, instant(this.deps.now()));
  }

  // ── One-tap Add, and Undo ──────────────────────────────────────────────────────────────────────

  /**
   * Lists a source or a kept item in the default registry, only if it is CLEAN, and says how to take it back.
   * Clean is decided here, from the one frozen object that is stored: any warning, any file left out, a missing
   * summary, or a kept version with warnings answers `review` and writes nothing.
   */
  quickAdd(caller: string, request: QuickAddRequest): Promise<QuickAddAnswer> {
    return this.#serially(async () => {
      const identity = await this.#identity();
      const document = await this.#writable();
      const reference = 'source' in request ? await this.#resolve(request.source) : undefined;
      const matches =
        'itemId' in request
          ? [findItem(document, request.itemId)]
          : document.items.filter(item => sameSource(currentVersion(item).source, reference as ResolvedSource));
      if (matches.length > 1)
        throw new RegistryRefusal(
          'source_ambiguous',
          `More than one kept item is this source: ${matches.map(item => item.itemId).join(', ')}. Name one by its itemId.`,
        );
      const kept = matches[0];
      return kept === undefined
        ? await this.#quickAddNew(caller, identity, document, reference as ResolvedSource)
        : await this.#quickAddKept(caller, identity, document, kept);
    });
  }

  async #quickAddNew(
    caller: string,
    identity: RegistrySigningIdentity,
    document: RegistryDocument,
    reference: ResolvedSource,
  ): Promise<QuickAddAnswer> {
    let prepared: Prepared;
    try {
      prepared = await this.#prepare({ reference });
    } catch (error) {
      if (error instanceof NeedsSummary) return { outcome: 'review', reasons: ['needs-summary'] };
      throw error;
    }
    const frozen = freezeItem(this.#input(identity, NORMALISED_REGISTRY_ID, prepared, NORMALISED_ITEM_ID, 1));
    const reading = readPublisherItem(frozen);
    const reasons = [
      ...(reading.warnings.length > 0 ? (['warnings'] as const) : []),
      ...(prepared.problems.length > 0 ? (['problems'] as const) : []),
    ];
    if (reasons.length > 0) {
      const print = await fingerprint(this.deps.crypto, frozen);
      return {
        outcome: 'review',
        reasons,
        preview: {
          kind: prepared.body.kind,
          name: prepared.name,
          summary: prepared.summary,
          ...(prepared.harness === undefined ? {} : { harness: prepared.harness }),
          location: prepared.location,
          version: 1,
          digest: print.contentDigest,
          size: print.size,
          ...reading,
          problems: prepared.problems,
        },
      };
    }
    const target = this.#defaultRegistry(document);
    const itemId = randomId(this.deps.crypto, 'itm_');
    const version = await this.#versionOf(frozen, prepared, itemId, 1, [target.registryId]);
    const now = instant(this.deps.now());
    const item: StoredSharedItem = {
      itemId,
      kind: prepared.body.kind,
      name: prepared.name,
      ...(prepared.harness === undefined ? {} : { harness: prepared.harness }),
      ownSummary: prepared.ownSummary,
      createdAt: now,
      current: 1,
      versions: [version.stored(now)],
    };
    const next = withNewItem(target.document, target.registryId, item, now);
    await this.deps.blobs.put(version.contentDigest, version.text);
    await this.#commit(next);
    return this.#added(caller, next, target, item, { newItem: true, sourceChanged: false, relisted: false });
  }

  async #quickAddKept(
    caller: string,
    identity: RegistrySigningIdentity,
    document: RegistryDocument,
    kept: StoredSharedItem,
  ): Promise<QuickAddAnswer> {
    const own = document.registries
      .find(registry => registry.id === document.defaultRegistryId)
      ?.entries.find(entry => entry.itemId === kept.itemId);
    if (own !== undefined && own.withdrawnAt === undefined && document.defaultRegistryId !== undefined)
      return {
        outcome: 'already',
        registryId: document.defaultRegistryId,
        itemId: kept.itemId,
        itemVersion: kept.current,
      };
    const shared = await this.#sharedCopy(kept, currentVersion(kept));
    if (readPublisherItem(shared).warnings.length > 0)
      return { outcome: 'review', reasons: ['warnings'], preview: await this.#currentPreview(kept) };
    const target = this.#defaultRegistry(document);
    const next = await this.#listExisting(target.document, target.registryId, kept, kept.current);
    const { state } = await this.#sourceState(identity, kept, {
      itemId: kept.itemId,
      addedAt: instant(this.deps.now()),
      sinceVersion: 1,
    });
    await this.#commit(next);
    return this.#added(caller, next, target, kept, {
      newItem: false,
      sourceChanged: state === 'changed',
      relisted: own !== undefined,
    });
  }

  #added(
    caller: string,
    next: RegistryDocument,
    target: { readonly registryId: string; readonly created: boolean },
    item: StoredSharedItem,
    how: { readonly newItem: boolean; readonly sourceChanged: boolean; readonly relisted: boolean },
  ): QuickAddAnswer {
    const registry = findRegistry(next, target.registryId);
    const stored = itemOf(next, item.itemId);
    const current = currentVersion(stored);
    const now = this.deps.now();
    const undo = this.#ledger.issue(
      {
        registryId: registry.id,
        itemId: item.itemId,
        revisionAfterAdd: registry.revision,
        createdItem: how.newItem,
        createdRegistry: target.created,
        relisted: how.relisted,
      },
      caller,
      now,
    );
    return {
      outcome: 'added',
      registry: { registryId: registry.id, name: registry.name, revision: registry.revision, created: target.created },
      itemId: item.itemId,
      itemVersion: current.version,
      digest: bindingOf(current, registry.id).digest,
      newItem: how.newItem,
      sourceChanged: how.sourceChanged,
      undo: { token: undo.token, expiresAt: instant(undo.expiresAt) },
    };
  }

  /** The default registry, or the document with the one this machine would make: "<label>'s skills", numbered when taken. */
  #defaultRegistry(document: RegistryDocument): {
    readonly document: RegistryDocument;
    readonly registryId: string;
    readonly created: boolean;
  } {
    if (document.defaultRegistryId !== undefined)
      return { document, registryId: document.defaultRegistryId, created: false };
    const label = publisherLabel(this.deps.identity.publisherName());
    const name = defaultRegistryNames(label).find(
      candidate => !document.registries.some(registry => registry.name === candidate),
    );
    if (name === undefined)
      throw new RegistryRefusal(
        'name_taken',
        'Every name for the default registry is taken. Name one of your registries the default.',
      );
    const id = randomId(this.deps.crypto, 'cat_');
    const made = withRegistry(document, {
      id,
      name,
      description: '',
      publisherName: label,
      now: instant(this.deps.now()),
    });
    return { document: withDefault(made, id), registryId: id, created: true };
  }

  /** Takes an add back while its token holds: out with no trace if nobody was shown it and the registry is not public, else withdrawn as usual. */
  undoQuickAdd(caller: string, token: string): Promise<QuickAddUndone> {
    return this.#serially(async () => {
      const record = this.#ledger.peek(token, caller, this.deps.now());
      const gone = () =>
        new RegistryRefusal(
          'undo_expired',
          'That Undo has run out, or was already used. Withdraw the item from the registry instead.',
        );
      if (record === undefined) throw gone();
      const document = await this.#writable();
      const registry = document.registries.find(candidate => candidate.id === record.registryId);
      const entry = registry?.entries.find(candidate => candidate.itemId === record.itemId);
      if (registry === undefined || entry === undefined || entry.withdrawnAt !== undefined) {
        this.#ledger.spend(token);
        throw gone();
      }
      const now = instant(this.deps.now());
      // A PUBLIC registry never retracts: a guest read runs off the committed snapshot while this write is pending and
      // is not seen by the signing ledger, so a trace-free Undo could erase a listing a stranger already received.
      const retract =
        registry.visibility !== 'public' &&
        !record.relisted &&
        registry.revision === record.revisionAfterAdd &&
        !this.#ledger.wasSigned(registry.id, registry.revision);
      if (retract) {
        const taken = withoutEntry(document, registry.id, record.itemId, now, record.createdItem);
        await this.#commit(taken.document);
        this.#ledger.spend(token);
        return {
          registryId: registry.id,
          itemId: record.itemId,
          mode: 'retracted',
          revision: findRegistry(taken.document, registry.id).revision,
          itemRemoved: taken.itemRemoved,
        };
      }
      const next = withWithdrawn(document, registry.id, record.itemId, now);
      await this.#commit(next);
      this.#ledger.spend(token);
      return {
        registryId: registry.id,
        itemId: record.itemId,
        mode: 'withdrawn',
        revision: findRegistry(next, registry.id).revision,
        itemRemoved: false,
      };
    });
  }

  /** A new version through one registry: the same publish as {@link publishItemVersion}, for an item this registry lists live. */
  publishVersion(
    registryId: string,
    itemId: string,
    request: { readonly digest: string },
    authorize?: PluginAuthorization,
  ): Promise<PublishedRegistryItem> {
    return this.#serially(async () => {
      const identity = await this.#identity();
      const document = await this.#writable();
      const registry = findRegistry(document, registryId);
      const next = await this.#publish(
        identity,
        document,
        this.#listed(document, registry, itemId),
        request.digest,
        undefined,
        authorize,
      );
      return await this.#published(next, identity, findRegistry(next, registryId), itemId);
    });
  }

  /**
   * A new version of a shared item, which every registry that lists it live serves from now on, each rising a
   * revision in the one write. Only if the source still hashes to `digest`.
   */
  publishItemVersion(
    itemId: string,
    request: { readonly digest: string },
    authorize?: PluginAuthorization,
  ): Promise<PublishedSharedItem> {
    return this.#serially(async () => {
      const identity = await this.#identity();
      const document = await this.#writable();
      const next = await this.#publish(
        identity,
        document,
        { item: findItem(document, itemId) },
        request.digest,
        undefined,
        authorize,
      );
      const stored = itemOf(next, itemId);
      const current = currentVersion(stored);
      return {
        itemId,
        itemVersion: current.version,
        current: stored.current,
        registries: next.registries.flatMap(registry =>
          liveEntries(registry).some(entry => entry.itemId === itemId)
            ? [{ registryId: registry.id, revision: registry.revision, digest: bindingOf(current, registry.id).digest }]
            : [],
        ),
        item: await this.#sharedItem(next, identity, stored, true),
      };
    });
  }

  /**
   * Makes a kept version the one every live registry serves, each rising a revision in the one write. Only if `from` is
   * still the current version, the version is not retired, and no live registry joined after it (see `withCurrentVersion`).
   */
  makeCurrent(
    itemId: string,
    request: { readonly version: number; readonly from: number },
    authorize?: PluginAuthorization,
  ): Promise<PublishedSharedItem> {
    return this.#serially(async () => {
      const identity = await this.#identity();
      const document = await this.#writable();
      const item = findItem(document, itemId);
      const target = this.#versionOfItem(item, request.version);
      this.#authorizePlugin(
        await this.#sharedCopy(item, target),
        `current:${itemId}:${request.from}:${request.version}`,
        target.contentDigest,
        authorize,
      );
      const next = withCurrentVersion(document, itemId, request.version, request.from, instant(this.deps.now()));
      await this.#commit(next);
      const stored = itemOf(next, itemId);
      const current = currentVersion(stored);
      return {
        itemId,
        itemVersion: current.version,
        current: stored.current,
        registries: next.registries.flatMap(registry =>
          liveEntries(registry).some(entry => entry.itemId === itemId)
            ? [{ registryId: registry.id, revision: registry.revision, digest: bindingOf(current, registry.id).digest }]
            : [],
        ),
        item: await this.#sharedItem(next, identity, stored, true),
      };
    });
  }

  /**
   * Retires a version, or brings it back. Every live registry rises a revision (the version list it signs changes);
   * asking for the state it is already in writes nothing.
   */
  setRetired(itemId: string, version: number, retired: boolean): Promise<RetiredVersion> {
    return this.#serially(async () => {
      const document = await this.#writable();
      if (retired) await this.#refuseLinked(document, itemId, version);
      const next = withRetired(document, itemId, version, retired, instant(this.deps.now()));
      if (next !== document) await this.#commit(next);
      const stored = itemOf(next, itemId).versions.find(candidate => candidate.version === version) as StoredVersion;
      return {
        itemId,
        version,
        ...(stored.retiredAt === undefined ? {} : { retiredAt: stored.retiredAt }),
        changed: next !== document,
        registries: revisionsOf(next, itemId),
      };
    });
  }

  /**
   * Re-reads the source, refuses unless it still hashes to the digest the person previewed, and writes the next
   * version: refused when it is the same as the current one (`nothing_to_publish`) or as an older one
   * (`same_as_version`) that make-current would accept. The document comes back with every live registry bumped.
   */
  async #publish(
    identity: RegistrySigningIdentity,
    document: RegistryDocument,
    listed: { readonly item: StoredSharedItem; readonly entry?: RegistryEntry },
    digest: string,
    candidate?: Prepared,
    authorize?: PluginAuthorization,
  ): Promise<RegistryDocument> {
    const { item } = listed;
    const prepared = candidate ?? (await this.#prepare(listed));
    await this.#bind(identity, prepared, digest);
    this.#authorizePlugin(
      freezeItem(this.#input(identity, NORMALISED_REGISTRY_ID, prepared, item.itemId, prepared.version)),
      `publish:${item.itemId}`,
      digest,
      authorize,
    );
    const version = await this.#version(
      identity,
      NORMALISED_REGISTRY_ID,
      prepared,
      item.itemId,
      prepared.version,
      registriesListing(document, item.itemId).map(other => other.id),
    );
    const current = currentVersion(item);
    if (version.contentDigest === current.contentDigest) {
      if (candidate !== undefined) return document;
      throw new RegistryRefusal(
        'nothing_to_publish',
        `${item.name} has not changed since version ${current.version}, so there is nothing new to publish.`,
      );
    }
    // Only a version make-current would accept is a version to point back to: a retired one, or one a registry that
    // joined later may not serve, is published again as a new number instead, so the two never refuse each other.
    const same = item.versions.find(
      other => other.contentDigest === version.contentDigest && canBeMadeCurrent(document, item, other),
    );
    if (same !== undefined)
      throw new RegistryRefusal(
        'same_as_version',
        `${item.name} is exactly version ${same.version} again. Make that version current instead of publishing it as a new one.`,
      );
    const now = instant(this.deps.now());
    const next = withPublishedVersion(document, item.itemId, version.stored(now), now);
    await this.deps.blobs.put(version.contentDigest, version.text);
    await this.#commit(next);
    return next;
  }

  withdraw(registryId: string, itemId: string): Promise<WithdrawnRegistryItem> {
    return this.#serially(async () => {
      const next = withWithdrawn(await this.#writable(), registryId, itemId, instant(this.deps.now()));
      await this.#commit(next);
      const registry = findRegistry(next, registryId);
      return {
        registryId,
        itemId,
        revision: registry.revision,
        withdrawnAt: findEntry(registry, itemId).withdrawnAt as string,
      };
    });
  }

  // ── Export ─────────────────────────────────────────────────────────────────────────────────────

  exportRegistry(
    registryId: string,
    request: ExportRegistryRequest,
    authorize?: PluginAuthorization,
  ): Promise<SharedRegistryFile> {
    return this.#serially(() => this.#export(registryId, request, authorize));
  }

  async #export(
    registryId: string,
    request: ExportRegistryRequest,
    authorize?: PluginAuthorization,
  ): Promise<SharedRegistryFile> {
    const identity = await this.#identity();
    const document = await this.#writable();
    const registry = findRegistry(document, registryId);
    if (request.revision !== undefined && request.revision !== registry.revision)
      throw new RegistryRefusal(
        'changed_since_preview',
        'This registry changed after review; preview the export again before signing.',
      );
    const live = liveEntries(registry);
    const chosen = new Set(request.itemIds ?? live.map(entry => entry.itemId));
    for (const itemId of chosen) {
      if (findEntry(registry, itemId).withdrawnAt !== undefined)
        throw new RegistryRefusal(
          'item_withdrawn',
          `${itemOf(document, itemId).name} was withdrawn, so it cannot be exported.`,
        );
    }
    const items: SharedRegistryItem[] = [];
    for (const entry of live)
      if (chosen.has(entry.itemId)) {
        const item = itemOf(document, entry.itemId);
        items.push(await this.#frozen(registry.id, item, currentVersion(item)));
      }
    const plugins = items.filter(holdsPlugin);
    if (plugins.length > 0) {
      const preview = {
        registryId,
        revision: registry.revision,
        mode: request.itemIds === undefined ? 'full' : 'partial',
        items: await Promise.all(
          items.map(async item => ({
            id: item.itemId,
            digest: (await canonicalOrRefuse(this.deps.crypto, item)).digest,
          })),
        ),
      };
      const bytes = await this.deps.crypto.sha256(new TextEncoder().encode(JSON.stringify(preview)));
      const digest = `sha256:${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`;
      this.#authorizePlugin(plugins[0]!, `export:${registryId}`, digest, authorize);
    }
    const signed = await this.#signedManifest(
      document,
      identity,
      registry,
      request.itemIds === undefined ? undefined : chosen,
      // An owner export keeps the registry's standing, so a public registry opened as a file keeps public intake rules.
      registry.visibility,
    );
    const parsed = SharedRegistryFileSchema.safeParse({
      format: SHARED_REGISTRY_FILE_FORMAT,
      version: 1,
      exportedAt: registry.issuedAt,
      signedManifest: signed,
      items,
    });
    if (!parsed.success)
      throw new RegistryRefusal(
        'export_failed',
        `The registry file could not be made: ${parsed.error.issues[0]?.message ?? 'it is malformed'}.`,
      );
    const limit = this.deps.exportMaxBytes ?? SHARED_REGISTRY_FILE_MAX_BYTES;
    if (new TextEncoder().encode(JSON.stringify(parsed.data)).length > limit)
      throw new RegistryRefusal(
        'export_too_big',
        `This registry file would be larger than ${Math.round(limit / 1024 / 1024)} MiB, which is more than a reader will open. Export fewer items.`,
      );
    const verified = await verifySharedRegistryFile(this.deps.crypto, parsed.data);
    if (!verified.ok)
      throw new RegistryRefusal(
        'export_failed',
        `The registry file did not verify before it was handed over: ${verified.reason}`,
      );
    return parsed.data;
  }

  #publicIn(document: RegistryDocument, registryId: string, itemId?: string): RegistryDocument {
    const registry = document.registries.find(
      registry => registry.id === registryId && registry.visibility === 'public',
    );
    if (registry === undefined) throw new RegistryRefusal('registry_unknown', 'there is no such registry');
    if (itemId !== undefined && document.items.find(item => item.itemId === itemId)?.kind === 'plugin')
      throw new RegistryRefusal('item_unknown', 'this registry does not offer that');
    return document;
  }

  /**
   * What a guest's signed answers are kept for, so a flood of strangers asks the owner's write queue to sign once. An
   * entry is only ever the answer for the document as it stands: every write drops them all, and this bounds how long
   * an answer outlives a change in the parts it was checked against.
   */
  readonly #publicAnswers = new Map<string, { readonly at: number; readonly signed: unknown }>();

  #publicAnswer<T>(key: string): T | undefined {
    const held = this.#publicAnswers.get(key);
    if (held === undefined) return undefined;
    if (this.deps.now() - held.at < PUBLIC_ANSWER_TTL_MS) return held.signed as T;
    this.#publicAnswers.delete(key);
    return undefined;
  }

  #rememberPublicAnswer(key: string, generation: number, signed: unknown): void {
    if (generation !== this.#documentGeneration) return;
    if (this.#publicAnswers.size >= MAX_PUBLIC_ANSWERS) this.#publicAnswers.clear();
    this.#publicAnswers.set(key, { at: this.deps.now(), signed });
  }

  /** The revision a guest's manifest would be signed at, from the committed snapshot: no write queue and no signing. */
  async publicManifestRevision(registryId: string): Promise<number> {
    const document = this.#publicIn(await this.#committed(), registryId);
    return findRegistry(document, registryId).revision;
  }

  publicManifest(registryId: string): Promise<SignedRegistryManifest> {
    const key = `manifest:${registryId}`;
    const held = this.#publicAnswer<SignedRegistryManifest>(key);
    if (held !== undefined && this.publicRegistryNow(registryId)) return Promise.resolve(held);
    return this.#guestRead(key, true, async document => {
      const identity = await this.#identity();
      this.#publicIn(document, registryId);
      const chosen = new Set(document.items.filter(item => item.kind !== 'plugin').map(item => item.itemId));
      return await this.#signedManifest(document, identity, findRegistry(document, registryId), chosen, 'public');
    });
  }

  async publicVersionsRevision(registryId: string, itemId: string): Promise<number> {
    const document = this.#publicIn(await this.#committed(), registryId, itemId);
    return this.#versionsRevisionIn(document, registryId, itemId);
  }

  publicVersions(registryId: string, itemId: string): Promise<SignedRegistryItemVersions> {
    const key = `versions:${registryId}:${itemId}`;
    const held = this.#publicAnswer<SignedRegistryItemVersions>(key);
    if (held !== undefined && this.publicRegistryNow(registryId)) return Promise.resolve(held);
    return this.#guestRead(key, true, async document => {
      const identity = await this.#identity();
      this.#publicIn(document, registryId, itemId);
      return await this.#signVersions(document, identity, registryId, itemId);
    });
  }

  /** One frozen version a guest asked for. Coalesced and bounded like the signed answers, never kept (an item is large). */
  publicItem(registryId: string, itemId: string, version: number): Promise<SharedRegistryItem> {
    return this.#guestRead(`item:${registryId}:${itemId}:${String(version)}`, false, async document => {
      this.#publicIn(document, registryId, itemId);
      return await this.#frozenIn(document, registryId, itemId, version);
    });
  }

  // ── Guest reads ────────────────────────────────────────────────────────────────────────────────

  #snapshot: { readonly generation: number; readonly at: number; readonly document: RegistryDocument } | undefined;
  #snapshotRead: { readonly generation: number; readonly promise: Promise<RegistryDocument> } | undefined;
  readonly #flights = new Map<string, Promise<unknown>>();
  #guestReading = 0;
  readonly #guestWaiting: Array<() => void> = [];

  /**
   * The registries as they were last committed, for everything a guest asks. A guest read is never a write: it does not
   * take the owner's queue, and it does not read the file again for each stranger. The snapshot is the document for one
   * write generation, dropped by every write and kept at most {@link PUBLIC_ANSWER_TTL_MS}; a miss is ONE read that every
   * caller of that generation shares.
   */
  async #committed(): Promise<RegistryDocument> {
    const generation = this.#documentGeneration;
    const held = this.#snapshot;
    if (held !== undefined && held.generation === generation && this.deps.now() - held.at < PUBLIC_ANSWER_TTL_MS)
      return held.document;
    if (this.#snapshotRead?.generation === generation) return await this.#snapshotRead.promise;
    const promise = this.#document().then(
      document => {
        if (generation === this.#documentGeneration) this.#snapshot = { generation, at: this.deps.now(), document };
        return document;
      },
      (error: unknown) => {
        this.#snapshot = undefined;
        throw error;
      },
    );
    const read = { generation, promise };
    this.#snapshotRead = read;
    const done = (): void => {
      if (this.#snapshotRead === read) this.#snapshotRead = undefined;
    };
    promise.then(done, done);
    return await promise;
  }

  /** Runs one guest computation with at most {@link GUEST_READ_CONCURRENCY} at a time and {@link GUEST_READ_QUEUE} waiting. */
  async #boundedGuestRead<T>(run: () => Promise<T>): Promise<T> {
    if (this.#guestReading >= GUEST_READ_CONCURRENCY) {
      if (this.#guestWaiting.length >= GUEST_READ_QUEUE) throw new PublicReadBusy();
      // The finishing read hands its place straight to the next one, so the count never dips below what is running.
      await new Promise<void>(resolve => this.#guestWaiting.push(resolve));
    } else this.#guestReading += 1;
    try {
      return await run();
    } finally {
      const next = this.#guestWaiting.shift();
      if (next === undefined) this.#guestReading -= 1;
      else next();
    }
  }

  /**
   * A guest's cache miss, computed on the committed snapshot and never on the owner's write queue. Concurrent misses for
   * the same answer at the same generation share ONE computation. An answer a write superseded while it was being made
   * is discarded and made again from the new document, a few times at most; it is neither kept nor handed on.
   */
  async #guestRead<T>(key: string, remember: boolean, compute: (document: RegistryDocument) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < GUEST_READ_ATTEMPTS; attempt += 1) {
      const generation = this.#documentGeneration;
      const flightKey = `${String(generation)}|${key}`;
      let flight = this.#flights.get(flightKey) as Promise<T> | undefined;
      if (flight === undefined) {
        const started: Promise<T> = this.#boundedGuestRead(async () => await compute(await this.#committed()));
        flight = started;
        this.#flights.set(flightKey, started);
        const settled = (): void => {
          if (this.#flights.get(flightKey) === started) this.#flights.delete(flightKey);
        };
        started.then(settled, settled);
      }
      const value = await flight;
      if (generation !== this.#documentGeneration) continue;
      if (remember) this.#rememberPublicAnswer(key, generation, value);
      return value;
    }
    throw new PublicReadBusy();
  }

  // ── What a member reads ────────────────────────────────────────────────────────────────────────

  /** The registry's signed manifest as it stands, made exactly as an export makes it. */
  signedManifest(registryId: string): Promise<SignedRegistryManifest> {
    return this.#serially(async () => {
      const identity = await this.#identity();
      const document = await this.#writable();
      return await this.#signedManifest(document, identity, findRegistry(document, registryId), undefined, 'members');
    });
  }

  /**
   * The revision a member's version list would be signed at, from a plain read: no write queue, no signing, nothing
   * noted. The item route asks first so a poll that has nothing new costs a read; `item_unknown` when the registry does
   * not offer the item (it never listed it, or withdrew it).
   */
  async versionsRevision(registryId: string, itemId: string): Promise<number> {
    return this.#versionsRevisionIn(await this.#document(), registryId, itemId);
  }

  #versionsRevisionIn(document: RegistryDocument, registryId: string, itemId: string): number {
    const registry = findRegistry(document, registryId);
    const entry = findEntry(registry, itemId);
    if (entry.withdrawnAt !== undefined)
      throw new RegistryRefusal('item_unknown', `${registry.name} does not offer ${itemId}.`);
    return registry.revision;
  }

  /**
   * The versions of one item this registry offers, signed as of the manifest's revision. Made from the same document read
   * as the manifest, so the two always agree: the revision and instant are the registry's, the current version is its line's.
   */
  signedVersions(registryId: string, itemId: string): Promise<SignedRegistryItemVersions> {
    return this.#serially(async () => {
      const identity = await this.#identity();
      return await this.#signVersions(await this.#writable(), identity, registryId, itemId);
    });
  }

  async #signVersions(
    document: RegistryDocument,
    identity: RegistrySigningIdentity,
    registryId: string,
    itemId: string,
  ): Promise<SignedRegistryItemVersions> {
    {
      const registry = findRegistry(document, registryId);
      const entry = findEntry(registry, itemId);
      const item = itemOf(document, itemId);
      if (entry.withdrawnAt !== undefined)
        throw new RegistryRefusal('item_unknown', `${item.name} is not offered by ${registry.name}.`);
      const versions: SharedRegistryItemVersions = {
        format: SHARED_REGISTRY_VERSIONS_FORMAT,
        version: 1,
        publisher: identity.daemonId,
        registryId: registry.id,
        itemId,
        revision: registry.revision,
        issuedAt: registry.issuedAt,
        current: item.current,
        offered: offeredVersions(item, entry).map(stored => {
          const binding = bindingOf(stored, registry.id);
          return {
            version: stored.version,
            digest: binding.digest,
            size: binding.size,
            publishedAt: stored.publishedAt,
            summary: stored.summary,
          };
        }),
      };
      if (item.kind === 'tool' || item.kind === 'plugin')
        for (const stored of offeredVersions(item, entry)) {
          const frozen = await this.#frozen(registry.id, item, stored);
          if (frozen.kind === 'tool' || frozen.kind === 'plugin') await this.#checkTool(frozen);
        }
      const signed = await signRegistryItemVersions(this.deps.crypto, identity, versions);
      if (!signed.ok) throw new RegistryRefusal('store_damaged', signed.reason);
      this.#ledger.noteSigned(registry.id, registry.revision);
      return signed.value;
    }
  }

  /** One frozen version of a live item, checked against the digests the document lists for it. */
  async frozenItem(registryId: string, itemId: string, version: number): Promise<SharedRegistryItem> {
    return await this.#frozenIn(await this.#document(), registryId, itemId, version);
  }

  async #frozenIn(
    document: RegistryDocument,
    registryId: string,
    itemId: string,
    version: number,
  ): Promise<SharedRegistryItem> {
    const entry = findEntry(findRegistry(document, registryId), itemId);
    const item = itemOf(document, itemId);
    if (entry.withdrawnAt !== undefined)
      throw new RegistryRefusal('item_withdrawn', `${item.name} was withdrawn, so it cannot be read.`);
    const stored = item.versions.find(candidate => candidate.version === version);
    if (stored === undefined)
      throw new RegistryRefusal('item_unknown', `${item.name} has no version ${String(version)}.`);
    if (stored.retiredAt !== undefined)
      throw new RegistryRefusal('item_unknown', `Version ${String(version)} of ${item.name} is not offered.`);
    // A registry serves the version it was added at and those published after it joined: the person who added the
    // item reviewed that one, and never the older ones (or newer ones that already existed). The current is always allowed.
    if (version !== item.current && !mayServe(entry, version))
      throw new RegistryRefusal('item_unknown', `${item.name} has no version ${String(version)} in this registry.`);
    return await this.#frozen(registryId, item, stored);
  }

  // ── Internals ──────────────────────────────────────────────────────────────────────────────────

  async #checkTool(item: Extract<SharedRegistryItem, { kind: 'tool' | 'plugin' }>): Promise<void> {
    if (item.kind === 'plugin') await checkPluginSource(item.package, this.deps.parts);
    else await checkToolSource(item.package, this.deps.parts);
    checkToolSummary(item.kind, item.summary);
  }

  async #signedManifest(
    document: RegistryDocument,
    identity: RegistrySigningIdentity,
    registry: StoredRegistry,
    chosen: ReadonlySet<string> | undefined,
    audience: RegistryAudience,
  ): Promise<SignedRegistryManifest> {
    const live = liveEntries(registry).filter(entry => chosen === undefined || chosen.has(entry.itemId));
    for (const entry of live) {
      const item = itemOf(document, entry.itemId);
      if (item.kind === 'tool' || item.kind === 'plugin') {
        const frozen = await this.#frozen(registry.id, item, currentVersion(item));
        if (frozen.kind === 'tool' || frozen.kind === 'plugin') await this.#checkTool(frozen);
      }
    }
    const entries: SharedRegistryManifestEntry[] = live.map(entry => {
      const item = itemOf(document, entry.itemId);
      const version = currentVersion(item);
      const binding = bindingOf(version, registry.id);
      return {
        itemId: item.itemId,
        kind: item.kind,
        name: item.name,
        summary: version.summary,
        version: version.version,
        digest: binding.digest,
        size: binding.size,
        publishedAt: version.publishedAt,
        ...(item.harness === undefined ? {} : { harness: item.harness }),
      };
    });
    const signed = await signRegistryManifest(this.deps.crypto, identity, {
      format: SHARED_REGISTRY_MANIFEST_FORMAT,
      version: 1,
      publisher: identity.daemonId,
      publisherName: registry.publisherName,
      registryId: registry.id,
      name: registry.name,
      description: registry.description,
      // The audience this copy is cut for, not the registry's standing: a member's copy of a registry that is also
      // public still carries its plugins, and only the guest's copy says `public` (and omits them).
      visibility: audience,
      revision: registry.revision,
      issuedAt: registry.issuedAt,
      items: entries,
      withdrawn: registry.entries.flatMap(entry =>
        entry.withdrawnAt === undefined || (chosen !== undefined && !chosen.has(entry.itemId))
          ? []
          : [{ itemId: entry.itemId, at: entry.withdrawnAt }],
      ),
    });
    if (!signed.ok) throw new RegistryRefusal('export_failed', signed.reason);
    this.#ledger.noteSigned(registry.id, registry.revision);
    return signed.value;
  }

  /** The one door to a write: a document the schema would refuse never reaches the file, and nothing is written. */
  async #commit(next: RegistryDocument): Promise<void> {
    const checked = RegistryDocumentSchema.safeParse(next);
    if (!checked.success)
      throw new RegistryRefusal(
        'store_damaged',
        'That change would leave the registries file inconsistent, so nothing was saved.',
      );
    await this.deps.documents.write(next);
    this.#documentGeneration += 1;
    this.#snapshot = undefined;
    this.#publicAnswers.clear();
    this.#rememberPublic(next);
  }

  #serially<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(run, run);
    this.#queue = result.catch(() => undefined);
    return result;
  }

  /**
   * The document for a read: what the file holds, or the empty document when nobody has written one.
   */
  async #document(): Promise<RegistryDocument> {
    const generation = this.#documentGeneration;
    let document: RegistryDocument;
    try {
      document = (await this.deps.documents.read()) ?? EMPTY_REGISTRIES_DOCUMENT;
    } catch (error) {
      // A file that cannot be read is no standing to keep: nothing is public until it can be read again.
      if (generation === this.#documentGeneration) {
        this.#publicIds.clear();
        this.#visibilityAt = undefined;
        this.#visibilityFailedAt = this.deps.now();
      }
      throw error;
    }
    if (generation === this.#documentGeneration) this.#rememberPublic(document);
    return document;
  }

  async #writable(): Promise<RegistryDocument> {
    return await this.#document();
  }

  async #identity(): Promise<RegistrySigningIdentity> {
    const identity = await this.deps.identity.identity();
    if (identity === undefined)
      throw new RegistryRefusal(
        'signing_unavailable',
        "This machine's identity cannot be read, so it cannot publish a registry. Restart the daemon, and check its log.",
      );
    return identity;
  }

  /** The registry's line for an item and the item it points at. */
  #listed(
    document: RegistryDocument,
    registry: StoredRegistry,
    itemId: string,
  ): { readonly item: StoredSharedItem; readonly entry: RegistryEntry } {
    const entry = findEntry(registry, itemId);
    return { item: itemOf(document, itemId), entry };
  }

  /**
   * A frozen version read back for one registry. The shared copy is checked against the digest of its content, and
   * the item made from it against the digest this registry's document lists, so a changed file is never handed on.
   */
  async #frozen(registryId: string, item: StoredSharedItem, version: StoredVersion): Promise<SharedRegistryItem> {
    const shared = await this.#sharedCopy(item, version);
    const made = itemForRegistry(shared, { registryId, itemId: item.itemId, itemVersion: version.version });
    const own = await canonicalCopy(this.deps.crypto, made);
    if (own?.digest !== bindingOf(version, registryId).digest)
      throw this.#damaged(item, version, 'no longer matches its digest');
    return made;
  }

  #damaged(item: StoredSharedItem, version: StoredVersion, why: string): RegistryRefusal {
    return new RegistryRefusal(
      'store_damaged',
      `The frozen copy of ${item.name} version ${version.version} ${why}. Nothing was changed.`,
    );
  }

  /** The one copy kept for a version, read back and checked against the digest of its content. */
  async #sharedCopy(item: StoredSharedItem, version: StoredVersion): Promise<SharedRegistryItem> {
    const text = await this.deps.blobs.get(version.contentDigest);
    if (text === undefined) throw this.#damaged(item, version, 'is missing');
    let document: unknown;
    try {
      document = JSON.parse(text);
    } catch {
      throw this.#damaged(item, version, 'is not JSON');
    }
    const parsed = SharedRegistryItemSchema.safeParse(document);
    if (!parsed.success) throw this.#damaged(item, version, 'is not a registry item');
    const shared = await canonicalCopy(this.deps.crypto, parsed.data);
    if (shared?.digest !== version.contentDigest) throw this.#damaged(item, version, 'no longer matches its digest');
    return parsed.data;
  }

  /** What an installer would see of the version a registry would list: read from the frozen copy, never the source. */
  async #reviewCurrent(registry: StoredRegistry, item: StoredSharedItem): Promise<RegistryItemPreview> {
    return { registryId: registry.id, ...(await this.#currentPreview(item)) };
  }

  /** The preview of an item's current version, read from its frozen copy. */
  async #currentPreview(item: StoredSharedItem): Promise<SharedItemPreview> {
    const current = currentVersion(item);
    const shared = await this.#sharedCopy(item, current);
    return {
      itemId: item.itemId,
      kind: item.kind,
      name: item.name,
      summary: current.summary,
      ...(item.harness === undefined ? {} : { harness: item.harness }),
      location: current.source.kind === 'skill' ? current.source.path : current.source.name,
      version: current.version,
      digest: current.contentDigest,
      size: current.size,
      ...readPublisherItem(shared),
      problems: [],
    };
  }

  /** A version a link serves is not offered to new installs by retiring it: the owner moves the link or turns it off first. */
  async #refuseLinked(document: RegistryDocument, itemId: string, version: number): Promise<void> {
    const serving = ((await this.deps.linkUsage?.serving()) ?? []).filter(
      link => link.itemId === itemId && link.version === version,
    );
    if (serving.length === 0) return;
    const item = findItem(document, itemId);
    throw new RegistryRefusal(
      'version_linked',
      `${item.name} version ${version} is served by ${serving.length === 1 ? '1 link' : `${serving.length} links`}. Move or turn ${serving.length === 1 ? 'it' : 'them'} off first.`,
    );
  }

  async #sharedItem(
    document: RegistryDocument,
    identity: RegistrySigningIdentity,
    item: StoredSharedItem,
    withState: boolean,
  ): Promise<OwnedSharedItem> {
    const current = currentVersion(item);
    const listing = document.registries.flatMap(registry => {
      const entry = registry.entries.find(candidate => candidate.itemId === item.itemId);
      return entry === undefined ? [] : [{ registryId: registry.id, entry }];
    });
    const live = listing.filter(({ entry }) => entry.withdrawnAt === undefined).map(({ registryId }) => registryId);
    const serving = (await this.deps.linkUsage?.serving()) ?? [];
    const { state, note } = withState
      ? await this.#sourceState(identity, item, { itemId: item.itemId, addedAt: item.createdAt, sinceVersion: 1 })
      : {};
    return {
      itemId: item.itemId,
      kind: item.kind,
      name: item.name,
      summary: current.summary,
      ...(item.harness === undefined ? {} : { harness: item.harness }),
      source: current.source,
      current: item.current,
      createdAt: item.createdAt,
      ...(state === undefined ? {} : { sourceState: state }),
      ...(note === undefined ? {} : { sourceNote: note }),
      registries: listing.map(({ registryId, entry }) => ({
        registryId,
        state: entry.withdrawnAt === undefined ? ('live' as const) : ('withdrawn' as const),
        ...(entry.withdrawnAt === undefined ? {} : { withdrawnAt: entry.withdrawnAt }),
      })),
      versions: item.versions.map(version => ({
        version: version.version,
        size: version.size,
        publishedAt: version.publishedAt,
        summary: version.summary,
        ...(version.retiredAt === undefined ? {} : { retiredAt: version.retiredAt }),
        ...(version.fileCount === undefined ? {} : { fileCount: version.fileCount }),
        usedBy: {
          registryIds: version.version === item.current ? live : [],
          ...(this.deps.linkUsage === undefined
            ? {}
            : {
                linkIds: serving
                  .filter(link => link.itemId === item.itemId && link.version === version.version)
                  .map(link => link.linkId),
              }),
        },
      })),
    };
  }

  #input(identity: RegistrySigningIdentity, registryId: string, prepared: Prepared, itemId: string, version: number) {
    return {
      publisher: identity.daemonId,
      registryId,
      itemId,
      itemVersion: version,
      name: prepared.name,
      summary: prepared.summary,
      harness: prepared.harness,
      body: prepared.body,
    };
  }

  /**
   * The item for this version: the shared copy to keep, and its digest for every registry that lists the item,
   * because each registry's manifest names the item in its own registry's terms.
   */
  async #version(
    identity: RegistrySigningIdentity,
    registryId: string,
    prepared: Prepared,
    itemId: string,
    version: number,
    listedBy: readonly string[],
  ) {
    return await this.#versionOf(
      freezeItem(this.#input(identity, registryId, prepared, itemId, version)),
      prepared,
      itemId,
      version,
      listedBy,
    );
  }

  /** The stored version of an item already frozen: the SAME object a clean check read is the one stored. */
  async #versionOf(
    item: SharedRegistryItem,
    prepared: Prepared,
    itemId: string,
    version: number,
    listedBy: readonly string[],
  ) {
    const shared = await canonicalOrRefuse(this.deps.crypto, sharedCopy(item));
    const bindings: Record<string, RegistryBinding> = {};
    for (const registryId of listedBy) {
      const own = await canonicalOrRefuse(
        this.deps.crypto,
        itemForRegistry(item, { registryId, itemId, itemVersion: version }),
      );
      bindings[registryId] = { digest: own.digest, size: own.size };
    }
    const fileCount = fileCountOf(item);
    return {
      contentDigest: shared.digest,
      text: shared.text,
      stored: (publishedAt: string): StoredVersion => ({
        version,
        publishedAt,
        summary: prepared.summary,
        source: storedSource(prepared.reference, shared.digest),
        contentDigest: shared.digest,
        size: shared.size,
        ...(fileCount === undefined ? {} : { fileCount }),
        bindings,
      }),
    };
  }

  /** Refuses unless the source, read now, hashes to the digest the person previewed. */
  async #bind(identity: RegistrySigningIdentity, prepared: Prepared, digest: string): Promise<void> {
    const item = freezeItem(
      this.#input(identity, NORMALISED_REGISTRY_ID, prepared, NORMALISED_ITEM_ID, prepared.version),
    );
    const print = await fingerprint(this.deps.crypto, item);
    if (print.contentDigest !== digest)
      throw new RegistryRefusal(
        'changed_since_preview',
        `${prepared.name} changed since you previewed it. Preview it again, read what it holds now, and then confirm.`,
      );
  }

  /**
   * Reads a source and decides what it would be called and say. A new item names its source; a new
   * version of an item reads the source that item's latest version remembers.
   */
  async #prepare(from: SourcePreparation): Promise<Prepared> {
    const existing = 'item' in from ? from.item : undefined;
    if ('item' in from && from.entry?.withdrawnAt !== undefined)
      throw new RegistryRefusal('item_withdrawn', `${from.item.name} was withdrawn, so it takes no new version.`);
    const reference = existing === undefined ? undefined : currentVersion(existing).source;
    const read =
      'source' in from && from.source !== undefined
        ? await this.#read(await this.#resolve(from.source))
        : await this.#read('reference' in from ? from.reference : (reference as ResolvedSource));
    if (existing !== undefined && existing.name !== read.name)
      throw new RegistryRefusal(
        'source_refused',
        `The source is now called ${read.name}, not ${existing.name}. Add it as a new item instead.`,
      );
    const own = from.summary;
    const summary =
      own ??
      (existing?.ownSummary === true
        ? currentVersion(existing).summary
        : 'summary' in read.derived
          ? read.derived.summary
          : read.body.kind === 'mcp'
            ? defaultMcpSummary(read.name)
            : this.#noSummary(read.derived));
    checkToolSummary(read.body.kind, summary);
    return {
      existing,
      reference: read.reference,
      body: read.body,
      name: read.name,
      harness: read.harness,
      summary,
      ownSummary: own !== undefined || existing?.ownSummary === true,
      version: existing === undefined ? 1 : latestVersion(existing).version + 1,
      location: read.location,
      problems: read.problems,
      ...('sourceReview' in read ? { sourceReview: read.sourceReview, sourceWarnings: read.sourceWarnings } : {}),
    };
  }

  #noSummary(derived: { readonly problem: string } | { readonly summary: string }): never {
    throw new NeedsSummary('source_refused', 'problem' in derived ? derived.problem : 'This needs a summary.');
  }

  #resolve(source: RegistryItemSource): Promise<ResolvedSource> {
    return resolveSource(this.deps, source);
  }

  #read(reference: ResolvedSource) {
    return readSource(this.deps, reference);
  }

  /** Whether the source has changed since the latest version was frozen. */
  async #sourceState(
    identity: RegistrySigningIdentity,
    item: StoredSharedItem,
    entry: RegistryEntry,
  ): Promise<{ state: RegistrySourceState; note?: string }> {
    if (entry.withdrawnAt !== undefined) return { state: 'withdrawn' };
    try {
      const prepared = await this.#prepare({ item, entry });
      const frozen = freezeItem(
        this.#input(identity, NORMALISED_REGISTRY_ID, prepared, NORMALISED_ITEM_ID, prepared.version),
      );
      const print = await fingerprint(this.deps.crypto, frozen);
      return { state: print.contentDigest === currentVersion(item).contentDigest ? 'unchanged' : 'changed' };
    } catch (error) {
      if (error instanceof RegistryRefusal && error.refusal !== 'store_damaged')
        return { state: 'unavailable', note: error.message.slice(0, 1_024) };
      throw error;
    }
  }

  async #ownedItem(
    identity: RegistrySigningIdentity,
    registry: StoredRegistry,
    item: StoredSharedItem,
    entry: RegistryEntry,
    withState: boolean,
  ): Promise<OwnedRegistryItem> {
    const current = currentVersion(item);
    const { state, note } = withState ? await this.#sourceState(identity, item, entry) : {};
    return {
      itemId: item.itemId,
      kind: item.kind,
      name: item.name,
      summary: current.summary,
      ...(item.harness === undefined ? {} : { harness: item.harness }),
      source: current.source,
      current: item.current,
      ...(state === undefined ? {} : { sourceState: state }),
      ...(note === undefined ? {} : { sourceNote: note }),
      ...(entry.withdrawnAt === undefined ? {} : { withdrawnAt: entry.withdrawnAt }),
      versions: item.versions.map(version => {
        const binding = bindingOf(version, registry.id);
        return {
          version: version.version,
          digest: binding.digest,
          size: binding.size,
          publishedAt: version.publishedAt,
          ...(version.retiredAt === undefined ? {} : { retiredAt: version.retiredAt }),
        };
      }),
    };
  }

  async #owned(
    document: RegistryDocument,
    registry: StoredRegistry,
    identity: RegistrySigningIdentity,
    withState = false,
  ): Promise<OwnedRegistry> {
    const items: OwnedRegistryItem[] = [];
    for (const entry of registry.entries)
      items.push(await this.#ownedItem(identity, registry, itemOf(document, entry.itemId), entry, withState));
    return {
      id: registry.id,
      name: registry.name,
      description: registry.description,
      publisherName: registry.publisherName,
      visibility: registry.visibility,
      revision: registry.revision,
      issuedAt: registry.issuedAt,
      createdAt: registry.createdAt,
      role: roleOf(document, registry.id),
      items,
    };
  }

  async #published(
    document: RegistryDocument,
    identity: RegistrySigningIdentity,
    registry: StoredRegistry,
    itemId: string,
  ): Promise<PublishedRegistryItem> {
    const stored = itemOf(document, itemId);
    const current = currentVersion(stored);
    return {
      registryId: registry.id,
      itemId,
      itemVersion: current.version,
      digest: bindingOf(current, registry.id).digest,
      revision: registry.revision,
      item: await this.#ownedItem(identity, registry, stored, findEntry(registry, itemId), true),
    };
  }
}

export type { RegistryIdentitySource } from './ports.ts';
