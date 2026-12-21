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
