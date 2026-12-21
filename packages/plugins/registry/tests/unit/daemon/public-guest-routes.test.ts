import { expect, it } from 'bun:test';
import { publicGuestRoutes } from '../../../daemon/lib/registry-public/routes.ts';
import { GuestBudget } from '../../../daemon/lib/registry-public/budget.ts';
import { rig, SKILL_PATH } from '../shared-registries/support.ts';
import { PublicReadBusy } from '../../../daemon/lib/shared-registries/refusal.ts';

it('binds reads to one registry and stops at thirty requests per source', async () => {
  const r = await rig();
  const { id } = await r.service.create({ name: 'Public' });
  await r.service.setVisibility(id, 'public');
  const budget = new GuestBudget();
  const routes = publicGuestRoutes({ budget, now: () => 0, registries: r.service });
  const manifest = routes.find(route => route.path.endsWith('/manifest'))!;
  const context = (registryId = id, headers = new Map<string, string>()) => ({
    holder: `guest:${id}`,
    session: 's',
    params: new Map([['registryId', registryId]]),
    request: {
      method: 'GET',
      headers,
      clientAddress: '203.0.113.9',
      arrival: { kind: 'carried', carrier: 'direct' },
      text: async () => '',
    },
  });
  expect((await manifest.handle(context() as never)).status).toBe(200);
  expect((await manifest.handle(context(id, new Map([['if-none-match', '"2"']])) as never)).status).toBe(304);
  await expect(manifest.handle(context('two') as never)).rejects.toMatchObject({
    status: 404,
    code: 'registry_unknown',
  });
  for (let n = 0; n < 28; n++) await manifest.handle(context() as never);
  await expect(manifest.handle(context() as never)).rejects.toMatchObject({ status: 429, code: 'guest_rate_limited' });
});

it('serves version tags and item payloads, and hides malformed, withdrawn and retired items', async () => {
  const r = await rig();
  const { id } = await r.service.create({ name: 'Public' });
  const source = { kind: 'skill', skill: SKILL_PATH } as const;
  const preview = await r.service.previewItem(id, { source });
  const { itemId } = await r.service.addItem(id, { source, digest: preview.digest });
  await r.service.setVisibility(id, 'public');
  const budget = new GuestBudget();
  const routes = publicGuestRoutes({ budget, now: () => 0, registries: r.service });
  const versions = routes.find(route => route.path.endsWith('/versions'))!;
  const item = routes.find(route => route.path.endsWith('/:version'))!;
  const context = (item = itemId, version = '1', tag = '') => ({
    holder: `guest:${id}`,
    session: 's',
    params: new Map([
      ['registryId', id],
      ['itemId', item],
      ['version', version],
    ]),
    request: {
      method: 'GET',
      headers: new Map([['if-none-match', tag]]),
      arrival: { kind: 'carried', carrier: 'direct' },
      text: async () => '',
    },
  });
  expect((await versions.handle(context() as never)).status).toBe(200);
  expect((await versions.handle(context(itemId, '1', '"3"') as never)).status).toBe(304);
  expect((await item.handle(context() as never)).status).toBe(200);
  for (const [route, call] of [
    [versions, context('bad')],
    [item, context(itemId, 'bad')],
    [item, context(itemId, '99')],
  ] as const)
    await expect(route.handle(call as never)).rejects.toMatchObject({ status: 404, code: 'item_unknown' });
  await r.service.withdraw(id, itemId);
  await expect(versions.handle(context() as never)).rejects.toMatchObject({ status: 404, code: 'item_unknown' });
  await expect(item.handle(context() as never)).rejects.toMatchObject({ status: 404, code: 'item_unknown' });
  await r.service.setVisibility(id, 'members');
  await expect(versions.handle(context() as never)).rejects.toMatchObject({ status: 404, code: 'registry_unknown' });
});

it('preserves a signing refusal instead of offering an unsigned manifest', async () => {
  const r = await rig();
  const { id } = await r.service.create({ name: 'Public' });
  await r.service.setVisibility(id, 'public');
  r.identity = undefined;
  const budget = new GuestBudget();
  const route = publicGuestRoutes({ budget, now: () => 0, registries: r.service })[0]!;
  await expect(
    route.handle({
      holder: `guest:${id}`,
      session: 's',
      params: new Map([['registryId', id]]),
      request: { headers: new Map(), arrival: { kind: 'carried', carrier: 'direct' } },
    } as never),
  ).rejects.toMatchObject({ status: 503, code: 'signing_unavailable' });
});

