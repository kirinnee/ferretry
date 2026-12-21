import { expect, it } from 'bun:test';
import { rig, SKILL_PATH } from './support.ts';
import { RegistryDocumentSchema } from '../../../daemon/lib/shared-registries/document.ts';
import { PublicReadBusy } from '../../../daemon/lib/shared-registries/refusal.ts';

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

/** Counts every read of the registries file and lets a test make it fail. */
function watchReads(r: Awaited<ReturnType<typeof rig>>) {
  const read = r.documents.read.bind(r.documents);
  const state = { reads: 0, failing: false };
  r.documents.read = async () => {
    state.reads += 1;
    if (state.failing) throw new Error('disk gone');
    return await read();
  };
  return state;
}
const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};

it('seats a guest from visibility alone: a handshake never reads or validates the registries file', async () => {
  const r = await rig();
  const made = await r.service.create({ name: 'Warm' });
  await r.service.setVisibility(made.id, 'public');
  const watch = watchReads(r);
  for (let n = 0; n < 50; n += 1) expect(await r.service.publicRegistry(made.id)).toBe(true);
  // An owner write updates the answer directly, with no read in between.
  await r.service.setVisibility(made.id, 'members');
  expect(await r.service.publicRegistry(made.id)).toBe(false);
  expect(watch.reads).toBe(1);
});

it('has visibility ready before any guest is accepted, and a cold handshake waits for no read of its own', async () => {
  const r = await rig();
  const made = await r.service.create({ name: 'Boot' });
  await r.service.setVisibility(made.id, 'public');
  const restarted = await rig();
  restarted.documents.document = r.documents.document;
  const watch = watchReads(restarted);
  await restarted.service.initPublicVisibility();
  await restarted.service.initPublicVisibility();
  expect(watch.reads).toBe(1);
  expect(await restarted.service.publicRegistry(made.id)).toBe(true);
  expect(watch.reads).toBe(1);
});

it('starts with nothing public when the file cannot be read, never fails the start, and waits out the cooldown', async () => {
  const r = await rig();
  const made = await r.service.create({ name: 'Down at start' });
  await r.service.setVisibility(made.id, 'public');
  const restarted = await rig();
  restarted.documents.document = r.documents.document;
  const watch = watchReads(restarted);
  watch.failing = true;
  await expect(restarted.service.initPublicVisibility()).resolves.toBeUndefined();
  expect(await restarted.service.publicRegistry(made.id)).toBe(false);
  await settle();
  expect(watch.reads).toBe(1);
});

it('refreshes a stale answer outside the handshake: the stale answer is given at once, the read follows', async () => {
  const r = await rig();
  const made = await r.service.create({ name: 'Stale' });
  await r.service.setVisibility(made.id, 'public');
  const watch = watchReads(r);
  r.clock.ms += 61_000;
  // The file was turned private behind the service's back.
  r.documents.document = {
    ...r.documents.document,
    registries: r.documents.document.registries.map(registry => ({ ...registry, visibility: 'members' as const })),
  };
  expect(await r.service.publicRegistry(made.id)).toBe(true);
  expect(await r.service.publicRegistry(made.id)).toBe(true);
  await settle();
  expect(watch.reads).toBe(1);
  expect(await r.service.publicRegistry(made.id)).toBe(false);
  expect(watch.reads).toBe(1);
});

