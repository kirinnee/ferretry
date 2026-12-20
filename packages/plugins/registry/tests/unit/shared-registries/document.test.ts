import { describe, it } from 'bun:test';
import should from 'should';
import {
  bindingOf,
  type RegistryDocument,
  RegistryDocumentSchema,
  registriesListing,
  currentVersion,
  documentProblem,
  EMPTY_REGISTRIES_DOCUMENT,
  findRegistry,
  findEntry,
  itemOf,
  latestVersion,
  liveEntries,
  mayServe,
  offeredVersions,
  revisionsOf,
  sinceVersionOf,
  type StoredSharedItem,
  type StoredVersion,
  withRegistry,
  withRegistryPatch,
  withListedItem,
  withCurrentVersion,
  withRetired,
  withNewItem,
  withoutRegistry,
  withPublishedVersion,
  withWithdrawn,
} from '../../../daemon/lib/shared-registries/document.ts';
import { NORMALISED_REGISTRY_ID, NORMALISED_ITEM_ID } from '../../../daemon/lib/shared-registries/freeze.ts';
import type { RegistryRefusal } from '../../../daemon/lib/shared-registries/refusal.ts';

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-02T00:00:00.000Z';
const hex = (char: string) => `sha256:${char.repeat(64)}`;
const registryId = (n: number) => `cat_${String(n).padStart(22, 'A')}`;
const itemId = (n: number) => `itm_${String(n).padStart(22, 'A')}`;
const version = (n: number, char = 'a', listedBy: readonly number[] = [1]): StoredVersion => ({
  version: n,
  contentDigest: hex(char),
  size: 10,
  publishedAt: T1,
  summary: 'a summary',
  source: { kind: 'mcp', id: 'x', name: 'x' },
  bindings: Object.fromEntries(listedBy.map(c => [registryId(c), { digest: hex(String(c + n)), size: 11 }])),
});
const item = (n: number, name = `item${n}`, listedBy: readonly number[] = [1]): StoredSharedItem => ({
  itemId: itemId(n),
  kind: 'mcp',
  name,
  ownSummary: false,
  createdAt: T1,
  current: 1,
  versions: [version(1, 'a', listedBy)],
});
const refusalOf = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    return (error as RegistryRefusal).refusal;
  }
  return 'none';
};
const problemOf = (document: unknown): string | null => documentProblem(RegistryDocumentSchema.safeParse(document));

const one = withRegistry(EMPTY_REGISTRIES_DOCUMENT, {
  id: registryId(1),
  name: 'Team',
  description: '',
  publisherName: 'host',
  now: T1,
});
const two = withRegistry(one, { id: registryId(2), name: 'Other', description: '', publisherName: 'host', now: T1 });

