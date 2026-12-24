import { describe, expect, it } from 'bun:test';
import {
  COPY_DAMAGED,
  COPY_FULL,
  olderCopySentence,
  COPY_LIST_FULL,
  COPY_UNAVAILABLE,
  SavedCopies,
} from '../../../../app/lib/saved-copies.ts';
import type { SignedRegistryManifest } from '../../../../contract/wire/index.ts';
import { signRegistryManifest } from '../../../support/registry-crypto.ts';
import { crypto, newIdentity, signedFile, skillItem, mcpItem } from '../support/registry-files.ts';
import { MemorySavedCopyDatabase } from '../support/saved-copies.ts';

const NOW = '2026-12-20T12:00:00.000Z';
const world = async () => {
  const publisher = await newIdentity();
  const item = skillItem(publisher.daemonId);
  const file = await signedFile(publisher, [item, mcpItem(publisher.daemonId)]);
  const db = new MemorySavedCopyDatabase();
  let at = NOW;
  const copies = new SavedCopies(db, crypto, () => new Date(at));
  const newer = async (revision: number): Promise<SignedRegistryManifest> => {
    const signed = await signRegistryManifest(crypto, publisher, { ...file.signedManifest.manifest, revision });
    if (!signed.ok) throw new Error(signed.reason);
    return signed.value;
  };
  return {
    publisher,
    item,
    file,
    db,
    copies,
    newer,
    tick: (next: string) => {
      at = next;
    },
  };
};