it('stops treating a registry as public once the registries file cannot be read, and retries only after a cooldown', async () => {
  const r = await rig();
  const made = await r.service.create({ name: 'Unreadable' });
  await r.service.setVisibility(made.id, 'public');
  expect(r.service.publicRegistryNow(made.id)).toBe(true);
  const watch = watchReads(r);
  watch.failing = true;
  r.clock.ms += 61_000;
  // The handshake itself never fails and never waits: the refresh it starts is what finds the file unreadable.
  expect(await r.service.publicRegistry(made.id)).toBe(true);
  await settle();
  expect(watch.reads).toBe(1);
  expect(r.service.publicRegistryNow(made.id)).toBe(false);
  expect(await r.service.publicRegistry(made.id)).toBe(false);
  // A flood of handshakes inside the cooldown costs no read at all.
  for (let n = 0; n < 50; n += 1) expect(await r.service.publicRegistry(made.id)).toBe(false);
  await settle();
  expect(watch.reads).toBe(1);
  // After it, one more try; the file is back, and the registry counts as public again.
  watch.failing = false;
  r.clock.ms += 61_000;
  expect(await r.service.publicRegistry(made.id)).toBe(false);
  await settle();
  expect(watch.reads).toBe(2);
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

async function publicRig() {
  const r = await rig();
  const made = await r.service.create({ name: 'Guests' });
  const source = { kind: 'skill', skill: SKILL_PATH } as const;
  const preview = await r.service.previewItem(made.id, { source });
  const added = await r.service.addItem(made.id, { source, digest: preview.digest });
  await r.service.setVisibility(made.id, 'public');
  return { r, id: made.id, itemId: added.itemId };
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>(resolve => (open = resolve));
  return { opened, open };
}

it('serves a guest cache miss while an owner write is still in flight: guests never queue ahead of the owner', async () => {
  const { r, id } = await publicRig();
  const held = gate();
  const write = r.documents.write.bind(r.documents);
  r.documents.write = async value => {
    await held.opened;
    await write(value);
  };
  const owner = r.service.update(id, { description: 'Slow write' });
  // A cold manifest (nothing cached) is answered from the committed snapshot while the owner's write waits.
  const answer = await r.service.publicManifest(id);
  expect(answer.manifest.registryId).toBe(id);
  held.open();
  await owner;
});

it('computes a cold manifest and a cold version list once for any number of concurrent guests', async () => {
  const { r, id, itemId } = await publicRig();
  const identity = r.identity;
  if (identity === undefined) throw new Error('the rig has an identity');
  const real = identity.signer.signRegistry;
  let signed = 0;
  r.identity = { ...identity, signer: { signRegistry: async input => (signed++, real(input)) } };
  const reads = { count: 0 };
  const read = r.documents.read.bind(r.documents);
  r.documents.read = async () => (reads.count++, read());
  const [manifests, versions] = await Promise.all([
    Promise.all(Array.from({ length: 40 }, () => r.service.publicManifest(id))),
    Promise.all(Array.from({ length: 40 }, () => r.service.publicVersions(id, itemId))),
  ]);
  expect(signed).toBe(2);
  expect(new Set(manifests).size).toBe(1);
  expect(new Set(versions).size).toBe(1);
  // ... from one read of the file, not one per guest.
  expect(reads.count).toBe(1);
});

it('seats guests from the known visibility: a thousand handshakes read the registries file not at all', async () => {
  const { r, id } = await publicRig();
  const reads = { count: 0 };
  const read = r.documents.read.bind(r.documents);
  r.documents.read = async () => (reads.count++, read());
  for (let n = 0; n < 1000; n += 1) expect(await r.service.publicRegistry(id)).toBe(true);
  expect(reads.count).toBe(0);
  // A write updates the known visibility directly, and that is what the next handshake sees.
  await r.service.setVisibility(id, 'members');
  expect(await r.service.publicRegistry(id)).toBe(false);
});

it('discards an answer a registry change superseded, and answers from the new document', async () => {
  const { r, id } = await publicRig();
  r.clock.ms += 61_000;
  const held = gate();
  const read = r.documents.read.bind(r.documents);
  let first = true;
  r.documents.read = async () => {
    const stale = await read();
    if (first) {
      first = false;
      await held.opened;
    }
    return stale;
  };
  const guest = r.service.publicManifest(id);
  // The owner changes the registry while the guest's read is still waiting on the old document.
  await r.service.update(id, { description: 'Newer' });
  held.open();
  const answer = await guest;
  expect(answer.manifest.description).toBe('Newer');
  expect(answer.manifest.revision).toBe((await r.service.signedManifest(id)).manifest.revision);
});

it('bounds guest cache-miss work and tells the surplus to retry, without touching the owner', async () => {
  const { r, id, itemId } = await publicRig();
  r.clock.ms += 61_000;
  const held = gate();
  const read = r.documents.read.bind(r.documents);
  r.documents.read = async () => {
    await held.opened;
    return read();
  };
  // Distinct answers, none cached: two run, sixteen wait, the rest are told to retry.
  const asks = Array.from({ length: 24 }, (_, n) =>
    r.service.publicItem(id, itemId, n + 1).then(
      () => 'ok',
      e => e,
    ),
  );
  await Promise.resolve();
  held.open();
  const outcomes = await Promise.all(asks);
  expect(outcomes.filter(outcome => outcome instanceof PublicReadBusy).length).toBe(24 - 18);
  expect((await r.service.update(id, { description: 'Owner still writes' })).description).toBe('Owner still writes');
});

it('tells a guest to retry when writes keep superseding its answer, instead of handing on a stale one', async () => {
  const { r, id } = await publicRig();
  const read = r.documents.read.bind(r.documents);
  let inside = false;
  let writes = 0;
  r.documents.read = async () => {
    const stale = await read();
    if (!inside) {
      inside = true;
      await r.service.update(id, { description: `Change ${String(++writes)}` });
      inside = false;
    }
    return stale;
  };
  await expect(r.service.publicManifest(id)).rejects.toBeInstanceOf(PublicReadBusy);
  expect(writes).toBe(3);
});