describe('the registries document', () => {
  it('should parse a round trip and name the first problem of a damaged one', () => {
    should(RegistryDocumentSchema.safeParse(one).success).be.true();
    should(problemOf(one)).be.null();
    should(problemOf({ schemaVersion: 1, registries: [] })).match(/items/u);
    should(problemOf({ ...one, schemaVersion: 2 })).be.a.String();
    should(problemOf(7)).be.a.String();
    should(documentProblem({ success: false, error: { issues: [] } as never })).equal('it is malformed');
  });

  it('should refuse the placeholder ids a shared copy is stored under, wherever they would be used', () => {
    const added = withNewItem(one, registryId(1), item(1), T2);
    const registry = findRegistry(added, registryId(1));
    const bound = (key: string) => ({
      ...item(1),
      versions: [{ ...version(1), bindings: { [key]: { digest: hex('b'), size: 11 } } }],
    });
    should(
      problemOf({ ...one, registries: [{ ...findRegistry(one, registryId(1)), id: NORMALISED_REGISTRY_ID }] }),
    ).match(new RegExp(`${NORMALISED_REGISTRY_ID} is the placeholder.*registry id`, 'u'));
    should(
      problemOf({
        ...one,
        defaultRegistryId: NORMALISED_REGISTRY_ID,
        registries: [{ ...findRegistry(one, registryId(1)), id: NORMALISED_REGISTRY_ID }],
      }),
    ).match(/placeholder/u);
    should(problemOf({ ...added, items: [{ ...item(1), itemId: NORMALISED_ITEM_ID }] })).match(
      new RegExp(`${NORMALISED_ITEM_ID} is the placeholder.*item id`, 'u'),
    );
    should(problemOf({ ...added, items: [bound(NORMALISED_REGISTRY_ID)] })).be.a.String();
    should(
      problemOf({ ...added, registries: [{ ...registry, entries: [] }], items: [bound(registryId(1))] }),
    ).be.a.String();
  });

  it('should refuse the rules a shape cannot say', () => {
    const registry = findRegistry(one, registryId(1));
    const added = withNewItem(one, registryId(1), item(1), T2);
    const listed = findRegistry(added, registryId(1));
    const entry = { itemId: itemId(1), addedAt: T1 };
    const base = (patch: Partial<RegistryDocument>) => ({ ...added, ...patch });
    should(problemOf({ ...one, registries: [registry, registry] })).match(/listed twice/u);
    should(problemOf({ ...one, defaultRegistryId: registryId(9) })).match(/default registry/u);
    should(problemOf(base({ items: [item(1), item(1)] }))).match(/listed twice/u);
    should(problemOf(base({ items: [{ ...item(1), versions: [version(2)] }] }))).match(/in order/u);
    should(problemOf(base({ items: [{ ...item(1), current: 5 }] }))).match(/no version 5/u);
    should(problemOf(base({ items: [{ ...item(1), versions: [{ ...version(1), retiredAt: T1 }] }] }))).match(
      /retired/u,
    );
    should(problemOf(base({ items: [] }))).match(/not an item/u);
    should(problemOf(base({ registries: [{ ...listed, entries: [entry, entry] }] }))).match(/twice/u);
    should(
      problemOf(
        base({
          items: [item(1, 'same'), item(2, 'same')],
          registries: [{ ...listed, entries: [entry, { ...entry, itemId: itemId(2) }] }],
        }),
      ),
    ).match(/two live mcp items called same/u);
    should(
      problemOf(
        base({
          items: Array.from({ length: 201 }, (_, n) => item(n + 1)),
          registries: [
            { ...listed, entries: Array.from({ length: 201 }, (_, n) => ({ ...entry, itemId: itemId(n + 1) })) },
          ],
        }),
      ),
    ).match(/more than 200 live/u);
    should(
      problemOf(
        base({
          items: Array.from({ length: 1001 }, (_, n) => item(n + 1)),
          registries: [
            {
              ...listed,
              entries: Array.from({ length: 1001 }, (_, n) => ({ ...entry, itemId: itemId(n + 1), withdrawnAt: T1 })),
            },
          ],
        }),
      ),
    ).match(/more than 1000 withdrawn/u);
  });

  it('should refuse a live entry that serves from a version newer than the current one', () => {
    const added = withNewItem(one, registryId(1), item(1), T2);
    const listed = findRegistry(added, registryId(1));
    const entry = { itemId: itemId(1), addedAt: T1 };
    const twoVersions = { ...item(1), versions: [version(1), version(2)] };
    const serving = (patch: object) => ({
      ...added,
      items: [twoVersions],
      registries: [{ ...listed, entries: [{ ...entry, ...patch }] }],
    });
    should(problemOf(serving({ sinceVersion: 2 }))).match(/newer than its current version 1/u);
    should(problemOf(serving({ sinceVersion: 1 }))).be.null();
    should(problemOf(serving({ sinceVersion: 2, withdrawnAt: T2 }))).be.null();
    should(problemOf({ ...serving({ sinceVersion: 2 }), items: [{ ...twoVersions, current: 2 }] })).be.null();
  });

  it('should require a digest for every registry that lists an item, and for none that does not', () => {
    const added = withNewItem(one, registryId(1), item(1), T2);
    should(problemOf({ ...added, items: [{ ...item(1), versions: [{ ...version(1), bindings: {} }] }] })).match(
      /has no digest for/u,
    );
    should(problemOf({ ...added, items: [item(1, 'item1', [1, 2])] })).match(/does not list it/u);
    should(problemOf({ ...added, items: [item(1, 'item1', [1, 2])], registries: added.registries })).be.a.String();
  });
});

