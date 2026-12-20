/**
 * What this machine keeps about the registries it publishes (`state/registry/registries.json`, schema version 3),
 * and the pure rules that change it (docs/registry.md § The publisher side).
 *
 * ## One table of items, listed by registries
 *
 * An item (its name, its versions, which version is current) is kept ONCE, in `items`. A registry does not
 * hold items: it holds `entries`, which point at them, in the order its manifest lists them. An item
 * can therefore be listed by more than one registry, and a version is one record.
 *
 * ## Two digests per version
 *
 * The signed item names its registry (`registryId` is in its head), so the same content has a different
 * digest in every registry that lists it, and the format cannot change without older installers refusing
 * it. So a version holds:
 *
 * - `contentDigest`: the item with its registry, id and version number normalised away. The frozen file on
 *   disk is this one copy.
 * - `bindings[registryId]`: the digest and size of the item as THAT registry's manifest lists it. Turning the
 *   shared copy into a registry's item is a pure change of three head fields (`freeze.ts`).
 *
 * ## One rule for the revision
 *
 * A registry's `revision` goes up by exactly one on every change to what its manifest says — an item
 * added, a new version of an item it lists live, a withdrawal, a rename, a new description, a new
 * publisher name — and never otherwise. `issuedAt` is the instant of that change. An export signs both, so
 * two exports with nothing between them are the same bytes (Ed25519 is deterministic), and a reader that
 * saw revision 7 refuses a signed 6.
 *
 * Every change below returns the whole next document, so one atomic write carries every registry it bumped.
 */
import {
  REGISTRY_ITEM_MAX_VERSIONS,
  REGISTRY_MAX_ITEMS,
  REGISTRY_MAX_WITHDRAWN,
  REGISTRIES_MAX_PER_PUBLISHER,
  RegistryDescriptionSchema,
  RegistryDigestSchema,
  RegistryHarnessSchema,
  RegistryItemNameSchema,
  RegistryLabelSchema,
  RegistrySourceReferenceSchema,
  RegistrySummarySchema,
  InstantSchema,
  SHARED_ITEMS_MAX,
  SharedRegistryIdSchema,
  SharedRegistryItemIdSchema,
} from '../boundary.ts';
import { z } from 'zod';
import { NORMALISED_REGISTRY_ID, NORMALISED_ITEM_ID } from './freeze.ts';
import { RegistryRefusal } from './refusal.ts';

/**
 * The file's version. A build that does not know `joinedAtMax` or retirement fails closed on a file it cannot read
 * instead of reading it and writing it back without them.
 */
const REGISTRIES_SCHEMA_VERSION = 1;

const BindingSchema = z.strictObject({
  /** The digest the registry's signed manifest lists: it covers the item's registry, id and version number. */
  digest: RegistryDigestSchema,
  size: z.number().int().min(1),
});
export type RegistryBinding = z.infer<typeof BindingSchema>;

const StoredVersionSchema = z.strictObject({
  version: z.number().int().min(1),
  publishedAt: InstantSchema,
  summary: RegistrySummarySchema,
  source: RegistrySourceReferenceSchema,
  /** The digest of the shared copy: the item with its registry, id and version number normalised. */
  contentDigest: RegistryDigestSchema,
  /** Bytes of that shared copy. For display only. */
  size: z.number().int().min(1),
  fileCount: z.number().int().min(0).optional(),
  /** When the version was retired: it stays kept and installs of it keep working, but no registry offers it. */
  retiredAt: InstantSchema.optional(),
  bindings: z.record(SharedRegistryIdSchema, BindingSchema),
});
export type StoredVersion = z.infer<typeof StoredVersionSchema>;

const StoredSharedItemSchema = z.strictObject({
  itemId: SharedRegistryItemIdSchema,
  kind: z.enum(['skill', 'mcp', 'tool', 'plugin']),
  name: RegistryItemNameSchema,
  harness: RegistryHarnessSchema.optional(),
  /** The person wrote the summary, so a new version keeps it instead of reading the source's again. */
  ownSummary: z.boolean(),
  createdAt: InstantSchema,
  /** The version every registry that lists this item live puts in its manifest. */
  current: z.number().int().min(1),
  versions: z.array(StoredVersionSchema).min(1),
});
export type StoredSharedItem = z.infer<typeof StoredSharedItemSchema>;

