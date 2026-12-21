/**
 * The safety signals of one review (RG-15), judged from what this machine knows: how old the item is and whether it
 * must wait, and whether its name is a near miss of something already installed here or of a well-known name.
 *
 * "Installed here" means what this daemon's own install records say, by kind. A skill or server put there by hand is not
 * in those records, and nothing here reads the disk to find out: a signal that needs the disk is a signal that can fail.
 */
import {
  brandNewWords,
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

/** Who published it, as one stable string. A public source is told apart by the owner part of its namespace. */
const originOf = (provenance: RegistryProvenance): string =>
  provenance.source === 'public'
    ? `public:${provenance.namespace.split('/')[0] ?? provenance.namespace}`
    : provenance.publisher;

const knownKind = (provenance: RegistryProvenance): KnownItem['kind'] => provenance.kind;

/** Something an install record says is here. */
export const knownFromRecord = (record: RegistryInstallRecord): KnownItem => ({
  kind: knownKind(record.provenance),
  name: knownName(record.provenance),
  origin: originOf(record.provenance),
});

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
  readonly publishedAt: string | undefined;
  readonly now: number;
}): SafetySignals {
  const { provenance, publishedAt, now } = input;
  const waitsUntil = waitFor(provenance.source, publishedAt, now);
  const candidate: KnownItem = { kind: input.itemKind, name: knownName(provenance), origin: originOf(provenance) };
  const warnings: RegistryInstallWarning[] = [
    ...(publishedAt !== undefined && isBrandNew(publishedAt, now)
      ? [{ code: 'brand-new' as const, text: brandNewWords(publishedAt, now, waitsUntil !== undefined) }]
      : []),
    ...lookAlikes(candidate, input.installed.map(knownFromRecord))
      .slice(0, MOST_LOOK_ALIKES)
      .map((match): RegistryInstallWarning => ({ code: 'looks-like-another', text: match.text })),
  ];
  return {
    ...(publishedAt === undefined ? {} : { publishedAt }),
    ...(waitsUntil === undefined ? {} : { waitsUntil }),
    warnings,
  };
}
