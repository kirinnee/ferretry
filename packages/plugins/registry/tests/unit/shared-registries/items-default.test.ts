import { describe, it } from 'bun:test';
import { REGISTRIES_MAX_PER_PUBLISHER, SHARED_ITEMS_MAX } from '../../../daemon/lib/boundary.ts';
import should from 'should';
import {
  type RegistryDocument,
  type StoredSharedItem,
  withRegistry,
  withDefault,
  withListedItem,
  withNewItem,
} from '../../../daemon/lib/shared-registries/document.ts';
import { RegistryRefusal } from '../../../daemon/lib/shared-registries/refusal.ts';
import { rig, SKILL_MD, SKILL_PATH } from './support.ts';

const refusal = async (work: () => Promise<unknown>): Promise<RegistryRefusal> => {
  try {
    await work();
  } catch (error) {
    if (error instanceof RegistryRefusal) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

const refusalOf = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    if (error instanceof RegistryRefusal) return error.refusal;
    throw error;
  }
  throw new Error('expected a refusal');
};

/** One skill, listed live by the first of two registries. */
async function twoRegistry() {
  const r = await rig();
  const first = await r.service.create({ name: 'First' });
  const second = await r.service.create({ name: 'Second' });
  const preview = await r.service.previewItem(first.id, { source: { kind: 'skill', skill: 'demo' } });
  const added = await r.service.addItem(first.id, { source: { kind: 'skill', skill: 'demo' }, digest: preview.digest });
  return { r, first, second, added };
}

describe('the default registry', () => {
  it('should become the default without a revision, once, and be named in both lists', async () => {
    const { r, first, second } = await twoRegistry();
    const writes = r.documents.writes;
    const made = await r.service.update(second.id, { role: 'default' });
    should(made.role).equal('default');
    should(made.revision).equal(second.revision);
    should(made.issuedAt).equal(second.issuedAt);
    should(r.documents.writes).equal(writes + 1);
    await r.service.update(second.id, { role: 'default' });
    should(r.documents.writes).equal(writes + 1);
    const listed = await r.service.list();
    should(listed.defaultRegistryId).equal(second.id);
    should(listed.registries.map(registry => registry.role)).eql(['collection', 'default']);
    should((await r.service.listItems()).defaultRegistryId).equal(second.id);
    await r.service.update(first.id, { role: 'default' });
    should((await r.service.list()).defaultRegistryId).equal(first.id);
  });

  it('should be renamed and made the default in one request', async () => {
    const { r, second } = await twoRegistry();
    const both = await r.service.update(second.id, { name: 'Renamed', role: 'default' });
    should([both.name, both.role, both.revision]).eql(['Renamed', 'default', second.revision + 1]);
  });

  it('should be forgotten when it is deleted, with its items kept', async () => {
    const { r, first, added } = await twoRegistry();
    await r.service.update(first.id, { role: 'default' });
    await r.service.remove(first.id);
    const listed = await r.service.list();
    should(listed.defaultRegistryId).equal(undefined);
    const items = await r.service.listItems();
    should(items.items.map(item => item.itemId)).eql([added.itemId]);
    should(items.items[0]?.registries).eql([]);
  });

  it('should be refused for an unknown registry', async () => {
    const { r } = await twoRegistry();
    should(
      (await refusal(async () => await r.service.update('cat_unknown00000000000000', { role: 'default' }))).refusal,
    ).equal('registry_unknown');
  });
});