const RegistryEntrySchema = z.strictObject({
  itemId: SharedRegistryItemIdSchema,
  addedAt: InstantSchema,
  /** The first version this registry serves; absent means 1 (every version), as for registries made before 3c-2. */
  sinceVersion: z.number().int().min(1).optional(),
  /**
   * The newest version that existed when this registry joined (or was relisted), set only when it is newer than
   * `sinceVersion`. The person who added the item reviewed `sinceVersion` and nothing between it and this, so
   * those versions are never served here; a version published after it is. Absent means there is no such gap.
   */
  joinedAtMax: z.number().int().min(1).optional(),
  withdrawnAt: InstantSchema.optional(),
});
export type RegistryEntry = z.infer<typeof RegistryEntrySchema>;

const StoredRegistrySchema = z.strictObject({
  id: SharedRegistryIdSchema,
  name: RegistryLabelSchema,
  description: RegistryDescriptionSchema,
  /** What the signed manifest calls this machine. Kept here so two exports of one revision are the same bytes. */
  publisherName: RegistryLabelSchema,
  visibility: z.literal('members'),
  revision: z.number().int().min(1),
  issuedAt: InstantSchema,
  createdAt: InstantSchema,
  /** In the order the manifest lists them. */
  entries: z.array(RegistryEntrySchema),
});
export type StoredRegistry = z.infer<typeof StoredRegistrySchema>;

/** Why an id may not be used, when it is the placeholder a shared copy is stored under. */
function placeholderProblem(kind: 'registry' | 'item', id: string): string | undefined {
  const placeholder = kind === 'registry' ? NORMALISED_REGISTRY_ID : NORMALISED_ITEM_ID;
  return id === placeholder
    ? `${id} is the placeholder id a shared copy is stored under, so it cannot be a ${kind} id`
    : undefined;
}

