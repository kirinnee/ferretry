/**
 * The safety signals of one review (RG-15), judged from what this machine knows: how old the item is and whether it
 * must wait, and whether its name is a near miss of something already installed here or of a well-known name.
 *
 * "Installed here" is the machine's whole inventory of the same kind: this daemon's own install records (which know the
 * publisher) plus every skill and MCP setup the machine declares from any path (which only know the name). This module
 * reads nothing itself: the service hands it both lists.
 */
import {
  brandNewWords,
  unknownAgeWords,
  type AgeSource,
  isBrandNew,
  lookAlikes,
  waitFor,
  type KnownItem,
  type RegistryInstallWarning,
  type RegistryProvenance,
} from '../boundary.ts';
import type { RegistryInstallRecord } from './store.ts';

/** The most look-alike flags one review shows: past a few, they stop being read. */
const MOST_LOOK_ALIKES = 3;

/** The name a person knows an item by: a public list's own key (`owner/name`) ends in it; the installed name carries a hash. */
const knownName = (provenance: RegistryProvenance): string =>
  provenance.source === 'public' && provenance.find !== undefined
    ? (provenance.find.key.split('/').at(-1) ?? provenance.name)
    : provenance.name;

/** Where a public item was found: the list or site it came through, or the address's host for a direct one. */
const placeOf = (provenance: Extract<RegistryProvenance, { source: 'public' }>): string => {
  if (provenance.find !== undefined) return `list:${provenance.find.list}`;
  try {
    return `host:${new URL(provenance.url).host}`;
  } catch {
    return 'host:unknown';
  }
};

/**
 * Who published it, as one stable string. A public source is told apart by WHERE it was found (the official registry
 * and a custom site are different places, even for the same namespace) and by the owner part of its namespace.
 */
const originOf = (provenance: RegistryProvenance): string =>
  provenance.source === 'public'
    ? `public:${placeOf(provenance)}:${provenance.namespace.split('/')[0] ?? provenance.namespace}`
    : provenance.publisher;

const knownKind = (provenance: RegistryProvenance): KnownItem['kind'] => provenance.kind;

/** Something an install record says is here. */
export const knownFromRecord = (record: RegistryInstallRecord): KnownItem => ({
  kind: knownKind(record.provenance),
  name: knownName(record.provenance),
  origin: originOf(record.provenance),
});

/** What the age rule needs to know about the way in. */
const ageSourceOf = (provenance: RegistryProvenance, publicDoor: boolean): AgeSource =>
  publicDoor
    ? 'public'
    : provenance.source !== 'public'
      ? provenance.source
      : provenance.find === undefined
        ? 'direct'
        : 'public';

/** An item the machine has that no install record explains: just a kind and a name. */
export interface InventoryItem {
  readonly kind: KnownItem['kind'];
  readonly name: string;
}

/**
 * The exact source, item, version and digest of an item whose age nobody vouches for, as one string: what this daemon's
 * first look is recorded under. `undefined` when the item does not wait (not public) or a source dated it.
 */
export function observationKeyOf(
  provenance: RegistryProvenance,
  publicDoor: boolean,
  publishedAt: string | undefined,
): string | undefined {
  const ageSource = ageSourceOf(provenance, publicDoor);
  if (ageSource !== 'public' || (!publicDoor && publishedAt !== undefined)) return undefined;
  return JSON.stringify(
    provenance.source === 'public'
      ? [
          'public',
          provenance.sourceKey,
          provenance.url,
          provenance.namespace,
          provenance.revision,
          provenance.kind,
          provenance.name,
          provenance.digest,
        ]
      : [
          provenance.source,
          provenance.publisher,
          provenance.source === 'registry' ? provenance.registryId : provenance.linkId,
          provenance.itemId,
          provenance.kind,
          provenance.name,
          provenance.version,
          provenance.digest,
        ],
  );
}

export interface SafetySignals {
  /** When the offered version was published, when its source says so. */
  readonly publishedAt?: string;
  /** A public item under 3 days old waits until this time. */
  readonly waitsUntil?: string;
  readonly warnings: readonly RegistryInstallWarning[];
}

export function safetySignals(input: {
  readonly provenance: RegistryProvenance;
  /** The item's own kind: a code plugin is `plugin`, which its provenance may not say. */
  readonly itemKind: KnownItem['kind'];
  readonly installed: readonly RegistryInstallRecord[];
  /** Everything else this machine has, from any path, by kind and name. */
  readonly inventory?: readonly InventoryItem[];
  /** The date the SOURCE vouches for: only the official MCP Registry's own, or a joined registry's signed one. */
  readonly publishedAt: string | undefined;
  /** It came through the public door as a signed export: the signer's dates are the signer's own word, so they are ignored. */
  readonly publicDoor?: boolean;
  /** When this daemon first saw this exact undated item (epoch ms): the wait counts from here. */
  readonly firstSeenAt?: number;
  readonly now: number;
}): SafetySignals {
  const { provenance, now } = input;
  const publicDoor = input.publicDoor === true;
  const publishedAt = publicDoor ? undefined : input.publishedAt;
  const ageSource = ageSourceOf(provenance, publicDoor);
  const waitsUntil = waitFor(ageSource, publishedAt, now, input.firstSeenAt);
  const candidate: KnownItem = { kind: input.itemKind, name: knownName(provenance), origin: originOf(provenance) };
  // A receipt explains an inventory entry of the SAME kind and name only: an MCP setup never hides a skill of that name.
  const explained = new Set(input.installed.map(record => `${knownKind(record.provenance)}:${record.provenance.name}`));
  const known: readonly KnownItem[] = [
    ...input.installed.map(knownFromRecord),
    ...(input.inventory ?? []).filter(item => !explained.has(`${item.kind}:${item.name}`)),
  ];
  const warnings: RegistryInstallWarning[] = [
    ...(publishedAt !== undefined && isBrandNew(publishedAt, now)
      ? [{ code: 'brand-new' as const, text: brandNewWords(publishedAt, now, waitsUntil !== undefined) }]
      : publishedAt === undefined && waitsUntil !== undefined
        ? [{ code: 'brand-new' as const, text: unknownAgeWords(true) }]
        : []),
    ...lookAlikes(candidate, known)
      .slice(0, MOST_LOOK_ALIKES)
      .map((match): RegistryInstallWarning => ({ code: 'looks-like-another', text: match.text })),
  ];
  return {
    ...(publishedAt === undefined ? {} : { publishedAt }),
    ...(waitsUntil === undefined ? {} : { waitsUntil }),
    warnings,
  };
}

/**
 * Everything this machine declares, from every path: skills (any folder the skills inventory walks) and MCP setups
 * (components and project files). A kind that is off or unreadable adds nothing; it never blocks a review.
 */
export async function machineInventory(
  skills: { list(): Promise<readonly { readonly name: string }[]> },
  mcp: { servers(): Promise<readonly { readonly name: string }[]> },
): Promise<readonly InventoryItem[]> {
  const named = async (
    kind: InventoryItem['kind'],
    read: () => Promise<readonly { readonly name: string }[]>,
  ): Promise<readonly InventoryItem[]> => {
    try {
      return [...new Set((await read()).map(entry => entry.name))].map(name => ({ kind, name }));
    } catch {
      return [];
    }
  };
  return [...(await named('skill', () => skills.list())), ...(await named('mcp', () => mcp.servers()))];
}