describe('one item in many registries', () => {
  it('should list an item the machine keeps in a second registry, bumping only that one', async () => {
    const { r, first, second, added } = await twoRegistry();
    const other = await r.service.previewItem(first.id, { source: { kind: 'mcp', mcp: 'files' } });
    await r.service.addItem(first.id, { source: { kind: 'mcp', mcp: 'files' }, digest: other.digest });
    const listed = await r.service.addItem(second.id, { itemId: added.itemId, version: 1 });
    should(listed.revision).equal(second.revision + 1);
    should(listed.itemVersion).equal(1);
    should(listed.digest).not.equal(added.digest);
    const registries = (await r.service.list()).registries;
    should(registries.find(registry => registry.id === first.id)?.revision).equal(added.revision + 1);
    should(registries.find(registry => registry.id === second.id)?.items.map(item => item.itemId)).eql([added.itemId]);
    const file = await r.service.exportRegistry(second.id, {});
    should(file.items.map(item => item.itemId)).eql([added.itemId]);
    should(file.signedManifest.manifest.items[0]?.digest).equal(listed.digest);
    should((await r.service.frozenItem(first.id, added.itemId, 1)).registryId).equal(first.id);
    should((await r.service.frozenItem(second.id, added.itemId, 1)).registryId).equal(second.id);
  });

  it('should bump every registry that lists it live when a new version is published', async () => {
    const { r, first, second, added } = await twoRegistry();
    await r.service.addItem(second.id, { itemId: added.itemId, version: 1 });
    r.clock.ms += 1000;
    r.tree.set(SKILL_PATH, { 'SKILL.md': SKILL_MD, 'notes.txt': 'new notes' });
    const preview = await r.service.previewItem(first.id, { itemId: added.itemId });
    await r.service.publishVersion(first.id, added.itemId, { digest: preview.digest });
    const registries = (await r.service.list()).registries;
    should(registries.map(registry => registry.revision)).eql([added.revision + 1, 3]);
    for (const registry of registries) should(registry.items[0]?.current).equal(2);
    should((await r.service.frozenItem(second.id, added.itemId, 2)).itemVersion).equal(2);
    should((await r.service.exportRegistry(second.id, {})).items[0]?.itemVersion).equal(2);
  });

  it('should refuse an item already live, a stale version, an unknown item and a taken name', async () => {
    const { r, first, second, added } = await twoRegistry();
    should(
      (await refusal(async () => await r.service.addItem(first.id, { itemId: added.itemId, version: 1 }))).refusal,
    ).equal('item_listed');
    should(
      (await refusal(async () => await r.service.addItem(second.id, { itemId: added.itemId, version: 2 }))).refusal,
    ).equal('current_changed');
    should(
      (
        await refusal(
          async () => await r.service.addItem(second.id, { itemId: 'itm_unknown000000000000000', version: 1 }),
        )
      ).refusal,
    ).equal('item_unknown');
    should(
      (
        await refusal(
          async () => await r.service.addItem('cat_unknown00000000000000', { itemId: added.itemId, version: 1 }),
        )
      ).refusal,
    ).equal('registry_unknown');
    const lookalike = await r.service.previewItem(second.id, { source: { kind: 'skill', skill: 'demo' } });
    await r.service.addItem(second.id, { source: { kind: 'skill', skill: 'demo' }, digest: lookalike.digest });
    should(
      (await refusal(async () => await r.service.addItem(second.id, { itemId: added.itemId, version: 1 }))).refusal,
    ).equal('name_taken');
  });

  it('should list a withdrawn entry again in place, with its order kept', async () => {
    const { r, first, added } = await twoRegistry();
    const mcp = await r.service.previewItem(first.id, { source: { kind: 'mcp', mcp: 'files' } });
    const second = await r.service.addItem(first.id, { source: { kind: 'mcp', mcp: 'files' }, digest: mcp.digest });
    await r.service.withdraw(first.id, added.itemId);
    const again = await r.service.addItem(first.id, { itemId: added.itemId, version: 1 });
    should(again.digest).equal(added.digest);
    const items = (await r.service.list()).registries[0]?.items ?? [];
    should(items.map(item => item.itemId)).eql([added.itemId, second.itemId]);
    should(items.every(item => item.withdrawnAt === undefined)).equal(true);
  });

  it('should show the frozen current version of an item the registry does not list, and read no source', async () => {
    const { r, second, added } = await twoRegistry();
    r.tree.set(SKILL_PATH, { 'SKILL.md': 'changed after the freeze' });
    r.skills = [];
    const preview = await r.service.previewItem(second.id, { itemId: added.itemId });
    should([preview.registryId, preview.itemId, preview.version, preview.name]).eql([
      second.id,
      added.itemId,
      1,
      'demo',
    ]);
    should(preview.problems).eql([]);
    should(preview.review.some(entry => entry.text.includes('Body'))).equal(true);
    should(preview.location).equal(SKILL_PATH);
    await r.service.addItem(second.id, { itemId: added.itemId, version: preview.version });
    await r.service.withdraw(second.id, added.itemId);
    const withdrawn = await r.service.previewItem(second.id, { itemId: added.itemId });
    should(withdrawn.digest).equal(preview.digest);
  });

  it('should name an MCP setup by its name in the frozen review', async () => {
    const r = await rig();
    const first = await r.service.create({ name: 'First' });
    const second = await r.service.create({ name: 'Second' });
    const preview = await r.service.previewItem(first.id, { source: { kind: 'mcp', mcp: 'files' } });
    const added = await r.service.addItem(first.id, { source: { kind: 'mcp', mcp: 'files' }, digest: preview.digest });
    const frozen = await r.service.previewItem(second.id, { itemId: added.itemId });
    should(frozen.location).equal('files');
    should(frozen.kind).equal('mcp');
  });

  it('should refuse a preview of an unknown item, and report a damaged copy as store_damaged', async () => {
    const { r, second, added } = await twoRegistry();
    should(
      (await refusal(async () => await r.service.previewItem(second.id, { itemId: 'itm_unknown000000000000000' })))
        .refusal,
    ).equal('item_unknown');
    r.blobs.blobs.clear();
    should((await refusal(async () => await r.service.previewItem(second.id, { itemId: added.itemId }))).refusal).equal(
      'store_damaged',
    );
    should(
      (await refusal(async () => await r.service.addItem(second.id, { itemId: added.itemId, version: 1 }))).refusal,
    ).equal('store_damaged');
  });
});