/** The first thing wrong with a parsed document, or `undefined`: the rules a shape alone cannot say. */
function firstProblem(document: {
  readonly defaultRegistryId?: string | undefined;
  readonly items: readonly StoredSharedItem[];
  readonly registries: readonly StoredRegistry[];
}): string | undefined {
  const registryIds = new Set<string>();
  for (const registry of document.registries) {
    const placeholder = placeholderProblem('registry', registry.id);
    if (placeholder !== undefined) return placeholder;
    if (registryIds.has(registry.id)) return `${registry.id} is listed twice`;
    registryIds.add(registry.id);
  }
  if (document.defaultRegistryId !== undefined && !registryIds.has(document.defaultRegistryId))
    return `the default registry ${document.defaultRegistryId} does not exist`;

  const items = new Map<string, StoredSharedItem>();
  for (const item of document.items) {
    const placeholder = placeholderProblem('item', item.itemId);
    if (placeholder !== undefined) return placeholder;
    if (items.has(item.itemId)) return `${item.itemId} is listed twice`;
    items.set(item.itemId, item);
    if (item.versions.some((version, index) => version.version !== index + 1))
      return `${item.itemId} does not have versions 1, 2, 3 in order`;
    const current = item.versions.find(version => version.version === item.current);
    if (current === undefined) return `${item.itemId} has no version ${String(item.current)}, which is its current one`;
    if (current.retiredAt !== undefined) return `${item.itemId} has a retired version as its current one`;
  }

  const listedBy = new Map<string, Set<string>>();
  for (const registry of document.registries) {
    const seen = new Set<string>();
    const names = new Set<string>();
    let live = 0;
    let withdrawn = 0;
    for (const entry of registry.entries) {
      const item = items.get(entry.itemId);
      if (item === undefined) return `${registry.name} lists ${entry.itemId}, which is not an item`;
      if (seen.has(entry.itemId)) return `${registry.name} lists ${entry.itemId} twice`;
      seen.add(entry.itemId);
      if (entry.sinceVersion !== undefined && entry.sinceVersion > item.versions.length)
        return `${registry.name} serves ${entry.itemId} from version ${String(entry.sinceVersion)}, which does not exist`;
      const lists = listedBy.get(entry.itemId) ?? new Set<string>();
      lists.add(registry.id);
      listedBy.set(entry.itemId, lists);
      if (
        entry.joinedAtMax !== undefined &&
        (entry.joinedAtMax <= sinceVersionOf(entry) || entry.joinedAtMax > item.versions.length)
      )
        return `${registry.name} lists ${entry.itemId} as joined up to version ${String(entry.joinedAtMax)}, which is not a version after ${String(sinceVersionOf(entry))} that exists`;
      if (entry.withdrawnAt === undefined && sinceVersionOf(entry) > item.current)
        return `${registry.name} serves ${entry.itemId} from version ${String(sinceVersionOf(entry))}, which is newer than its current version ${String(item.current)}`;
      if (entry.withdrawnAt === undefined && !mayServe(entry, item.current))
        return `${registry.name} serves ${entry.itemId} without the versions up to ${String(entry.joinedAtMax)}, which includes its current version ${String(item.current)}`;
      if (entry.withdrawnAt !== undefined) {
        withdrawn += 1;
        continue;
      }
      live += 1;
      const key = JSON.stringify([item.kind, item.name]);
      if (names.has(key)) return `${registry.name} lists two live ${item.kind} items called ${item.name}`;
      names.add(key);
    }
    if (live > REGISTRY_MAX_ITEMS) return `${registry.name} lists more than ${String(REGISTRY_MAX_ITEMS)} live items`;
    if (withdrawn > REGISTRY_MAX_WITHDRAWN)
      return `${registry.name} remembers more than ${String(REGISTRY_MAX_WITHDRAWN)} withdrawn items`;
  }

  for (const item of document.items) {
    const lists = listedBy.get(item.itemId) ?? new Set<string>();
    for (const version of item.versions) {
      for (const registryId of lists)
        if (version.bindings[registryId] === undefined)
          return `${item.itemId} version ${String(version.version)} has no digest for ${registryId}, which lists it`;
      for (const registryId of Object.keys(version.bindings))
        if (!lists.has(registryId))
          return `${item.itemId} version ${String(version.version)} has a digest for ${registryId}, which does not list it`;
    }
  }
  return undefined;
}

const documentSchemaFor = <V extends number>(version: V) =>
  z
    .strictObject({
      schemaVersion: z.literal(version),
      defaultRegistryId: SharedRegistryIdSchema.optional(),
      items: z.array(StoredSharedItemSchema),
      registries: z.array(StoredRegistrySchema),
    })
    .check(ctx => {
      const problem = firstProblem(ctx.value);
      if (problem !== undefined)
        ctx.issues.push({ code: 'custom', message: problem, input: ctx.value, path: ['registries'] });
    });

export const RegistryDocumentSchema = documentSchemaFor(REGISTRIES_SCHEMA_VERSION);
export type RegistryDocument = z.infer<typeof RegistryDocumentSchema>;

/** What a machine that has shared nothing holds: no items and no registries. */
export const EMPTY_REGISTRIES_DOCUMENT: RegistryDocument = {
  schemaVersion: REGISTRIES_SCHEMA_VERSION,
  items: [],
  registries: [],
};

/** The newest version of an item. Every item has at least one. */
export const latestVersion = (item: StoredSharedItem): StoredVersion =>
  item.versions[item.versions.length - 1] as StoredVersion;

/** The version a manifest lists: the schema guarantees there is one. */
export const currentVersion = (item: StoredSharedItem): StoredVersion =>
  item.versions.find(version => version.version === item.current) as StoredVersion;

/** An item of the table, or the refusal that this machine keeps none by that id. */
export function findItem(document: RegistryDocument, itemId: string): StoredSharedItem {
  const item = document.items.find(candidate => candidate.itemId === itemId);
  if (item === undefined) throw new RegistryRefusal('item_unknown', `There is no item ${itemId} on this machine.`);
  return item;
}