describe('reading the table', () => {
  it('should find a registry, its line for an item, and the item itself', () => {
    const added = withNewItem(two, registryId(1), item(1), T2);
    const registry = findRegistry(added, registryId(1));
    should(findEntry(registry, itemId(1)).addedAt).equal(T2);
    should(itemOf(added, itemId(1)).name).equal('item1');
    should(latestVersion(itemOf(added, itemId(1))).version).equal(1);
    should(currentVersion(itemOf(added, itemId(1))).version).equal(1);
    should(bindingOf(currentVersion(itemOf(added, itemId(1))), registryId(1)).size).equal(11);
    should(registriesListing(added, itemId(1)).map(listing => listing.id)).deepEqual([registryId(1)]);
    should(refusalOf(() => findEntry(findRegistry(one, registryId(1)), itemId(1)))).equal('item_unknown');
  });
});

describe('the revision rule', () => {
  it('should start at 1 and rise by exactly one per visible change', () => {
    const added = withNewItem(one, registryId(1), item(1), T2);
    should(findRegistry(added, registryId(1)).revision).equal(2);
    const next = withPublishedVersion(added, itemId(1), version(2, 'b'), T2);
    should(findRegistry(next, registryId(1)).revision).equal(3);
    should(itemOf(next, itemId(1)).current).equal(2);
    const out = withWithdrawn(next, registryId(1), itemId(1), T2);
    const registry = findRegistry(out, registryId(1));
    should(registry.revision).equal(4);
    should(registry.entries[0]?.withdrawnAt).equal(T2);
    should(liveEntries(registry)).have.length(0);
  });

  it('should raise every registry that lists the item live by one, in the one document it returns', () => {
    const shared = {
      ...two,
      items: [item(1, 'item1', [1, 2])],
      registries: two.registries.map(registry => ({ ...registry, entries: [{ itemId: itemId(1), addedAt: T1 }] })),
    };
    const next = withPublishedVersion(shared, itemId(1), version(2, 'b', [1, 2]), T2);
    should(next.registries.map(registry => registry.revision)).deepEqual([2, 2]);
    should(RegistryDocumentSchema.safeParse(next).success).be.true();
    const withdrawnHere = withWithdrawn(shared, registryId(2), itemId(1), T2);
    const again = withPublishedVersion(withdrawnHere, itemId(1), version(2, 'b', [1, 2]), T2);
    should(again.registries[0]?.revision).equal(2);
    should(again.registries[1]).equal(withdrawnHere.registries[1]);
  });

  it('should never move issuedAt backwards', () => {
    const later = withNewItem(one, registryId(1), item(1), '2025-01-01T00:00:00.000Z');
    should(findRegistry(later, registryId(1)).issuedAt).equal(T1);
  });

  it('should leave the document alone when a patch changes nothing, and bump on a rename or description', () => {
    should(withRegistryPatch(one, registryId(1), { name: 'Team' }, T2)).equal(one);
    const renamed = withRegistryPatch(one, registryId(1), { name: 'New' }, T2);
    should(findRegistry(renamed, registryId(1)).revision).equal(2);
    const described = withRegistryPatch(one, registryId(1), { description: 'hello' }, T2);
    should(findRegistry(described, registryId(1)).description).equal('hello');
  });
});