const guestContext = (id: string, session: string, address = '203.0.113.9', headers = new Map<string, string>()) => ({
  holder: `guest:${id}`,
  session,
  params: new Map([['registryId', id]]),
  request: { method: 'GET', headers, clientAddress: address, arrival: { kind: 'carried', carrier: 'direct' } },
});

it('holds one source to its budget across a hundred sessions, and an over-budget request does no registry work', async () => {
  const r = await rig();
  const { id } = await r.service.create({ name: 'Public' });
  await r.service.setVisibility(id, 'public');
  let reads = 0;
  let signs = 0;
  const registries = {
    publicRegistry: async (registryId: string) => (reads++, r.service.publicRegistry(registryId)),
    publicManifest: async (registryId: string) => (signs++, r.service.publicManifest(registryId)),
    publicManifestRevision: (registryId: string) => r.service.publicManifestRevision(registryId),
    publicVersionsRevision: r.service.publicVersionsRevision.bind(r.service),
    publicVersions: r.service.publicVersions.bind(r.service),
    publicItem: r.service.publicItem.bind(r.service),
  };
  const manifest = publicGuestRoutes({ budget: new GuestBudget(), now: () => 0, registries })[0]!;
  let ok = 0;
  let limited = 0;
  for (let session = 0; session < 100; session += 1)
    for (let n = 0; n < 5; n += 1) {
      const outcome = await manifest.handle(guestContext(id, `s${String(session)}`) as never).then(
        () => 'ok',
        (error: { status: number }) => error.status,
      );
      if (outcome === 'ok') ok += 1;
      else if (outcome === 429) limited += 1;
    }
  expect(ok).toBe(30);
  expect(limited).toBe(470);
  // Only the thirty admitted requests touched the registry file; the rest were refused first.
  expect(reads).toBe(30);
});

it('answers an unchanged manifest from the revision alone, without signing', async () => {
  const r = await rig();
  const { id } = await r.service.create({ name: 'Public' });
  await r.service.setVisibility(id, 'public');
  const first = await publicGuestRoutes({ budget: new GuestBudget(), now: () => 0, registries: r.service })[0]!.handle(
    guestContext(id, 's') as never,
  );
  const etag = first.headers?.get('etag') ?? '';
  expect(etag).not.toBe('');
  let signs = 0;
  const registries = {
    publicRegistry: r.service.publicRegistry.bind(r.service),
    publicManifest: async (registryId: string) => (signs++, r.service.publicManifest(registryId)),
    publicManifestRevision: r.service.publicManifestRevision.bind(r.service),
    publicVersionsRevision: r.service.publicVersionsRevision.bind(r.service),
    publicVersions: r.service.publicVersions.bind(r.service),
    publicItem: r.service.publicItem.bind(r.service),
  };
  const route = publicGuestRoutes({ budget: new GuestBudget(), now: () => 0, registries })[0]!;
  const held = await route.handle(guestContext(id, 's', '203.0.113.9', new Map([['if-none-match', etag]])) as never);
  expect(held.status).toBe(304);
  expect(signs).toBe(0);
});

it('refuses an answer larger than a guest may be sent', async () => {
  const r = await rig();
  const { id } = await r.service.create({ name: 'Public' });
  await r.service.setVisibility(id, 'public');
  const registries = {
    ...r.service,
    publicRegistry: async () => true,
    publicManifestRevision: async () => 2,
    publicManifest: async () => ({ blob: 'x'.repeat(5 * 1024 * 1024), manifest: { revision: 2 } }) as never,
  } as never;
  const route = publicGuestRoutes({ budget: new GuestBudget(), now: () => 0, registries })[0]!;
  await expect(route.handle(guestContext(id, 's') as never)).rejects.toMatchObject({
    status: 413,
    code: 'guest_response_too_large',
  });
});