/** Whether a registry is the default (where one tap adds) or one of the others. Derived, never stored. */
export const roleOf = (document: RegistryDocument, registryId: string): 'default' | 'collection' =>
  document.defaultRegistryId === registryId ? 'default' : 'collection';

/** The digest and size a registry's manifest lists for this version: the schema guarantees one for every entry. */
export const bindingOf = (version: StoredVersion, registryId: string): RegistryBinding =>
  version.bindings[registryId] as RegistryBinding;

export const liveEntries = (registry: StoredRegistry): readonly RegistryEntry[] =>
  registry.entries.filter(entry => entry.withdrawnAt === undefined);

/** Looks a registry up by its id. */
export function findRegistry(document: RegistryDocument, id: string): StoredRegistry {
  const registry = document.registries.find(candidate => candidate.id === id);
  if (registry === undefined)
    throw new RegistryRefusal('registry_unknown', `There is no registry ${id} on this machine.`);
  return registry;
}

/** The registry's line for an item, or the refusal that it lists none. */
export function findEntry(registry: StoredRegistry, itemId: string): RegistryEntry {
  const entry = registry.entries.find(candidate => candidate.itemId === itemId);
  if (entry === undefined) throw new RegistryRefusal('item_unknown', `${registry.name} has no item ${itemId}.`);
  return entry;
}

/** An item of the table. Only called for an id an entry names, so the schema guarantees it is there. */
export const itemOf = (document: RegistryDocument, itemId: string): StoredSharedItem =>
  document.items.find(item => item.itemId === itemId) as StoredSharedItem;

/** Every registry that has a line for this item, withdrawn or not: each needs a digest for every version. */
export const registriesListing = (document: RegistryDocument, itemId: string): readonly StoredRegistry[] =>
  document.registries.filter(registry => registry.entries.some(entry => entry.itemId === itemId));

/** The change a manifest sees: a new revision, made at `now` (never earlier than the one before). */
function bumped(registry: StoredRegistry, now: string): StoredRegistry {
  return { ...registry, revision: registry.revision + 1, issuedAt: now > registry.issuedAt ? now : registry.issuedAt };
}

const replaceRegistry = (document: RegistryDocument, next: StoredRegistry): RegistryDocument => ({
  ...document,
  registries: document.registries.map(registry => (registry.id === next.id ? next : registry)),
});

export interface NewRegistry {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly publisherName: string;
  readonly now: string;
}

/**
 * `registries_full` is the cap on registries this machine keeps (256). `registry_full` is a different limit: the items
 * one registry holds. registry-members has its own `registries_full`, the limit on share codes. An app naming any of
 * them must say which, because the remedy differs.
 */
export function withRegistry(document: RegistryDocument, created: NewRegistry): RegistryDocument {
  if (document.registries.length >= REGISTRIES_MAX_PER_PUBLISHER)
    throw new RegistryRefusal(
      'registries_full',
      `This machine keeps at most ${REGISTRIES_MAX_PER_PUBLISHER} registries. Delete one first.`,
    );
  if (document.registries.some(registry => registry.name === created.name))
    throw new RegistryRefusal('name_taken', `You already have a registry called ${created.name}.`);
  const registry: StoredRegistry = {
    id: created.id,
    name: created.name,
    description: created.description,
    publisherName: created.publisherName,
    visibility: 'members',
    revision: 1,
    issuedAt: created.now,
    createdAt: created.now,
    entries: [],
  };
  return { ...document, registries: [...document.registries, registry] };
}

/**
 * Takes the registry, its lines and its digests out. The items and their versions STAY in the table: they
 * are the person's frozen work, and the default registry is forgotten if this was it.
 */
export function withoutRegistry(document: RegistryDocument, id: string): RegistryDocument {
  findRegistry(document, id);
  const { defaultRegistryId, ...rest } = document;
  return {
    ...rest,
    ...(defaultRegistryId === undefined || defaultRegistryId === id ? {} : { defaultRegistryId }),
    items: document.items.map(item => ({
      ...item,
      versions: item.versions.map(version => {
        const { [id]: _removed, ...bindings } = version.bindings;
        return { ...version, bindings };
      }),
    })),
    registries: document.registries.filter(registry => registry.id !== id),
  };
}

