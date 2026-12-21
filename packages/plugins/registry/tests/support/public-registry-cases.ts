import { expect } from 'bun:test';
import { registriesFixture, makeRegistry } from './daemon-host.ts';

export async function publicRegistryRoundTrip(): Promise<void> {
  const fx = await registriesFixture();
  const id = await makeRegistry(fx, 'Public skills');
  const second = await makeRegistry(fx, 'Private skills');
  const on = await fx.host.request('PUT', `/v1/registries/${id}/visibility`, { body: { visibility: 'public' } });
  expect(on.status).toBe(200);
  const link = await fx.host.request('GET', `/v1/registries/${id}/public-link`);
  expect(link.status).toBe(200);
  expect(link.json<{ link: string }>().link).toContain(`registry=${id}`);
  const end = await fx.open().handshake();
  await end.send({ t: 'guest', protocol: 'ferretry-relay/2', registryId: id, appSession: 'A'.repeat(22) });
  await end.pump(() => end.records.length > 0);
  expect(end.records[0]?.message.t).toBe('authenticated');
  const also = await fx.open().handshake();
  await also.send({ t: 'guest', protocol: 'ferretry-relay/2', registryId: id, appSession: 'A'.repeat(22) });
  await also.pump(() => also.records.length > 0);
  expect(also.records[0]?.message.t).toBe('authenticated');
  expect((await end.ask('GET', `/v1/shared/public/${id}/manifest`)).status).toBe(200);
  expect((await end.ask('GET', `/v1/shared/public/${second}/manifest`)).status).toBe(404);
  expect((await end.ask('GET', '/v1/shared/me')).status).toBe(403);
  expect((await end.ask('GET', '/v1/registries')).status).toBe(403);
  for (let n = 0; n < 29; n++) expect((await end.ask('GET', `/v1/shared/public/${id}/manifest`)).status).toBe(200);
  expect((await end.ask('GET', `/v1/shared/public/${id}/manifest`)).body.code).toBe('guest_rate_limited');
  expect(
    (await fx.host.request('PUT', `/v1/registries/${id}/visibility`, { body: { visibility: 'members' } })).status,
  ).toBe(200);
  await end.pump();
  expect(end.end?.code).toBe(4403);
  await also.pump();
  expect(also.end?.code).toBe(4403);
}

export async function privateAndMissingAreTheSame(): Promise<void> {
  const fx = await registriesFixture();
  const id = await makeRegistry(fx, 'Private');
  const ends = [];
  for (const registryId of [id, `cat_${'z'.repeat(22)}`]) {
    const end = await fx.open().handshake();
    await end.send({ t: 'guest', protocol: 'ferretry-relay/2', registryId, appSession: 'A'.repeat(22) });
    await end.pump(() => end.end !== undefined);
    ends.push(end);
  }
  expect(ends[0]?.end?.code).toBe(4403);
  expect(ends[0]?.end).toEqual(ends[1]?.end);
  expect(ends[0]?.records.map(r => r.text)).toEqual(ends[1]?.records.map(r => r.text));
}

export async function guestRouteSurfaceSweep(): Promise<void> {
  const { default: manifest } = await import('../../manifest.ts');
  const { browser, joinWith, memberSession, mintShare, unlock } = await import('./daemon-host.ts');
  const fx = await registriesFixture();
  const id = await makeRegistry(fx, 'Public');
  await fx.host.request('PUT', `/v1/registries/${id}/visibility`, { body: { visibility: 'public' } });
  const guest = await fx.open().handshake();
  await guest.send({ t: 'guest', protocol: 'ferretry-relay/2', registryId: id, appSession: 'A'.repeat(22) });
  await guest.pump(() => guest.records.length > 0);
  for (const route of [
    ...manifest.actions.routes,
    ...manifest.actions.memberRoutes.filter(route => route.member !== 'guest'),
  ]) {
    const [method, path] = route.key.split(' ');
    const actualPath = path!.replace(/:[^/]+/gu, id);
    expect((await guest.ask(method!, actualPath)).status).toBe(403);
  }
  await expect(
    fx.half.memberRoutes['GET /v1/shared/public/:registryId/manifest']!({ principal: { kind: 'member' } } as never),
  ).rejects.toMatchObject({ status: 403 });
  const who = await browser();
  const joined = await joinWith(fx, who, (await mintShare(fx, { registryIds: [id] })).code);
  const member = await memberSession(fx, who, joined.keyId);
  await unlock(member);
  for (const route of manifest.actions.memberRoutes.filter(route => route.member === 'guest')) {
    const [method, path] = route.key.split(' ');
    expect((await member.ask(method!, path!.replace(/:[^/]+/gu, id))).status).toBe(403);
  }
  // The visibility change is recorded by the kernel from the route's own declaration (naming the caller), so the handler
  // itself writes nothing; only the guest-opened event is the handler's, and it holds ids and a count.
  expect(fx.gate.audits.filter(event => event.event === 'registry.public.changed')).toEqual([]);
  const opened = fx.gate.audits.filter(event => event.event === 'registry.guest.opened');
  expect(opened.map(event => event.detail)).toEqual([{ registryId: id, count: 1 }]);
  for (const event of opened) expect(Object.keys(event.detail ?? {}).sort()).toEqual(['count', 'registryId']);
}