it('counts a guest answer in encoded bytes, not UTF-16 units, and refuses a source past its byte budget', async () => {
  const r = await rig();
  const { id } = await r.service.create({ name: 'Public' });
  await r.service.setVisibility(id, 'public');
  const registries = {
    publicRegistry: r.service.publicRegistry.bind(r.service),
    publicManifestRevision: r.service.publicManifestRevision.bind(r.service),
    publicVersionsRevision: r.service.publicVersionsRevision.bind(r.service),
    publicVersions: r.service.publicVersions.bind(r.service),
    publicItem: r.service.publicItem.bind(r.service),
    publicManifest: async () => ({ manifest: { revision: 1 }, padding: '€'.repeat(1_500_000) }) as never,
  };
  const manifest = publicGuestRoutes({ budget: new GuestBudget(), now: () => 0, registries })[0]!;
  // 1.5M euro signs are 1.5M UTF-16 units (under the 4 MiB cap by `length`) but 4.5M encoded bytes (over it).
  await expect(manifest.handle(guestContext(id, 's') as never)).rejects.toMatchObject({
    status: 413,
    code: 'guest_response_too_large',
  });
  const small = {
    ...registries,
    publicManifest: async () => ({ manifest: { revision: 1 }, p: 'x'.repeat(3_000_000) }) as never,
  };
  const budget = new GuestBudget({
    perSource: 1_000,
    perRegistry: 1_000,
    windowMs: 60_000,
    maxSources: 16,
    bytesPerSource: 5_000_000,
  });
  const routes = publicGuestRoutes({ budget, now: () => 0, registries: small });
  expect((await routes[0]!.handle(guestContext(id, 's') as never)).status).toBe(200);
  // The second 3 MB would take the source past its 5 MB: refused, with the same reply, before it is returned.
  await expect(routes[0]!.handle(guestContext(id, 's') as never)).rejects.toMatchObject({
    status: 429,
    code: 'guest_rate_limited',
  });
});

it('lets concurrent reads past the start check only as far as the byte allowance reaches', async () => {
  const r = await rig();
  const { id } = await r.service.create({ name: 'Public' });
  await r.service.setVisibility(id, 'public');
  const registries = {
    publicRegistry: r.service.publicRegistry.bind(r.service),
    publicManifestRevision: r.service.publicManifestRevision.bind(r.service),
    publicVersionsRevision: r.service.publicVersionsRevision.bind(r.service),
    publicVersions: r.service.publicVersions.bind(r.service),
    publicItem: r.service.publicItem.bind(r.service),
    publicManifest: async () => ({ manifest: { revision: 1 }, p: 'x'.repeat(1_000_000) }) as never,
  };
  const budget = new GuestBudget({
    perSource: 1_000,
    perRegistry: 1_000,
    windowMs: 60_000,
    maxSources: 16,
    bytesPerSource: 3_500_000,
  });
  const manifest = publicGuestRoutes({ budget, now: () => 0, registries })[0]!;
  // Eight reads all start before any is charged, so the start check lets every one in.
  const answers = await Promise.allSettled(
    Array.from({ length: 8 }, () => manifest.handle(guestContext(id, 's') as never)),
  );
  expect(answers.filter(answer => answer.status === 'fulfilled')).toHaveLength(3);
  const refused = answers.filter(answer => answer.status === 'rejected');
  expect(refused).toHaveLength(5);
  for (const answer of refused) expect(answer).toMatchObject({ reason: { status: 429, code: 'guest_rate_limited' } });
});

it('tells a guest to retry when the registry is too busy to compute its answer', async () => {
  const r = await rig();
  const { id } = await r.service.create({ name: 'Public' });
  await r.service.setVisibility(id, 'public');
  const registries = {
    publicRegistry: r.service.publicRegistry.bind(r.service),
    publicManifestRevision: r.service.publicManifestRevision.bind(r.service),
    publicVersionsRevision: r.service.publicVersionsRevision.bind(r.service),
    publicVersions: r.service.publicVersions.bind(r.service),
    publicItem: r.service.publicItem.bind(r.service),
    publicManifest: async () => {
      throw new PublicReadBusy();
    },
  };
  const manifest = publicGuestRoutes({ budget: new GuestBudget(), now: () => 0, registries })[0]!;
  await expect(manifest.handle(guestContext(id, 's') as never)).rejects.toMatchObject({
    status: 503,
    code: 'guest_busy',
  });
});