export interface RegistryPatch {
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly publisherName?: string | undefined;
}

/** A rename, a new description or a new publisher name. Saying what it already is changes nothing, so the revision stays. */
export function withRegistryPatch(
  document: RegistryDocument,
  id: string,
  patch: RegistryPatch,
  now: string,
): RegistryDocument {
  const registry = findRegistry(document, id);
  const name = patch.name ?? registry.name;
  const description = patch.description ?? registry.description;
  const publisherName = patch.publisherName ?? registry.publisherName;
  if (name === registry.name && description === registry.description && publisherName === registry.publisherName)
    return document;
  if (name !== registry.name && document.registries.some(other => other.id !== id && other.name === name))
    throw new RegistryRefusal('name_taken', `You already have a registry called ${name}.`);
  return replaceRegistry(document, bumped({ ...registry, name, description, publisherName }, now));
}

/** Whether a live item of this kind already has this name in the registry: the manifest would refuse two. */
function nameTaken(document: RegistryDocument, registry: StoredRegistry, kind: string, name: string): boolean {
  return liveEntries(registry).some(entry => {
    const item = itemOf(document, entry.itemId);
    return item.kind === kind && item.name === name;
  });
}

/** Refuses unless the registry has room for one more live item of this kind and name. */
function assertRoom(document: RegistryDocument, registry: StoredRegistry, item: StoredSharedItem): void {
  if (liveEntries(registry).length >= REGISTRY_MAX_ITEMS)
    throw new RegistryRefusal(
      'registry_full',
      `A registry holds at most ${REGISTRY_MAX_ITEMS} items. Withdraw one first.`,
    );
  if (nameTaken(document, registry, item.kind, item.name))
    throw new RegistryRefusal(
      'name_taken',
      `${registry.name} already has a ${item.kind === 'skill' ? 'skill' : 'MCP setup'} called ${item.name}. Publish a new version of it instead, or withdraw it first.`,
    );
}

/** A new item, listed live by one registry. The item arrives with its digest for that registry. */
export function withNewItem(
  document: RegistryDocument,
  registryId: string,
  item: StoredSharedItem,
  now: string,
): RegistryDocument {
  const registry = findRegistry(document, registryId);
  if (document.items.length >= SHARED_ITEMS_MAX)
    throw new RegistryRefusal('items_full', `This machine keeps at most ${SHARED_ITEMS_MAX} shared items.`);
  assertRoom(document, registry, item);
  const next = bumped({ ...registry, entries: [...registry.entries, { itemId: item.itemId, addedAt: now }] }, now);
  return replaceRegistry({ ...document, items: [...document.items, item] }, next);
}

function bindingFor(bindings: Readonly<Record<number, RegistryBinding>>, version: number): RegistryBinding {
  const binding = bindings[version];
  if (binding === undefined)
    throw new RegistryRefusal('store_damaged', `Version ${String(version)} has no digest for this registry.`);
  return binding;
}

/**
 * An item this machine already keeps, listed live by one more registry at the version the person reviewed.
 *
 * `version` must still be the item's current one (else `current_changed`). An item the registry already lists
 * live is `item_listed`; one it withdrew is listed again IN PLACE, its withdrawal forgotten. A registry that never
 * listed it arrives with the digest of EVERY version in its own terms (`bindings`, keyed by version), because the
 * schema wants one for each. Only this registry's revision rises.
 */