describe('every item this machine keeps', () => {
  it('should list each item once, with the registries that list it and where each version is used', async () => {
    const { r, first, second, added } = await twoRegistry();
    await r.service.addItem(second.id, { itemId: added.itemId, version: 1 });
    await r.service.withdraw(first.id, added.itemId);
    const list = await r.service.listItems();
    should(list.items).have.length(1);
    const item = list.items[0];
    should(item?.current).equal(1);
    should(item?.registries.map(registry => [registry.registryId, registry.state])).eql([
      [first.id, 'withdrawn'],
      [second.id, 'live'],
    ]);
    should(item?.registries[0]?.withdrawnAt).be.a.String();
    should(item?.versions[0]?.usedBy.registryIds).eql([second.id]);
    should(item?.versions[0]?.fileCount).be.a.Number();
    should(item?.sourceState).equal(undefined);
  });

  it('should say whether the source changed only when asked, and for an MCP setup too', async () => {
    const { r, added } = await twoRegistry();
    const mcp = await r.service.previewItem((await r.service.list()).registries[0]?.id ?? '', {
      source: { kind: 'mcp', mcp: 'files' },
    });
    await r.service.addItem((await r.service.list()).registries[0]?.id ?? '', {
      source: { kind: 'mcp', mcp: 'files' },
      digest: mcp.digest,
    });
    const same = await r.service.listItems({ sourceState: true });
    should(same.items.map(item => item.sourceState)).eql(['unchanged', 'unchanged']);
    r.tree.set(SKILL_PATH, { 'SKILL.md': SKILL_MD, 'a.txt': 'a' });
    r.servers = [];
    const moved = await r.service.listItems({ sourceState: true });
    should(moved.items.map(item => item.sourceState)).eql(['changed', 'unavailable']);
    should(moved.items[1]?.sourceNote).be.a.String();
    should(moved.items[0]?.itemId).equal(added.itemId);
  });

  it('should be empty on a fresh machine', async () => {
    const r = await rig();
    const list = await r.service.listItems();
    should(list.items).eql([]);
    should(list.defaultRegistryId).equal(undefined);
  });
});