describe('publishing at the item', () => {
  const shared = (sinceVersion: number | undefined) => ({
    ...two,
    items: [{ ...item(1, 'item1', [1, 2]), current: 2, versions: [version(1, 'a', [1, 2]), version(2, 'b', [1, 2])] }],
    registries: two.registries.map((registry, index) => ({
      ...registry,
      entries: [
        { itemId: itemId(1), addedAt: T1, ...(index === 1 && sinceVersion !== undefined ? { sinceVersion } : {}) },
      ],
    })),
  });

  it('should raise every live registry once, in one change, and leave where each began serving alone', () => {
    const before = shared(2);
    const next = withPublishedVersion(before, itemId(1), version(3, 'c', [1, 2]), T2);
    should(next.registries.map(registry => registry.revision)).deepEqual([2, 2]);
    should(itemOf(next, itemId(1)).current).equal(3);
    should(next.registries.map(registry => registry.entries[0]?.sinceVersion)).deepEqual([undefined, 2]);
    should(RegistryDocumentSchema.safeParse(next).success).be.true();
  });

  it('should not raise a registry that took the item out, and should accept an item nobody lists', () => {
    const out = withWithdrawn(shared(undefined), registryId(2), itemId(1), T2);
    const next = withPublishedVersion(out, itemId(1), version(3, 'c', [1, 2]), T2);
    should(next.registries[0]?.revision).equal(findRegistry(out, registryId(1)).revision + 1);
    should(next.registries[1]).equal(out.registries[1]);
    const nobody = { ...one, items: [item(1, 'item1', [])] };
    should(withPublishedVersion(nobody, itemId(1), version(2, 'b', []), T2).registries).deepEqual(nobody.registries);
  });

  it('should refuse a version past the most one item keeps', () => {
    const full = {
      ...one,
      items: [
        {
          ...item(1, 'item1', []),
          current: 1000,
          versions: Array.from({ length: 1000 }, (_, n) => version(n + 1, 'a', [])),
        },
      ],
    };
    should(refusalOf(() => withPublishedVersion(full, itemId(1), version(1001, 'b', []), T2))).equal('items_full');
    const almost = {
      ...full,
      items: [
        {
          ...(full.items[0] as StoredSharedItem),
          versions: full.items[0]?.versions.slice(0, 999) as StoredVersion[],
          current: 999,
        },
      ],
    };
    should(refusalOf(() => withPublishedVersion(almost, itemId(1), version(1000, 'b', []), T2))).equal('none');
    should(refusalOf(() => withPublishedVersion(one, itemId(9), version(1, 'b', []), T2))).equal('item_unknown');
  });
});

describe('refusals', () => {
  it('should refuse a taken name, an unknown registry and an unknown item', () => {
    should(
      refusalOf(() =>
        withRegistry(one, { id: registryId(2), name: 'Team', description: '', publisherName: 'host', now: T1 }),
      ),
    ).equal('name_taken');
    should(refusalOf(() => withRegistryPatch(two, registryId(2), { name: 'Team' }, T2))).equal('name_taken');
    should(refusalOf(() => findRegistry(one, registryId(9)))).equal('registry_unknown');
    should(refusalOf(() => withoutRegistry(one, registryId(9)))).equal('registry_unknown');
    should(withoutRegistry(two, registryId(2)).registries).have.length(1);
  });

  it('should refuse a live item name twice, but allow it after a withdrawal', () => {
    const added = withNewItem(one, registryId(1), item(1, 'same'), T2);
    should(refusalOf(() => withNewItem(added, registryId(1), item(2, 'same'), T2))).equal('name_taken');
    const out = withWithdrawn(added, registryId(1), itemId(1), T2);
    should(refusalOf(() => withNewItem(out, registryId(1), item(2, 'same'), T2))).equal('none');
    const skill: StoredSharedItem = { ...item(3, 'same'), kind: 'skill' };
    should(refusalOf(() => withNewItem(added, registryId(1), skill, T2))).equal('none');
  });

  it('should refuse a second withdrawal of a withdrawn item', () => {
    const out = withWithdrawn(withNewItem(one, registryId(1), item(1), T2), registryId(1), itemId(1), T2);
    should(refusalOf(() => withWithdrawn(out, registryId(1), itemId(1), T2))).equal('item_withdrawn');
  });

  it('should stop at 200 live items and 1000 withdrawn ones', () => {
    const registry = findRegistry(one, registryId(1));
    const entries = (count: number, withdrawnAt?: string) =>
      Array.from({ length: count }, (_, n) => ({
        itemId: itemId(n + 1),
        addedAt: T1,
        ...(withdrawnAt ? { withdrawnAt } : {}),
      }));
    const items = (count: number) => Array.from({ length: count }, (_, n) => item(n + 1));
    const full = { ...one, items: items(200), registries: [{ ...registry, entries: entries(200) }] };
    should(refusalOf(() => withNewItem(full, registryId(1), item(500), T2))).equal('registry_full');
    const spent = {
      ...one,
      items: [...items(1000), item(2000)],
      registries: [{ ...registry, entries: [...entries(1000, T1), { itemId: itemId(2000), addedAt: T1 }] }],
    };
    should(refusalOf(() => withWithdrawn(spent, registryId(1), itemId(2000), T2))).equal('registry_full');
  });
});

