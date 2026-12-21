import { expect, it } from 'bun:test';
import { rig, SKILL_PATH } from './support.ts';
import { RegistryDocumentSchema } from '../../../daemon/lib/shared-registries/document.ts';

it('publishes an existing registry, persists visibility, and closes guests after turning off or deleting', async () => {
  const closed: string[] = [];
  const r = await rig({
    guests: {
      closeRegistry: id => {
        closed.push(id);
      },
    },
  });
  const made = await r.service.create({ name: 'Public skills' });
  expect(await r.service.publicRegistry(made.id)).toBe(false);
  const published = await r.service.setVisibility(made.id, 'public');
  expect(published.visibility).toBe('public');
  expect(RegistryDocumentSchema.parse(r.documents.document).registries[0]?.visibility).toBe('public');
  expect(await r.service.publicRegistry(made.id)).toBe(true);
  expect(await r.service.publicRegistry('unknown')).toBe(false);
  await r.service.setVisibility(made.id, 'members');
  expect(closed).toEqual([made.id]);
  await r.service.setVisibility(made.id, 'public');
  await r.service.remove(made.id);
  expect(closed).toEqual([made.id, made.id]);
});

it('requires the publish route for public creation or patching', async () => {
  const r = await rig();
  expect(() => r.service.create({ name: 'Public', visibility: 'public' })).toThrow('publish');
  const made = await r.service.create({ name: 'Private' });
  expect(() => r.service.update(made.id, { visibility: 'public' })).toThrow('publish');
});

it('serves a signed public manifest and refuses all public reads when off', async () => {
  const r = await rig();
  const made = await r.service.create({ name: 'Skills' });
  const preview = await r.service.previewItem(made.id, { source: { kind: 'skill', skill: SKILL_PATH } });
  const added = await r.service.addItem(made.id, {
    source: { kind: 'skill', skill: SKILL_PATH },
    digest: preview.digest,
  });
  await r.service.setVisibility(made.id, 'public');
  const signed = await r.service.publicManifest(made.id);
  expect(signed.manifest.items.map(item => item.itemId)).toEqual([added.itemId]);
  expect(signed.manifest.revision).toBe((await r.service.signedManifest(made.id)).manifest.revision);
  expect(await r.service.publicVersionsRevision(made.id, added.itemId)).toBe(signed.manifest.revision);
  expect((await r.service.publicVersions(made.id, added.itemId)).versions.itemId).toBe(added.itemId);
  expect((await r.service.publicItem(made.id, added.itemId, 1)).itemId).toBe(added.itemId);
  await r.service.setVisibility(made.id, 'members');
  for (const work of [
    () => r.service.publicManifest(made.id),
    () => r.service.publicVersions(made.id, added.itemId),
    () => r.service.publicItem(made.id, added.itemId, 1),
  ])
    await expect(work()).rejects.toMatchObject({ refusal: 'registry_unknown' });
});

it('changes the signed revision once when visibility changes, including a narrowing PATCH', async () => {
  const r = await rig();
  const made = await r.service.create({ name: 'Revisions' });
  const published = await r.service.setVisibility(made.id, 'public');
  expect(published.revision).toBe(made.revision + 1);
  const writes = r.documents.writes;
  expect((await r.service.setVisibility(made.id, 'public')).revision).toBe(published.revision);
  expect(r.documents.writes).toBe(writes);
  const privateAgain = await r.service.update(made.id, { visibility: 'members' });
  expect(privateAgain.revision).toBe(published.revision + 1);
});

it('filters code plugins before signing and refuses their versions and payload, while members can still read them', async () => {
  const { verifySignedRegistryManifest } = await import('../../../daemon/lib/relay-wire/index.ts');
  const { crypto } = await import('./support.ts');
  const text = 'export default {};\n';
  const r = await rig({
    parts: () => ({
      kind: 'plugin',
      source: async name => ({
        part: {
          id: 'plugin',
          kind: 'plugin',
          name,
          payload: {
            id: name,
            files: [{ path: 'daemon/index.ts', encoding: 'text', size: text.length, content: text }],
          },
        },
        summary: 'An approved plugin',
        publishedAt: '2026-12-17T08:00:00.000Z',
        review: [],
        warnings: [],
        problems: [],
      }),
      check: async () => undefined,
      prepare: async () => {
        throw new Error('not installing');
      },
      prepareRemove: async () => {
        throw new Error('not removing');
      },
    }),
  });
  const made = await r.service.create({ name: 'Mixed' });
  const source = { kind: 'plugin', plugin: 'greeting' } as const;
  const preview = await r.service.previewItem(made.id, { source });
  const plugin = await r.service.addItem(made.id, { source, digest: preview.digest }, () => undefined);
  await r.service.setVisibility(made.id, 'public');
  const member = await r.service.signedManifest(made.id);
  const guest = await r.service.publicManifest(made.id);
  expect(member.manifest.items.map(item => item.kind)).toEqual(['plugin']);
  expect(guest.manifest.items).toEqual([]);
  expect(guest.manifest.revision).toBe(member.manifest.revision);
  expect((await verifySignedRegistryManifest(crypto, guest)).ok).toBe(true);
  expect(JSON.stringify(guest)).not.toContain(plugin.itemId);
  for (const work of [
    () => r.service.publicVersionsRevision(made.id, plugin.itemId),
    () => r.service.publicVersions(made.id, plugin.itemId),
    () => r.service.publicItem(made.id, plugin.itemId, 1),
  ])
    await expect(work()).rejects.toMatchObject({ refusal: 'item_unknown' });
  expect((await r.service.frozenItem(made.id, plugin.itemId, 1)).kind).toBe('plugin');
});