describe('saved registry copies', () => {
  it('keeps signed lists separately from opened bodies and reads metadata without touching a body', async () => {
    const { publisher, item, file, db, copies } = await world();
    expect((await copies.remember(publisher.daemonId, file.signedManifest)).kind).toBe('saved');
    expect(db.bodies.size).toBe(0);
    expect((await copies.remember(publisher.daemonId, file.signedManifest, item)).kind).toBe('saved');
    expect(db.bodies.size).toBe(1);
    await copies.remember(publisher.daemonId, file.signedManifest);
    expect([...db.bodies.keys()][0]).toContain(publisher.daemonId);
    expect((await copies.list(publisher.daemonId)).value[0]?.itemIds).toEqual([item.itemId]);
    expect((await copies.item(publisher.daemonId, item.registryId, item.itemId)).value?.item).toEqual(item);
    expect((await copies.item(publisher.daemonId, item.registryId, 'missing')).value).toBeUndefined();
    copies.closeItem(publisher.daemonId, item.registryId, item.itemId);
  });

  it('never rewrites the last-answer date when an offline body is opened', async () => {
    const { publisher, item, file, copies, tick } = await world();
    await copies.remember(publisher.daemonId, file.signedManifest, item);
    tick('2026-12-20T15:00:00.000Z');
    await copies.item(publisher.daemonId, item.registryId, item.itemId);
    expect((await copies.list(publisher.daemonId)).value[0]?.checkedAt).toBe(NOW);
  });

  it('refuses rollback and a second tab losing CAS must compare against the new signed watermark', async () => {
    const { publisher, file, copies, db, newer } = await world();
    const next = await newer(2);
    await copies.remember(publisher.daemonId, next);
    expect(await copies.remember(publisher.daemonId, file.signedManifest)).toMatchObject({
      kind: 'older',
      notice: olderCopySentence('studio-box'),
    });
    const snapshot = structuredClone(db.value) as { version: number; copies: { signed: SignedRegistryManifest }[] };
    const fresh = await newer(3);
    db.beforeCommit = () => {
      db.value = {
        ...snapshot,
        version: snapshot.version + 1,
        copies: snapshot.copies.map(copy => ({ ...copy, signed: fresh })),
      };
    };
    expect((await copies.remember(publisher.daemonId, next)).kind).toBe('older');
    expect((await copies.list(publisher.daemonId)).value[0]?.signed.manifest.revision).toBe(3);
  });

  it('re-verifies signature, fingerprint, item digest and every stored read, dropping changed or half-written data', async () => {
    const { publisher, item, file, db, copies } = await world();
    expect((await copies.remember('another-publisher', file.signedManifest)).notice).toBe(COPY_DAMAGED);
    expect(
      (await copies.remember(publisher.daemonId, file.signedManifest, { ...item, summary: 'changed' })).notice,
    ).toBe(COPY_DAMAGED);
    await copies.remember(publisher.daemonId, file.signedManifest, item);
    const key = [...db.bodies.keys()][0]!;
    db.bodies.set(key, { ...item, summary: 'changed' });
    expect(await copies.item(publisher.daemonId, item.registryId, item.itemId)).toEqual({
      value: undefined,
      notice: COPY_DAMAGED,
    });
    expect(db.bodies.size).toBe(0);
    await copies.remember(publisher.daemonId, file.signedManifest, item);
    db.bodies.delete(key);
    expect((await copies.item(publisher.daemonId, item.registryId, item.itemId)).notice).toBe(COPY_DAMAGED);
    await copies.remember(publisher.daemonId, file.signedManifest, item);
    const index = db.value as { copies: { signed: SignedRegistryManifest }[] };
    index.copies[0]!.signed.manifest.name = 'changed';
    expect(await copies.list(publisher.daemonId)).toEqual({ value: [], notice: COPY_DAMAGED });
    expect(db.bodies.size).toBe(0);
    db.value = { version: 30, copies: 'partial' };
    expect((await copies.list(publisher.daemonId)).notice).toBe(COPY_DAMAGED);
    expect((await copies.list(publisher.daemonId)).notice).toBeUndefined();
  });

  it('removes orphan bodies at open and removes copies, items and watermarks on user removal or lost membership', async () => {
    const { publisher, item, file, db, copies } = await world();
    await copies.remember(publisher.daemonId, file.signedManifest, item);
    db.bodies.set('orphan', item);
    await copies.list(publisher.daemonId);
    expect(db.bodies.has('orphan')).toBe(false);
    await copies.retain(publisher.daemonId, [item.registryId]);
    expect(db.bodies.size).toBe(1);
    await copies.retain(publisher.daemonId, []);
    expect(db.bodies.size).toBe(0);
    await copies.remember(publisher.daemonId, file.signedManifest, item);
    await copies.remove(publisher.daemonId, 'unrelated');
    expect(db.bodies.size).toBe(1);
    await copies.remove(publisher.daemonId, item.registryId);
    expect(db.bodies.size).toBe(0);
    await copies.remember(publisher.daemonId, file.signedManifest, item);
    await copies.retainPublishers([]);
    expect(db.bodies.size).toBe(0);
    await copies.remove(publisher.daemonId);
  });

  it('keeps the list when an oversized opened body cannot fit and protects the item being looked at', async () => {
    const { publisher, item, file, db } = await world();
    const small = new SavedCopies(db, crypto, () => new Date(NOW), { total: 2000, registry: 2000 });
    const big = { ...item, skill: { files: [{ path: 'SKILL.md', content: 'x'.repeat(4000) }] } };
    const identity = await newIdentity();
    const large = { ...big, publisher: identity.daemonId };
    const signed = await signedFile(identity, [large]);
    const result = await small.remember(identity.daemonId, signed.signedManifest, large);
    expect(result).toMatchObject({ kind: 'saved', notice: COPY_FULL });
    expect(result.copy?.itemIds).toEqual([]);
    expect(db.bodies.size).toBe(0);
    expect((await small.remember(publisher.daemonId, file.signedManifest, item)).notice).toBe(COPY_FULL);
  });

  it('storage refused or full does not change the previous copy', async () => {
    const { publisher, item, file, copies, db } = await world();
    await copies.remember(publisher.daemonId, file.signedManifest, item);
    const previous = structuredClone(db.value);
    db.fail = true;
    expect((await copies.remember(publisher.daemonId, file.signedManifest)).notice).toBe(COPY_UNAVAILABLE);
    expect((await copies.list(publisher.daemonId)).notice).toBe(COPY_UNAVAILABLE);
    expect(await copies.remove(publisher.daemonId)).toBe(COPY_UNAVAILABLE);
    expect(db.value).toEqual(previous);
    expect((await copies.item(publisher.daemonId, item.registryId, item.itemId)).notice).toBe(COPY_UNAVAILABLE);
  });

  it('drops a malformed index and refuses repeated concurrent writes without exposing a partial copy', async () => {
    const { publisher, copies, db } = await world();
    db.value = 'partial';
    expect((await copies.list(publisher.daemonId)).notice).toBe(COPY_DAMAGED);
    db.commit = async () => false;
    expect((await copies.list(publisher.daemonId)).notice).toBe(COPY_UNAVAILABLE);
  });

  it('says the list could not fit when no item was being saved', async () => {
    const { publisher, file, db } = await world();
    const copies = new SavedCopies(db, crypto, () => new Date(NOW), { total: 1, registry: 1 });
    expect((await copies.remember(publisher.daemonId, file.signedManifest)).notice).toBe(COPY_LIST_FULL);
  });

  it('evicts the oldest closed item to meet the per-registry bound, keeps its signed list, and protects an open item', async () => {
    const publisher = await newIdentity();
    const first = {
      ...skillItem(publisher.daemonId),
      skill: { files: [{ path: 'SKILL.md', content: 'a'.repeat(3000) }] },
    };
    const second = {
      ...first,
      itemId: `itm_${'b'.repeat(22)}`,
      name: 'second',
      skill: { files: [{ path: 'SKILL.md', content: 'b'.repeat(3000) }] },
    };
    const file = await signedFile(publisher, [first, second]);
    const db = new MemorySavedCopyDatabase();
    const copies = new SavedCopies(db, crypto, () => new Date(NOW), { total: 50_000, registry: 6500 });
    expect((await copies.remember(publisher.daemonId, file.signedManifest, first)).kind).toBe('saved');
    expect((await copies.remember(publisher.daemonId, file.signedManifest, second)).notice).toBe(COPY_FULL);
    copies.closeItem(publisher.daemonId, first.registryId, first.itemId);
    expect((await copies.remember(publisher.daemonId, file.signedManifest, second)).kind).toBe('saved');
    expect(db.bodies.size).toBe(1);
    expect((await copies.item(publisher.daemonId, first.registryId, first.itemId)).value).toBeUndefined();
    expect((await copies.list(publisher.daemonId)).value[0]?.itemIds).toEqual([second.itemId]);
  });

  it('evicts by oldest unopened across publishers when the overall bound is reached', async () => {
    const db = new MemorySavedCopyDatabase();
    let tick = 0;
    const copies = new SavedCopies(db, crypto, () => new Date(Date.parse(NOW) + tick++ * 60_000), {
      total: 14000,
      registry: 10000,
    });
    const publishers: string[] = [];
    for (let n = 0; n < 4; n += 1) {
      const identity = await newIdentity();
      publishers.push(identity.daemonId);
      const item = {
        ...skillItem(identity.daemonId),
        skill: { files: [{ path: 'SKILL.md', content: 'a'.repeat(3000) }] },
      };
      const file = await signedFile(identity, [item]);
      expect((await copies.remember(identity.daemonId, file.signedManifest, item)).kind).toBe('saved');
      copies.closeItem(identity.daemonId, item.registryId, item.itemId);
    }
    expect((await copies.list(publishers[0] ?? '')).value[0]?.itemIds).toEqual([]);
    expect((await copies.list(publishers[3] ?? '')).value[0]?.itemIds.length).toBe(1);
  });
});