describe('deleting a registry', () => {
  it('should keep its items and versions, take its digests and its default out, and leave the others alone', () => {
    const shared = {
      ...two,
      defaultRegistryId: registryId(1),
      items: [item(1, 'item1', [1, 2])],
      registries: two.registries.map(registry => ({ ...registry, entries: [{ itemId: itemId(1), addedAt: T1 }] })),
    };
    const gone = withoutRegistry(shared, registryId(1));
    should(gone.defaultRegistryId).be.undefined();
    should(gone.items).have.length(1);
    should(Object.keys(itemOf(gone, itemId(1)).versions[0]?.bindings ?? {})).deepEqual([registryId(2)]);
    should(RegistryDocumentSchema.safeParse(gone).success).be.true();
    const keeps = withoutRegistry(shared, registryId(2));
    should(keeps.defaultRegistryId).equal(registryId(1));
    should(withoutRegistry({ ...shared, defaultRegistryId: undefined }, registryId(2))).not.have.property(
      'defaultRegistryId',
    );
  });
});

describe('making a version current and retiring one', () => {
  const T3 = '2026-01-03T00:00:00.000Z';
  const three = (sinces: readonly (number | undefined)[]): RegistryDocument => ({
    ...two,
    items: [
      {
        ...item(1, 'item1', [1, 2]),
        current: 3,
        versions: [version(1, 'a', [1, 2]), version(2, 'b', [1, 2]), version(3, 'c', [1, 2])],
      },
    ],
    registries: two.registries.map((registry, index) => ({
      ...registry,
      entries: [
        { itemId: itemId(1), addedAt: T1, ...(sinces[index] === undefined ? {} : { sinceVersion: sinces[index] }) },
      ],
    })),
  });
  const retire = (document: RegistryDocument, n: number): RegistryDocument =>
    withRetired(document, itemId(1), n, true, T2);

  it('should leave every other item as it was when one version is retired', () => {
    const base = three([undefined, undefined]);
    const other = { ...item(2, 'item2', []), current: 1, versions: [version(1, 'd', [])] };
    const document: RegistryDocument = { ...base, items: [...base.items, other] };
    const next = retire(document, 1);
    should(next.items[1]).equal(other);
    should(itemOf(next, itemId(1)).versions[0]?.retiredAt).equal(T2);
  });

  it('should make an older kept version current for every live registry in one change', () => {
    const next = withCurrentVersion(three([undefined, undefined]), itemId(1), 2, 3, T2);
    should(itemOf(next, itemId(1)).current).equal(2);
    should(next.registries.map(registry => registry.revision)).deepEqual([2, 2]);
    should(next.registries.map(registry => registry.issuedAt)).deepEqual([T2, T2]);
    should(RegistryDocumentSchema.safeParse(next).success).be.true();
    should(revisionsOf(next, itemId(1))).deepEqual([
      { registryId: registryId(1), revision: 2 },
      { registryId: registryId(2), revision: 2 },
    ]);
  });

  it('should leave a registry that took the item out alone, and never lower where a registry began serving', () => {
    const out = withWithdrawn(three([undefined, 2]), registryId(2), itemId(1), T2);
    const next = withCurrentVersion(out, itemId(1), 1, 3, T3);
    should(next.registries[1]).equal(out.registries[1]);
    should(next.registries[0]?.revision).equal(out.registries[0]?.revision ? out.registries[0].revision + 1 : -1);
    const kept = withCurrentVersion(three([undefined, 2]), itemId(1), 2, 3, T2);
    should(kept.registries.map(registry => registry.entries[0]?.sinceVersion)).deepEqual([undefined, 2]);
    should(revisionsOf(out, itemId(1))).deepEqual([{ registryId: registryId(1), revision: 1 }]);
  });

  it('should refuse, naming the registries, a version older than when any live registry began serving the item', () => {
    const joined = three([undefined, 3]);
    let message = '';
    try {
      withCurrentVersion(joined, itemId(1), 2, 3, T2);
    } catch (error) {
      message = (error as Error).message;
      should((error as RegistryRefusal).refusal).equal('version_before_join');
    }
    should(message).match(/Other/u);
    should(message).not.match(/Team/u);
    should(refusalOf(() => withCurrentVersion(joined, itemId(1), 1, 3, T2))).equal('version_before_join');
    const both = three([2, 3]);
    should(refusalOf(() => withCurrentVersion(both, itemId(1), 1, 3, T2))).equal('version_before_join');
  });

  it('should refuse a stale page, an unknown version, a retired one, and the one already current', () => {
    const start = three([undefined, undefined]);
    should(refusalOf(() => withCurrentVersion(start, itemId(1), 2, 2, T2))).equal('current_changed');
    should(refusalOf(() => withCurrentVersion(start, itemId(1), 9, 3, T2))).equal('version_unknown');
    should(refusalOf(() => withCurrentVersion(retire(start, 1), itemId(1), 1, 3, T2))).equal('version_retired');
    should(refusalOf(() => withCurrentVersion(start, itemId(1), 3, 3, T2))).equal('nothing_to_publish');
  });

  it('should retire a version, stamp when, and raise every live registry once', () => {
    const next = retire(three([undefined, undefined]), 2);
    should(itemOf(next, itemId(1)).versions.map(each => each.retiredAt)).deepEqual([undefined, T2, undefined]);
    should(next.registries.map(registry => registry.revision)).deepEqual([2, 2]);
    should(RegistryDocumentSchema.safeParse(next).success).be.true();
  });

  it('should bring a retired version back, clearing the stamp and raising every live registry', () => {
    const retired = retire(three([undefined, undefined]), 2);
    const back = withRetired(retired, itemId(1), 2, false, T3);
    should(itemOf(back, itemId(1)).versions.map(each => each.retiredAt)).deepEqual([undefined, undefined, undefined]);
    should('retiredAt' in (itemOf(back, itemId(1)).versions[1] ?? {})).be.false();
    should(back.registries.map(registry => registry.revision)).deepEqual([3, 3]);
  });

  it('should change nothing when the version already is in the state asked for', () => {
    const start = three([undefined, undefined]);
    should(withRetired(start, itemId(1), 2, false, T2)).equal(start);
    const retired = retire(start, 2);
    should(withRetired(retired, itemId(1), 2, true, T3)).equal(retired);
  });

  it('should refuse to retire the current version or one the item never had', () => {
    const start = three([undefined, undefined]);
    should(refusalOf(() => retire(start, 3))).equal('version_current');
    should(refusalOf(() => retire(start, 9))).equal('version_unknown');
    should(refusalOf(() => withRetired(start, itemId(1), 3, false, T2))).equal('none');
  });

  it('should offer a registry only the versions from where it began serving, never a retired one, and always the current', () => {
    const document = retire(three([undefined, 3]), 2);
    const item1 = itemOf(document, itemId(1));
    const numbers = (index: number): number[] =>
      offeredVersions(item1, findEntry(document.registries[index] as never, itemId(1))).map(each => each.version);
    should(numbers(0)).deepEqual([1, 3]);
    should(numbers(1)).deepEqual([3]);
    should(sinceVersionOf({ itemId: itemId(1), addedAt: T1 })).equal(1);
    should(sinceVersionOf({ itemId: itemId(1), addedAt: T1, sinceVersion: 4 })).equal(4);
    const retiredCurrent = { ...item1, versions: item1.versions.map(each => ({ ...each, retiredAt: T2 })) };
    should(offeredVersions(retiredCurrent, { itemId: itemId(1), addedAt: T1 }).map(each => each.version)).deepEqual([
      3,
    ]);
  });

  it('should serve the version a registry began at and those published after, never the ones that already existed', () => {
    const entry = { itemId: itemId(1), addedAt: T1, sinceVersion: 3, joinedAtMax: 5 };
    should([2, 3, 4, 5, 6, 7].map(each => mayServe(entry, each))).deepEqual([false, true, false, false, true, true]);
    const open = { itemId: itemId(1), addedAt: T1, sinceVersion: 3 };
    should([2, 3, 4].map(each => mayServe(open, each))).deepEqual([false, true, true]);
    should(mayServe({ itemId: itemId(1), addedAt: T1 }, 1)).be.true();
  });

  it('should remember the newest version that existed when an item joined after a rollback, and offer around it', () => {
    const five = (current: number): RegistryDocument => {
      const base = three([undefined, undefined]);
      return {
        ...base,
        items: [
          {
            ...(base.items[0] as StoredSharedItem),
            current,
            versions: [1, 2, 3, 4, 5].map(each => version(each, 'a', [1, 2])),
          },
        ],
      };
    };
    const rolledBack = withCurrentVersion(five(5), itemId(1), 3, 5, T2);
    const everyVersion = Object.fromEntries([1, 2, 3, 4, 5].map(each => [each, { digest: hex('d'), size: 11 }]));
    const withD = withRegistry(rolledBack, {
      id: registryId(3),
      name: 'D',
      description: '',
      publisherName: 'host',
      now: T1,
    });
    const listed = withListedItem(withD, registryId(3), itemId(1), 3, everyVersion, T3);
    const entry = findEntry(findRegistry(listed, registryId(3)), itemId(1));
    should(entry.sinceVersion).equal(3);
    should(entry.joinedAtMax).equal(5);
    should(problemOf(listed)).be.null();
    const d = (document: RegistryDocument) => findEntry(findRegistry(document, registryId(3)), itemId(1));
    should(refusalOf(() => withCurrentVersion(listed, itemId(1), 4, 3, T3))).equal('version_before_join');
    const published = withPublishedVersion(listed, itemId(1), version(6, 'f', [1, 2, 3]), T3);
    should(offeredVersions(itemOf(published, itemId(1)), d(published)).map(each => each.version)).deepEqual([3, 6]);
    const relisted = withListedItem(
      withWithdrawn(published, registryId(3), itemId(1), T3),
      registryId(3),
      itemId(1),
      6,
      {},
      T3,
    );
    should(d(relisted).sinceVersion).equal(6);
    should(d(relisted).joinedAtMax).be.undefined();
  });

  it('should refuse a joinedAtMax no version can explain, and a current version the registry may not serve', () => {
    const base = three([2, undefined]);
    const withMax = (max: number, current = 3) => ({
      ...base,
      items: base.items.map(each => ({ ...each, current })),
      registries: base.registries.map((registry, index) => ({
        ...registry,
        entries: registry.entries.map(entry => (index === 0 ? { ...entry, joinedAtMax: max } : entry)),
      })),
    });
    should(problemOf(withMax(2))).match(/is not a version after 2/u);
    should(problemOf(withMax(4))).match(/is not a version after 2/u);
    should(problemOf(withMax(3, 3))).match(/without the versions up to 3/u);
    should(
      problemOf({ ...withMax(3, 3), items: withMax(3, 3).items.map(each => ({ ...each, current: 2 })) }),
    ).be.null();
  });

  it('should refuse a document in which a live line begins after the version the item serves', () => {
    const document = three([undefined, 3]);
    const broken = { ...document, items: document.items.map(each => ({ ...each, current: 2 })) };
    should(problemOf(broken)).match(/newer than its current version 2/u);
  });
});