export function withListedItem(
  document: RegistryDocument,
  registryId: string,
  itemId: string,
  version: number,
  bindings: Readonly<Record<number, RegistryBinding>>,
  now: string,
): RegistryDocument {
  const registry = findRegistry(document, registryId);
  const item = findItem(document, itemId);
  const entry = registry.entries.find(candidate => candidate.itemId === itemId);
  if (entry !== undefined && entry.withdrawnAt === undefined)
    throw new RegistryRefusal('item_listed', `${registry.name} already lists ${item.name}.`);
  if (version !== item.current)
    throw new RegistryRefusal(
      'current_changed',
      `${item.name} is at version ${item.current} now, not version ${version}. Review it again, then add it.`,
    );
  assertRoom(document, registry, item);
  if (entry !== undefined) {
    const { withdrawnAt: _forgotten, ...kept } = entry;
    const { joinedAtMax: _oldMax, ...fresh } = kept;
    const listed = { ...fresh, ...joinedAt(item) };
    return replaceRegistry(
      document,
      bumped({ ...registry, entries: registry.entries.map(other => (other === entry ? listed : other)) }, now),
    );
  }
  const next = bumped(
    { ...registry, entries: [...registry.entries, { itemId, addedAt: now, ...joinedAt(item) }] },
    now,
  );
  return {
    ...replaceRegistry(document, next),
    items: document.items.map(other =>
      other.itemId === itemId
        ? {
            ...other,
            versions: other.versions.map(stored => ({
              ...stored,
              bindings: { ...stored.bindings, [registryId]: bindingFor(bindings, stored.version) },
            })),
          }
        : other,
    ),
  };
}

/**
 * Makes a registry the default. Nothing a manifest says changes, so no revision rises. Saying what it already is
 * changes nothing. There is no way back to "none": the default moves by promoting another registry.
 */
export function withDefault(document: RegistryDocument, id: string): RegistryDocument {
  findRegistry(document, id);
  return document.defaultRegistryId === id ? document : { ...document, defaultRegistryId: id };
}

/**
 * A new version of an item, which becomes its current one. Every registry that lists the item live puts it in
 * its manifest from now on, so every one of them rises a revision, in this one change. The version arrives with
 * its digest for every registry that has a line for the item. No entry's `sinceVersion` moves: a registry that
 * began serving the item at version 3 still does, and now serves the new one.
 *
 * `items_full` when the item already holds `REGISTRY_ITEM_MAX_VERSIONS` versions.
 */
export function withPublishedVersion(
  document: RegistryDocument,
  itemId: string,
  version: StoredVersion,
  now: string,
): RegistryDocument {
  const item = findItem(document, itemId);
  if (item.versions.length >= REGISTRY_ITEM_MAX_VERSIONS)
    throw new RegistryRefusal(
      'items_full',
      `${item.name} already has ${String(REGISTRY_ITEM_MAX_VERSIONS)} versions, which is the most one item keeps.`,
    );
  return {
    ...document,
    items: document.items.map(other =>
      other.itemId === itemId ? { ...item, current: version.version, versions: [...item.versions, version] } : other,
    ),
    registries: document.registries.map(registry =>
      liveEntries(registry).some(live => live.itemId === itemId) ? bumped(registry, now) : registry,
    ),
  };
}

/** The live registries that list an item, in the order the store keeps them. */
const liveRegistryOf = (document: RegistryDocument, itemId: string): readonly StoredRegistry[] =>
  document.registries.filter(registry => liveEntries(registry).some(live => live.itemId === itemId));

/** The first version a registry serves for an entry: its `sinceVersion`, or 1 for a line made before there was one. */
export const sinceVersionOf = (entry: RegistryEntry): number => entry.sinceVersion ?? 1;

/**
 * What a registry's line records when an item joins it at the item's current version: where it began and, if newer
 * versions already exist (the current one was rolled back), the newest of them, which this registry was never shown.
 */
const joinedAt = (item: StoredSharedItem): Pick<RegistryEntry, 'sinceVersion' | 'joinedAtMax'> => {
  const newest = item.versions.reduce((most, stored) => Math.max(most, stored.version), 0);
  return newest > item.current ? { sinceVersion: item.current, joinedAtMax: newest } : { sinceVersion: item.current };
};

/**
 * Whether a registry may serve a version of one of its lines: the version it began at, or one published after it
 * joined. Never one before it began, and never one that already existed and sits after it (the person who added the
 * item reviewed the first and was never shown those).
 */
export const mayServe = (entry: RegistryEntry, version: number): boolean => {
  const since = sinceVersionOf(entry);
  return version === since || (version > since && version > (entry.joinedAtMax ?? since));
};