describe('the caps and the document rules', () => {
  const emptyRegistry = (id: string, name: string) => ({
    id,
    name,
    description: '',
    publisherName: 'studio',
    visibility: 'members' as const,
    revision: 1,
    issuedAt: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
    entries: [],
  });
  const filler = (index: number): StoredSharedItem =>
    ({
      itemId: `itm_${String(index).padStart(22, '0')}`,
      kind: 'skill',
      name: `s${index}`,
      versions: [],
    }) as unknown as StoredSharedItem;

  it('should refuse a registry past the cap and an item past the cap', () => {
    const registries = Array.from({ length: REGISTRIES_MAX_PER_PUBLISHER }, (_, index) =>
      emptyRegistry(`cat_${String(index).padStart(22, '0')}`, `c${index}`),
    );
    const full: RegistryDocument = { schemaVersion: 1, items: [], registries };
    should(
      refusalOf(() =>
        withRegistry(full, {
          id: 'cat_new',
          name: 'one more',
          description: '',
          publisherName: 'x',
          now: '2026-01-02T00:00:00.000Z',
        }),
      ),
    ).equal('registries_full');
    const items = Array.from({ length: SHARED_ITEMS_MAX }, (_, index) => filler(index));
    const stocked: RegistryDocument = { schemaVersion: 1, items, registries: [emptyRegistry('cat_one', 'one')] };
    should(
      refusalOf(() => withNewItem(stocked, 'cat_one', filler(SHARED_ITEMS_MAX), '2026-01-02T00:00:00.000Z')),
    ).equal('items_full');
  });

  it('should keep the default when listing, and say the same default changes nothing', () => {
    const document: RegistryDocument = { schemaVersion: 1, items: [], registries: [emptyRegistry('cat_one', 'one')] };
    const made = withDefault(document, 'cat_one');
    should(made.defaultRegistryId).equal('cat_one');
    should(withDefault(made, 'cat_one')).equal(made);
    should(refusalOf(() => withDefault(document, 'cat_two'))).equal('registry_unknown');
  });

  it('should refuse to list an item in a registry that is full', () => {
    const registry = emptyRegistry('cat_one', 'one');
    const item = { ...filler(1), current: 1 };
    const document: RegistryDocument = {
      schemaVersion: 1,
      items: [item],
      registries: [
        registry,
        {
          ...emptyRegistry('cat_two', 'two'),
          entries: Array.from({ length: 256 }, (_, index) => ({
            itemId: filler(index + 10).itemId,
            addedAt: registry.createdAt,
            sinceVersion: 1,
          })),
        },
      ],
    };
    document.items.push(...Array.from({ length: 256 }, (_, index) => filler(index + 10)));
    should(refusalOf(() => withListedItem(document, 'cat_two', item.itemId, 1, {}, '2026-01-02T00:00:00.000Z'))).equal(
      'registry_full',
    );
  });
});

