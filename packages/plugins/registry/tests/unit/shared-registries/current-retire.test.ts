import { describe, it } from 'bun:test';
import {
  verifySignedRegistryItemVersions,
  verifySignedRegistryManifest,
} from '../../../daemon/lib/relay-wire/index.ts';
import should from 'should';
import { RegistryRefusal } from '../../../daemon/lib/shared-registries/refusal.ts';
import { crypto, rig, SKILL_MD, SKILL_PATH } from './support.ts';

const refusal = async (work: () => Promise<unknown>): Promise<RegistryRefusal> => {
  try {
    await work();
  } catch (error) {
    if (error instanceof RegistryRefusal) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

const SOURCE = { kind: 'skill', skill: 'demo' } as const;
const V2 = { 'SKILL.md': SKILL_MD, 'notes.txt': 'notes', 'two.txt': 'two' };
const V3 = { ...V2, 'three.txt': 'three' };

type Rig = Awaited<ReturnType<typeof rig>>;

const publish = async (r: Rig, itemId: string, files: Record<string, string>) => {
  r.tree.set(SKILL_PATH, files);
  const preview = await r.service.previewItemVersion(itemId);
  return await r.service.publishItemVersion(itemId, { digest: preview.digest });
};

/** One skill at versions 1..3 (3 current). "First" has served it since 1; "Second" joined once 3 was current. */
async function joinedAtThree() {
  const r = await rig();
  const first = await r.service.create({ name: 'First' });
  const second = await r.service.create({ name: 'Second' });
  const preview = await r.service.previewItem(first.id, { source: SOURCE });
  const added = await r.service.addItem(first.id, { source: SOURCE, digest: preview.digest });
  await publish(r, added.itemId, V2);
  await publish(r, added.itemId, V3);
  await r.service.addItem(second.id, { itemId: added.itemId, version: 3 });
  return { r, first, second, itemId: added.itemId };
}

const revisionOf = (r: Rig, registryId: string) =>
  r.documents.document.registries.find(registry => registry.id === registryId)?.revision as number;

describe('making a version current', () => {
  it('should serve an older version everywhere in one write, rising each registry once', async () => {
    const r = await rig();
    const first = await r.service.create({ name: 'First' });
    const second = await r.service.create({ name: 'Second' });
    const preview = await r.service.previewItem(first.id, { source: SOURCE });
    const { itemId } = await r.service.addItem(first.id, { source: SOURCE, digest: preview.digest });
    await r.service.addItem(second.id, { itemId, version: 1 });
    await publish(r, itemId, V2);
    const writes = r.documents.writes;
    const before = [revisionOf(r, first.id), revisionOf(r, second.id)] as const;
    const answer = await r.service.makeCurrent(itemId, { version: 1, from: 2 });
    should(r.documents.writes).equal(writes + 1);
    should(answer.current).equal(1);
    should(answer.itemVersion).equal(1);
    should(answer.registries.map(each => each.registryId)).deepEqual([first.id, second.id]);
    should(answer.registries.map(each => each.revision)).deepEqual([before[0] + 1, before[1] + 1]);
    should((await r.service.signedManifest(first.id)).manifest.items[0]?.version).equal(1);
    should((await r.service.signedVersions(second.id, itemId)).versions.current).equal(1);
  });

  it('should answer only the registries that list the item, leaving an empty one alone', async () => {
    const r = await rig();
    const first = await r.service.create({ name: 'First' });
    const empty = await r.service.create({ name: 'Empty' });
    const preview = await r.service.previewItem(first.id, { source: SOURCE });
    const { itemId } = await r.service.addItem(first.id, { source: SOURCE, digest: preview.digest });
    await publish(r, itemId, V2);
    const emptyBefore = revisionOf(r, empty.id);
    const answer = await r.service.makeCurrent(itemId, { version: 1, from: 2 });
    should(answer.registries.map(each => each.registryId)).deepEqual([first.id]);
    should(revisionOf(r, empty.id)).equal(emptyBefore);
  });

  it('should refuse a version from before a live registry joined, naming it, and change nothing', async () => {
    const { r, first, itemId } = await joinedAtThree();
    const writes = r.documents.writes;
    const error = await refusal(async () => await r.service.makeCurrent(itemId, { version: 2, from: 3 }));
    should(error.refusal).equal('version_before_join');
    should(error.message).match(/Second/u);
    should(r.documents.writes).equal(writes);
    should(revisionOf(r, first.id)).be.a.Number();
    should(await r.service.currentOf(itemId)).equal(3);
  });

  it('should refuse a retired version, a stale page, and a version it never had', async () => {
    const r = await rig();
    const registry = await r.service.create({ name: 'First' });
    const preview = await r.service.previewItem(registry.id, { source: SOURCE });
    const { itemId } = await r.service.addItem(registry.id, { source: SOURCE, digest: preview.digest });
    await publish(r, itemId, V2);
    await r.service.setRetired(itemId, 1, true);
    should((await refusal(async () => await r.service.makeCurrent(itemId, { version: 1, from: 2 }))).refusal).equal(
      'version_retired',
    );
    should((await refusal(async () => await r.service.makeCurrent(itemId, { version: 1, from: 1 }))).refusal).equal(
      'current_changed',
    );
    should((await refusal(async () => await r.service.makeCurrent(itemId, { version: 7, from: 2 }))).refusal).equal(
      'version_unknown',
    );
  });
});

describe('a registry added after a rollback', () => {
  const V4 = { ...V3, 'four.txt': 'four' };
  const V5 = { ...V4, 'five.txt': 'five' };

  /** Versions 1..5 exist, 3 is current again, and "Late" has just been given the item. */
  async function rolledBackThenAdded() {
    const r = await rig();
    const first = await r.service.create({ name: 'First' });
    const late = await r.service.create({ name: 'Late' });
    const preview = await r.service.previewItem(first.id, { source: SOURCE });
    const { itemId } = await r.service.addItem(first.id, { source: SOURCE, digest: preview.digest });
    for (const files of [V2, V3, V4, V5]) await publish(r, itemId, files);
    await r.service.makeCurrent(itemId, { version: 3, from: 5 });
    await r.service.addItem(late.id, { itemId, version: 3 });
    return { r, first, late, itemId };
  }

  it('should never offer or serve the versions that existed when it joined, but its own and later ones', async () => {
    const { r, first, late, itemId } = await rolledBackThenAdded();
    const entry = r.documents.document.registries.find(registry => registry.id === late.id)?.entries[0];
    should(entry?.sinceVersion).equal(3);
    should(entry?.joinedAtMax).equal(5);
    should((await r.service.signedVersions(late.id, itemId)).versions.offered.map(each => each.version)).deepEqual([3]);
    should((await r.service.signedVersions(first.id, itemId)).versions.offered.map(each => each.version)).deepEqual([
      1, 2, 3, 4, 5,
    ]);
    for (const version of [1, 2, 4, 5])
      should((await refusal(async () => await r.service.frozenItem(late.id, itemId, version))).refusal).equal(
        'item_unknown',
      );
    should((await r.service.frozenItem(late.id, itemId, 3)).itemVersion).equal(3);
    const refused = await refusal(async () => await r.service.makeCurrent(itemId, { version: 5, from: 3 }));
    should(refused.refusal).equal('version_before_join');
    should(refused.message).match(/Late/u);
  });

  it('should get the next version published, and serve it along with the one it began at', async () => {
    const { r, late, itemId } = await rolledBackThenAdded();
    const next = await publish(r, itemId, { ...V5, 'six.txt': 'six' });
    should(next.itemVersion).equal(6);
    should((await r.service.signedVersions(late.id, itemId)).versions.offered.map(each => each.version)).deepEqual([
      3, 6,
    ]);
    should((await r.service.frozenItem(late.id, itemId, 6)).itemVersion).equal(6);
    should((await r.service.frozenItem(late.id, itemId, 3)).itemVersion).equal(3);
    should((await refusal(async () => await r.service.frozenItem(late.id, itemId, 4))).refusal).equal('item_unknown');
  });
});

describe('a document the commit rules would refuse', () => {
  const V4 = { ...V3, 'four.txt': 'four' };
  const V5 = { ...V4, 'five.txt': 'five' };

  /** Versions 1..5 exist, 3 is current, and "Late" lists the item. The tests then break one line of Late's. */
  async function lateAtThree() {
    const r = await rig();
    const first = await r.service.create({ name: 'First' });
    const late = await r.service.create({ name: 'Late' });
    const preview = await r.service.previewItem(first.id, { source: SOURCE });
    const { itemId } = await r.service.addItem(first.id, { source: SOURCE, digest: preview.digest });
    for (const files of [V2, V3, V4, V5]) await publish(r, itemId, files);
    await r.service.makeCurrent(itemId, { version: 3, from: 5 });
    await r.service.addItem(late.id, { itemId, version: 3 });
    return { r, late, itemId };
  }

  const breakLate = async (change: { sinceVersion: number; joinedAtMax?: number }) => {
    const { r, late, itemId } = await lateAtThree();
    const document = r.documents.document;
    r.documents.document = {
      ...document,
      registries: document.registries.map(registry =>
        registry.id === late.id
          ? { ...registry, entries: registry.entries.map(entry => ({ ...entry, ...change })) }
          : registry,
      ),
    };
    const writes = r.documents.writes;
    const damaged = await refusal(async () => await r.service.setRetired(itemId, 1, true));
    should(damaged.refusal).equal('store_damaged');
    should(r.documents.writes).equal(writes);
  };

  it('should refuse a live line that began at a version newer than the one served, though that version exists', async () => {
    await breakLate({ sinceVersion: 4 });
  });

  it('should refuse a live line whose joinedAtMax covers the version served', async () => {
    await breakLate({ sinceVersion: 1, joinedAtMax: 5 });
  });

  it('should refuse a joinedAtMax that is not above sinceVersion, or is past the last version', async () => {
    await breakLate({ sinceVersion: 3, joinedAtMax: 3 });
    await breakLate({ sinceVersion: 3, joinedAtMax: 6 });
  });
});

describe('publishing a version make-current would not accept', () => {
  const V3SAME = V3;

  it('should publish the content of a version a later registry may not serve as a new number', async () => {
    const r = await rig();
    const first = await r.service.create({ name: 'First' });
    const late = await r.service.create({ name: 'Late' });
    const preview = await r.service.previewItem(first.id, { source: SOURCE });
    const { itemId } = await r.service.addItem(first.id, { source: SOURCE, digest: preview.digest });
    await publish(r, itemId, V2);
    await publish(r, itemId, V3SAME);
    await r.service.makeCurrent(itemId, { version: 1, from: 3 });
    await r.service.addItem(late.id, { itemId, version: 1 });
    // Version 3 cannot be made current (Late may not serve it), so the same content must not be refused as "version 3 again".
    r.tree.set(SKILL_PATH, V3SAME);
    const shown = await r.service.previewItemVersion(itemId);
    should(shown.sameAsVersion).be.undefined();
    should((await refusal(async () => await r.service.makeCurrent(itemId, { version: 3, from: 1 }))).refusal).equal(
      'version_before_join',
    );
    const written = await r.service.publishItemVersion(itemId, { digest: shown.digest });
    should(written.itemVersion).equal(4);
    should(await r.service.currentOf(itemId)).equal(4);
    should((await r.service.signedVersions(late.id, itemId)).versions.offered.map(each => each.version)).deepEqual([
      1, 4,
    ]);
    should((await r.service.frozenItem(late.id, itemId, 4)).itemVersion).equal(4);
  });

  it('should publish the content of a retired version as a new number, and still point back to a servable one', async () => {
    const r = await rig();
    const registry = await r.service.create({ name: 'First' });
    const preview = await r.service.previewItem(registry.id, { source: SOURCE });
    const { itemId } = await r.service.addItem(registry.id, { source: SOURCE, digest: preview.digest });
    await publish(r, itemId, V2);
    await publish(r, itemId, V3);
    await r.service.setRetired(itemId, 1, true);
    r.tree.set(SKILL_PATH, { 'SKILL.md': SKILL_MD, 'notes.txt': 'notes' });
    const original = await r.service.previewItemVersion(itemId);
    should(original.sameAsVersion).be.undefined();
    should(original.sameAsRetiredVersion).equal(1);
    should((await r.service.publishItemVersion(itemId, { digest: original.digest })).itemVersion).equal(4);
    r.tree.set(SKILL_PATH, V2);
    const again = await r.service.previewItemVersion(itemId);
    should(again.sameAsVersion).equal(2);
    should(again.sameAsRetiredVersion).be.undefined();
    should(
      (await refusal(async () => await r.service.publishItemVersion(itemId, { digest: again.digest }))).refusal,
    ).equal('same_as_version');
  });
});

describe('warning that a source is a retired version', () => {
  async function retiredOne() {
    const r = await rig();
    const registry = await r.service.create({ name: 'First' });
    const preview = await r.service.previewItem(registry.id, { source: SOURCE });
    const { itemId } = await r.service.addItem(registry.id, { source: SOURCE, digest: preview.digest });
    await publish(r, itemId, V2);
    await publish(r, itemId, V3);
    await r.service.setRetired(itemId, 2, true);
    return { r, itemId };
  }

  it('should name the retired version a source equals, and still let it be published as a new number', async () => {
    const { r, itemId } = await retiredOne();
    r.tree.set(SKILL_PATH, V2);
    const shown = await r.service.previewItemVersion(itemId);
    should(shown.sameAsRetiredVersion).equal(2);
    should(shown.sameAsVersion).be.undefined();
    should((await r.service.publishItemVersion(itemId, { digest: shown.digest })).itemVersion).equal(4);
  });

  it('should say nothing for a source that equals no retired version, or one that is retired and also servable', async () => {
    const { r, itemId } = await retiredOne();
    r.tree.set(SKILL_PATH, { ...V3, 'new.txt': 'new' });
    should((await r.service.previewItemVersion(itemId)).sameAsRetiredVersion).be.undefined();
    r.tree.set(SKILL_PATH, V3);
    const servable = await r.service.previewItemVersion(itemId);
    should(servable.sameAsVersion).equal(3);
    should(servable.sameAsRetiredVersion).be.undefined();
    await r.service.setRetired(itemId, 2, false);
    r.tree.set(SKILL_PATH, V2);
    const back = await r.service.previewItemVersion(itemId);
    should(back.sameAsVersion).equal(2);
    should(back.sameAsRetiredVersion).be.undefined();
  });
});

describe('retiring a version', () => {
  it('should retire and unretire, stamping the time, and raise every live registry once each time', async () => {
    const { r, first, itemId } = await joinedAtThree();
    const second = r.documents.document.registries[1]?.id as string;
    const before = [revisionOf(r, first.id), revisionOf(r, second)] as const;
    r.clock.ms += 5_000;
    const retired = await r.service.setRetired(itemId, 2, true);
    should(retired.retiredAt).be.a.String();
    should(retired.changed).be.true();
    should(retired.registries.map(each => each.revision)).deepEqual([before[0] + 1, before[1] + 1]);
    const listed = await r.service.getItem(itemId, { sourceState: false });
    should(listed.versions.find(each => each.version === 2)?.retiredAt).equal(retired.retiredAt);
    const back = await r.service.setRetired(itemId, 2, false);
    should(back.retiredAt).be.undefined();
    should(back.registries.map(each => each.revision)).deepEqual([before[0] + 2, before[1] + 2]);
  });

  it('should write nothing when the version is already in the state asked for', async () => {
    const { r, itemId } = await joinedAtThree();
    const writes = r.documents.writes;
    const same = await r.service.setRetired(itemId, 1, false);
    should(same.retiredAt).be.undefined();
    should(same.changed).be.false();
    should(r.documents.writes).equal(writes);
  });

  it('should refuse the current version and a version never made, and never reuse a retired number', async () => {
    const { r, first, itemId } = await joinedAtThree();
    should((await refusal(async () => await r.service.setRetired(itemId, 3, true))).refusal).equal('version_current');
    should((await refusal(async () => await r.service.setRetired(itemId, 9, true))).refusal).equal('version_unknown');
    await r.service.setRetired(itemId, 2, true);
    const next = await publish(r, itemId, { ...V3, 'four.txt': 'four' });
    should(next.itemVersion).equal(4);
    should(first.id).be.a.String();
  });
});

describe('the signed version list', () => {
  it('should offer a registry only what it began serving, never a retired version, and always the current', async () => {
    const { r, first, second, itemId } = await joinedAtThree();
    await r.service.setRetired(itemId, 2, true);
    const all = await r.service.signedVersions(first.id, itemId);
    should(all.versions.offered.map(each => each.version)).deepEqual([1, 3]);
    const late = await r.service.signedVersions(second.id, itemId);
    should(late.versions.offered.map(each => each.version)).deepEqual([3]);
    should(late.versions.current).equal(3);
    should(late.versions.offered.some(each => each.version < 3)).be.false();
  });

  it('should agree with the manifest on publisher, registry, item, revision, instant, current and digest', async () => {
    const { r, first, itemId } = await joinedAtThree();
    const manifest = (await r.service.signedManifest(first.id)).manifest;
    const list = (await r.service.signedVersions(first.id, itemId)).versions;
    const line = manifest.items.find(each => each.itemId === itemId);
    should(list.publisher).equal(manifest.publisher);
    should(list.registryId).equal(manifest.registryId);
    should(list.revision).equal(manifest.revision);
    should(list.issuedAt).equal(manifest.issuedAt);
    should(list.current).equal(line?.version);
    should(list.offered.find(each => each.version === list.current)?.digest).equal(line?.digest);
    should(
      (await verifySignedRegistryItemVersions(crypto, await r.service.signedVersions(first.id, itemId))).ok,
    ).be.true();
  });

  it('should keep a manifest signature from verifying as a list and the reverse', async () => {
    const { r, first, itemId } = await joinedAtThree();
    const manifest = await r.service.signedManifest(first.id);
    const list = await r.service.signedVersions(first.id, itemId);
    const asList = { versions: list.versions, spki: manifest.spki, sig: manifest.sig };
    should((await verifySignedRegistryItemVersions(crypto, asList)).ok).be.false();
    const asManifest = { manifest: manifest.manifest, spki: list.spki, sig: list.sig };
    should((await verifySignedRegistryManifest(crypto, asManifest)).ok).be.false();
  });

  it('should read the revision without signing, and refuse an item the registry does not offer', async () => {
    const { r, first, itemId } = await joinedAtThree();
    const kept = r.identity;
    r.identity = undefined;
    should(await r.service.versionsRevision(first.id, itemId)).equal(revisionOf(r, first.id));
    r.identity = kept;
    await r.service.withdraw(first.id, itemId);
    should((await refusal(async () => await r.service.versionsRevision(first.id, itemId))).refusal).equal(
      'item_unknown',
    );
  });

  it('should refuse a withdrawn item, an unknown item, and a machine that cannot sign', async () => {
    const { r, first, itemId } = await joinedAtThree();
    await r.service.withdraw(first.id, itemId);
    should((await refusal(async () => await r.service.signedVersions(first.id, itemId))).refusal).equal('item_unknown');
    should(
      (await refusal(async () => await r.service.signedVersions(first.id, 'itm_unknown000000000000000'))).refusal,
    ).be.a.String();
    r.identity = undefined;
    should((await refusal(async () => await r.service.signedVersions(first.id, itemId))).refusal).equal(
      'signing_unavailable',
    );
  });

  it('should count as a signing, so an undo withdraws rather than retracting', async () => {
    const r = await rig();
    const answer = await r.service.quickAdd('host', { source: SOURCE });
    if (answer.outcome !== 'added') throw new Error('expected an add');
    await r.service.signedVersions(answer.registry.registryId, answer.itemId);
    should((await r.service.undoQuickAdd('host', answer.undo.token)).mode).equal('withdrawn');
  });

  it('should have the member item read refuse a retired version and one from before the registry joined', async () => {
    const { r, first, second, itemId } = await joinedAtThree();
    await r.service.setRetired(itemId, 2, true);
    const error = await refusal(async () => await r.service.frozenItem(first.id, itemId, 2));
    should(error.refusal).equal('item_unknown');
    should(error.message).match(/not offered/u);
    should((await refusal(async () => await r.service.frozenItem(second.id, itemId, 1))).refusal).equal('item_unknown');
    should((await r.service.frozenItem(first.id, itemId, 1)).version).equal(1);
    should(first.id).be.a.String();
  });
});