/**
 * The versions a registry offers for one of its lines: those it may serve, not retired, and always the current one.
 * A registry that joined at version 3 never offers 1 or 2, retired or not.
 */
export const offeredVersions = (item: StoredSharedItem, entry: RegistryEntry): readonly StoredVersion[] =>
  item.versions.filter(
    version =>
      version.version === item.current || (mayServe(entry, version.version) && version.retiredAt === undefined),
  );

/** Every live registry's new revision after a change to an item's versions. */
export const revisionsOf = (document: RegistryDocument, itemId: string): readonly RegistryRevision[] =>
  liveRegistryOf(document, itemId).map(registry => ({ registryId: registry.id, revision: registry.revision }));

export interface RegistryRevision {
  readonly registryId: string;
  readonly revision: number;
}

const bumpLive = (document: RegistryDocument, itemId: string, now: string): StoredRegistry[] =>
  document.registries.map(registry =>
    liveEntries(registry).some(live => live.itemId === itemId) ? bumped(registry, now) : registry,
  );

/**
 * Whether `withCurrentVersion` would accept this version: it is the current one, or it is not retired and every live
 * registry that lists the item may serve it. A version that is not is not one a republish can point back to.
 */
export const canBeMadeCurrent = (document: RegistryDocument, item: StoredSharedItem, version: StoredVersion): boolean =>
  version.version === item.current ||
  (version.retiredAt === undefined &&
    liveRegistryOf(document, item.itemId).every(registry =>
      mayServe(findEntry(registry, item.itemId), version.version),
    ));

/**
 * Makes a kept version the one every live registry serves. Every registry that lists the item live rises a revision in
 * this one change, as a publish does.
 *
 * - `current_changed` when `from` is no longer the current version (the person saw a stale page).
 * - `version_unknown` for a number the item never had; `version_retired` for a retired one (bring it back first).
 * - `nothing_to_publish` when it already is the current version.
 * - `version_before_join` when any live registry may not serve that version (below its `sinceVersion`, or between it and
 *   `joinedAtMax`): nothing here changes either. The sentence names the registries.
 */
export function withCurrentVersion(
  document: RegistryDocument,
  itemId: string,
  version: number,
  from: number,
  now: string,
): RegistryDocument {
  const item = findItem(document, itemId);
  if (item.current !== from)
    throw new RegistryRefusal(
      'current_changed',
      `${item.name} is at version ${String(item.current)} now, not ${String(from)}. Look again before choosing.`,
    );
  const target = item.versions.find(candidate => candidate.version === version);
  if (target === undefined)
    throw new RegistryRefusal('version_unknown', `${item.name} has no version ${String(version)}.`);
  if (target.retiredAt !== undefined)
    throw new RegistryRefusal(
      'version_retired',
      `Version ${String(version)} of ${item.name} is retired. Bring it back before making it current.`,
    );
  if (version === item.current)
    throw new RegistryRefusal(
      'nothing_to_publish',
      `Version ${String(version)} of ${item.name} is already the current version.`,
    );
  const cannot = liveRegistryOf(document, itemId).filter(registry => !mayServe(findEntry(registry, itemId), version));
  if (cannot.length > 0)
    throw new RegistryRefusal(
      'version_before_join',
      `Version ${String(version)} of ${item.name} is not one ${cannot.map(registry => registry.name).join(', ')} may serve: a registry serves an item from the version it was added at, and never the versions that already existed then.`,
    );
  return {
    ...document,
    items: document.items.map(other => (other.itemId === itemId ? { ...item, current: version } : other)),
    registries: bumpLive(document, itemId, now),
  };
}

/**
 * Retires a version (it stops being offered; installs of it keep working) or brings it back. Every live registry rises a
 * revision, because the signed version list each one serves changes. Asking for the state the version is already in
 * changes nothing and raises nothing.
 *
 * - `version_unknown` for a number the item never had.
 * - `version_current` when the version is the current one: make another current first.
 */