describe('what a registry serves of an item it joined later', () => {
  async function newerVersion(r: Awaited<ReturnType<typeof rig>>, registryId: string, itemId: string) {
    r.clock.ms += 1000;
    r.tree.set(SKILL_PATH, { 'SKILL.md': SKILL_MD, 'notes.txt': `notes ${r.clock.ms}` });
    const preview = await r.service.previewItem(registryId, { itemId });
    await r.service.publishVersion(registryId, itemId, { digest: preview.digest });
  }

  it('should refuse a version published before the item joined, and serve the current one', async () => {
    const { r, first, second, added } = await twoRegistry();
    await newerVersion(r, first.id, added.itemId);
    r.clock.ms += 1000;
    await r.service.addItem(second.id, { itemId: added.itemId, version: 2 });
    should((await r.service.frozenItem(second.id, added.itemId, 2)).itemVersion).equal(2);
    should((await refusal(async () => await r.service.frozenItem(second.id, added.itemId, 1))).refusal).equal(
      'item_unknown',
    );
    should((await r.service.frozenItem(first.id, added.itemId, 1)).itemVersion).equal(1);
  });

  it('should serve a version published after the item joined', async () => {
    const { r, first, second, added } = await twoRegistry();
    r.clock.ms += 1000;
    await r.service.addItem(second.id, { itemId: added.itemId, version: 1 });
    await newerVersion(r, first.id, added.itemId);
    should((await r.service.frozenItem(second.id, added.itemId, 1)).itemVersion).equal(1);
    should((await r.service.frozenItem(second.id, added.itemId, 2)).itemVersion).equal(2);
  });

  it('should serve a non-current version published after the item joined', async () => {
    const { r, first, second, added } = await twoRegistry();
    await r.service.addItem(second.id, { itemId: added.itemId, version: 1 });
    await newerVersion(r, first.id, added.itemId);
    await newerVersion(r, first.id, added.itemId);
    should((await r.service.frozenItem(second.id, added.itemId, 2)).itemVersion).equal(2);
    should((await r.service.frozenItem(second.id, added.itemId, 3)).itemVersion).equal(3);
  });

  it('should refuse the older version even when a clock correction makes it look newer', async () => {
    const r = await rig();
    const first = await r.service.create({ name: 'First' });
    const second = await r.service.create({ name: 'Second' });
    r.clock.ms += 5000;
    const preview = await r.service.previewItem(first.id, { source: { kind: 'skill', skill: 'demo' } });
    const added = await r.service.addItem(first.id, {
      source: { kind: 'skill', skill: 'demo' },
      digest: preview.digest,
    });
    await newerVersion(r, first.id, added.itemId);
    r.clock.ms -= 4000;
    await r.service.addItem(second.id, { itemId: added.itemId, version: 2 });
    should((await refusal(async () => await r.service.frozenItem(second.id, added.itemId, 1))).refusal).equal(
      'item_unknown',
    );
    should((await r.service.frozenItem(second.id, added.itemId, 2)).itemVersion).equal(2);
  });

  it('should bump a relisted registry, forget what it served before, and leave a withdrawn registry alone on a publish', async () => {
    const { r, first, second, added } = await twoRegistry();
    await r.service.addItem(second.id, { itemId: added.itemId, version: 1 });
    await r.service.withdraw(second.id, added.itemId);
    const withdrawnRevision = (await r.service.list()).registries.find(registry => registry.id === second.id)?.revision;
    const writes = r.documents.writes;
    await newerVersion(r, first.id, added.itemId);
    should(r.documents.writes).equal(writes + 1);
    should((await r.service.list()).registries.find(registry => registry.id === second.id)?.revision).equal(
      withdrawnRevision,
    );
    r.clock.ms += 1000;
    const relisted = await r.service.addItem(second.id, { itemId: added.itemId, version: 2 });
    should(relisted.revision).equal((withdrawnRevision ?? 0) + 1);
    should((await r.service.frozenItem(second.id, added.itemId, 2)).itemVersion).equal(2);
    should((await refusal(async () => await r.service.frozenItem(second.id, added.itemId, 1))).refusal).equal(
      'item_unknown',
    );
  });

  it('should refuse a registry past the cap through create', async () => {
    const r = await rig();
    for (let index = 0; index < REGISTRIES_MAX_PER_PUBLISHER; index += 1) await r.service.create({ name: `c${index}` });
    should((await refusal(async () => await r.service.create({ name: 'one more' }))).refusal).equal('registries_full');
  });

  it('should refuse a registry that serves an item from a version it does not have', async () => {
    const { r, first } = await twoRegistry();
    const doc = r.documents.document;
    r.documents.document = {
      ...doc,
      registries: doc.registries.map(registry =>
        registry.id === first.id
          ? { ...registry, entries: registry.entries.map(entry => ({ ...entry, sinceVersion: 9 })) }
          : registry,
      ),
    };
    const writes = r.documents.writes;
    should((await refusal(async () => await r.service.create({ name: 'Third' }))).refusal).equal('store_damaged');
    should(r.documents.writes).equal(writes);
  });

  it('should write nothing when the change would break the schema', async () => {
    const { r, first, added } = await twoRegistry();
    const doc = r.documents.document;
    r.documents.document = {
      ...doc,
      items: doc.items.map(item => ({
        ...item,
        versions: item.versions.map(version => {
          const { [first.id]: _gone, ...bindings } = version.bindings;
          return { ...version, bindings };
        }),
      })),
    };
    const writes = r.documents.writes;
    should((await refusal(async () => await r.service.create({ name: 'Third' }))).refusal).equal('store_damaged');
    should(r.documents.writes).equal(writes);
    should(added.itemId).be.a.String();
  });
});

describe('a listing with a binding missing', () => {
  it('should refuse rather than write a document the schema would not accept', () => {
    const registry = {
      id: 'cat_one',
      name: 'one',
      description: '',
      publisherName: 'studio',
      visibility: 'members' as const,
      revision: 1,
      issuedAt: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      entries: [],
    };
    const item = {
      itemId: 'itm_one',
      kind: 'skill',
      name: 'one',
      current: 1,
      versions: [{ version: 1, bindings: {} }],
    } as unknown as StoredSharedItem;
    const document = { schemaVersion: 1, items: [item], registries: [registry] } as unknown as RegistryDocument;
    should(refusalOf(() => withListedItem(document, 'cat_one', 'itm_one', 1, {}, '2026-01-02T00:00:00.000Z'))).equal(
      'store_damaged',
    );
  });
});