it('signs a public answer once for any number of guests, and again only after a write or the cap', async () => {
  const r = await rig();
  const made = await r.service.create({ name: 'Cached' });
  const source = { kind: 'skill', skill: SKILL_PATH } as const;
  const preview = await r.service.previewItem(made.id, { source });
  const added = await r.service.addItem(made.id, { source, digest: preview.digest });
  await r.service.setVisibility(made.id, 'public');
  const identity = r.identity;
  if (identity === undefined) throw new Error('the rig has an identity');
  const real = identity.signer.signRegistry;
  let signed = 0;
  r.identity = {
    ...identity,
    signer: {
      signRegistry: async input => (signed++, real(input)),
    },
  };
  const first = await r.service.publicManifest(made.id);
  const crowd = await Promise.all(Array.from({ length: 50 }, () => r.service.publicManifest(made.id)));
  expect(crowd.every(answer => answer === first)).toBe(true);
  expect(signed).toBe(1);
  await r.service.publicVersions(made.id, added.itemId);
  await r.service.publicVersions(made.id, added.itemId);
  expect(signed).toBe(2);
  // A write drops every answer made before it.
  await r.service.update(made.id, { description: 'Changed' });
  const after = await r.service.publicManifest(made.id);
  expect(after.manifest.revision).toBe(first.manifest.revision + 1);
  expect(signed).toBe(3);
  // The cap bounds how long an answer outlives the parts it was checked against.
  r.clock.ms += 61_000;
  await r.service.publicManifest(made.id);
  expect(signed).toBe(4);
  // Turning public off removes the answer at once.
  await r.service.setVisibility(made.id, 'members');
  await expect(r.service.publicManifest(made.id)).rejects.toMatchObject({ refusal: 'registry_unknown' });
});

it('answers a guest manifest revision from a plain read, and refuses a registry that is not public', async () => {
  const r = await rig();
  const made = await r.service.create({ name: 'Revision' });
  await expect(r.service.publicManifestRevision(made.id)).rejects.toMatchObject({ refusal: 'registry_unknown' });
  const published = await r.service.setVisibility(made.id, 'public');
  expect(await r.service.publicManifestRevision(made.id)).toBe(published.revision);
});

it('cuts each copy for its own audience: members get `members`, only the guest copy says `public`', async () => {
  const r = await rig();
  const made = await r.service.create({ name: 'Audience' });
  await r.service.setVisibility(made.id, 'public');
  expect((await r.service.signedManifest(made.id)).manifest.visibility).toBe('members');
  expect((await r.service.publicManifest(made.id)).manifest.visibility).toBe('public');
});

it('stops treating a registry as public once the registries file cannot be read', async () => {
  const r = await rig();
  const made = await r.service.create({ name: 'Unreadable' });
  await r.service.setVisibility(made.id, 'public');
  expect(r.service.publicRegistryNow(made.id)).toBe(true);
  const read = r.documents.read.bind(r.documents);
  r.documents.read = async () => {
    throw new Error('disk gone');
  };
  await expect(r.service.publicRegistry(made.id)).rejects.toThrow('disk gone');
  expect(r.service.publicRegistryNow(made.id)).toBe(false);
  r.documents.read = read;
  expect(await r.service.publicRegistry(made.id)).toBe(true);
  expect(r.service.publicRegistryNow(made.id)).toBe(true);
});

it('an owner export of a public registry keeps the public audience, a private one stays `members`', async () => {
  const r = await rig();
  const made = await r.service.create({ name: 'Exported' });
  expect((await r.service.exportRegistry(made.id, {})).signedManifest.manifest.visibility).toBe('members');
  await r.service.setVisibility(made.id, 'public');
  expect((await r.service.exportRegistry(made.id, {})).signedManifest.manifest.visibility).toBe('public');
  expect((await r.service.signedManifest(made.id)).manifest.visibility).toBe('members');
});