export function withRetired(
  document: RegistryDocument,
  itemId: string,
  version: number,
  retired: boolean,
  now: string,
): RegistryDocument {
  const item = findItem(document, itemId);
  const target = item.versions.find(candidate => candidate.version === version);
  if (target === undefined)
    throw new RegistryRefusal('version_unknown', `${item.name} has no version ${String(version)}.`);
  if (retired && version === item.current)
    throw new RegistryRefusal(
      'version_current',
      `Version ${String(version)} of ${item.name} is the current version. Make another version current before retiring it.`,
    );
  if ((target.retiredAt !== undefined) === retired) return document;
  const { retiredAt: _was, ...kept } = target;
  const next: StoredVersion = retired ? { ...kept, retiredAt: now } : kept;
  return {
    ...document,
    items: document.items.map(other =>
      other.itemId === itemId
        ? { ...item, versions: item.versions.map(stored => (stored.version === version ? next : stored)) }
        : other,
    ),
    registries: bumpLive(document, itemId, now),
  };
}

export function withWithdrawn(
  document: RegistryDocument,
  registryId: string,
  itemId: string,
  now: string,
): RegistryDocument {
  const registry = findRegistry(document, registryId);
  const entry = findEntry(registry, itemId);
  const item = itemOf(document, itemId);
  if (entry.withdrawnAt !== undefined)
    throw new RegistryRefusal('item_withdrawn', `${item.name} was already withdrawn.`);
  if (registry.entries.filter(other => other.withdrawnAt !== undefined).length >= REGISTRY_MAX_WITHDRAWN)
    throw new RegistryRefusal(
      'registry_full',
      `A registry remembers at most ${REGISTRY_MAX_WITHDRAWN} withdrawn items.`,
    );
  const next = bumped(registry, now);
  return replaceRegistry(document, {
    ...next,
    entries: next.entries.map(other => (other.itemId === itemId ? { ...other, withdrawnAt: next.issuedAt } : other)),
  });
}

/**
 * Takes an entry out as if it had never been listed: no withdrawal record, because nobody was shown the revision that
 * listed it. The revision still rises (a number is never reused). The registry's digests for the item go with the entry,
 * and with `dropItem` the item itself goes when no other registry lists it (its frozen copy stays on disk, harmless).
 */
export function withoutEntry(
  document: RegistryDocument,
  registryId: string,
  itemId: string,
  now: string,
  dropItem: boolean,
): { readonly document: RegistryDocument; readonly itemRemoved: boolean } {
  const registry = findRegistry(document, registryId);
  findEntry(registry, itemId);
  const next = bumped({ ...registry, entries: registry.entries.filter(entry => entry.itemId !== itemId) }, now);
  const listedElsewhere = document.registries.some(
    other => other.id !== registryId && other.entries.some(entry => entry.itemId === itemId),
  );
  const itemRemoved = dropItem && !listedElsewhere;
  const replaced = replaceRegistry(document, next);
  return {
    itemRemoved,
    document: {
      ...replaced,
      items: itemRemoved
        ? replaced.items.filter(item => item.itemId !== itemId)
        : replaced.items.map(item =>
            item.itemId === itemId
              ? {
                  ...item,
                  versions: item.versions.map(version => {
                    const { [registryId]: _removed, ...bindings } = version.bindings;
                    return { ...version, bindings };
                  }),
                }
              : item,
          ),
    },
  };
}

/** Why a stored document cannot be used, in one line, or `null` when it parses. */
export function documentProblem(
  parsed: { readonly success: true } | { readonly success: false; readonly error: z.ZodError },
): string | null {
  if (parsed.success) return null;
  const first = parsed.error.issues[0];
  const where = first === undefined || first.path.length === 0 ? '' : ` (at ${first.path.join('.')})`;
  return `${first?.message ?? 'it is malformed'}${where}`;
}

/** A new item no registry lists yet: kept so a download link has a copy to serve, and listable by any registry later. */
export function withUnlistedItem(document: RegistryDocument, item: StoredSharedItem): RegistryDocument {
  if (document.items.length >= SHARED_ITEMS_MAX)
    throw new RegistryRefusal('items_full', `This machine keeps at most ${SHARED_ITEMS_MAX} shared items.`);
  return { ...document, items: [...document.items, item] };
}
