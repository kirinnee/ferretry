/**
 * YOUR OWN ITEMS in Find (RG-7): every registry this machine publishes is a list, and what was downloaded from someone
 * else's registry stays findable under that registry's name, so a person finds what they already have.
 */
import type { RegistryFindEntry } from '../../../contract/find.ts';
import { REGISTRY_PUBLISHED_KINDS } from '../../../contract/wire.ts';
import type { RegistryInstallList } from '../../../contract/wire/registry-install.ts';
import type { OwnedRegistryList } from '../../../contract/wire/shared-registry-owner.ts';
import type { FindListSource } from './read-list.ts';
import type { FindOwnLists } from './service.ts';
import type { FindInstalledFact } from './port.ts';

/** Current install marks, independent of reading any registry or public list. */
export function findInstalledFacts({ installs }: RegistryInstallList): readonly FindInstalledFact[] {
  const facts = new Map<string, FindInstalledFact>();
  for (const { provenance } of installs) {
    if (provenance.source === 'public') {
      if (provenance.find !== undefined) {
        const match = `public:${provenance.find.list}/${provenance.find.key}`;
        facts.set(match, { match, version: provenance.revision });
      }
      continue;
    }
    if (provenance.source === 'link') continue;
    const match = `registry:${provenance.registryId}/${provenance.itemId}`;
    const held = facts.get(match);
    if (held === undefined || Number(held.version) < provenance.version)
      facts.set(match, { match, version: String(provenance.version) });
  }
  return [...facts.values()];
}

export interface FindOwnDeps {
  /** This machine's registries; a damaged store throws, and the older copy of them stays. */
  readonly registries: () => Promise<OwnedRegistryList>;
  readonly installs: () => Promise<RegistryInstallList>;
}

/** A list whose rows are already in hand: one page. */
const held = (
  id: string,
  name: string,
  type: FindListSource['type'],
  publisher: string,
  entries: readonly RegistryFindEntry[],
): FindListSource => ({ id, name, type, publisher, page: async () => ({ entries }) });

const published = (kind: string): RegistryFindEntry['kind'] | undefined =>
  REGISTRY_PUBLISHED_KINDS.find(known => known === kind);

export async function findOwnLists(deps: FindOwnDeps): Promise<FindOwnLists> {
  const [{ publisher, registries }, { installs }] = await Promise.all([deps.registries(), deps.installs()]);
  const mine = registries.map(registry =>
    held(
      registry.id,
      registry.name,
      'yours',
      publisher,
      registry.items.flatMap(item => {
        const kind = published(item.kind);
        if (kind === undefined || item.withdrawnAt !== undefined) return [];
        const version = item.current ?? item.versions.at(-1)?.version;
        return [{ key: item.itemId, kind, name: item.name, summary: item.summary, version: String(version) }];
      }),
    ),
  );
  const own = new Set(registries.map(registry => registry.id));
  // The newest install of each item says which version is here.
  const newest = new Map<
    string,
    Extract<RegistryInstallList['installs'][number]['provenance'], { source: 'registry' }>
  >();
  for (const { provenance } of installs) {
    if (provenance.source !== 'registry') continue;
    const match = `registry:${provenance.registryId}/${provenance.itemId}`;
    const held = newest.get(match);
    if (held === undefined || held.version < provenance.version) newest.set(match, provenance);
  }
  const others = new Map<string, { name: string; publisher: string; entries: RegistryFindEntry[] }>();
  for (const provenance of newest.values()) {
    const kind = published(provenance.kind);
    if (kind === undefined || own.has(provenance.registryId)) continue;
    const list = others.get(provenance.registryId) ?? {
      name: provenance.registryName,
      publisher: provenance.publisher,
      entries: [],
    };
    list.entries.push({ key: provenance.itemId, kind, name: provenance.name, version: String(provenance.version) });
    others.set(provenance.registryId, list);
  }
  return {
    sources: [...mine, ...[...others].map(([id, list]) => held(id, list.name, 'joined', list.publisher, list.entries))],
    installed: findInstalledFacts({ installs }),
  };
}
