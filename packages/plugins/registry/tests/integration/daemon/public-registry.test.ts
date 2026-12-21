import { expect, it } from 'bun:test';
import { registriesFixture, makeRegistry } from '../../support/daemon-host.ts';

it('opens one public registry through the real daemon, refuses other surfaces, and closes on off', async () => {
  const fx = await registriesFixture();
  const id = await makeRegistry(fx, 'Public skills');
  const second = await makeRegistry(fx, 'Private skills');
  const on = await fx.host.request('PUT', `/v1/registries/${id}/visibility`, { body: { visibility: 'public' } });
  expect(on.status).toBe(200);
  const end = await fx.open().handshake();
  await end.send({ t: 'guest', protocol: 'ferretry-relay/2', registryId: id, appSession: 'guest-page' });
  await end.pump(() => end.records.length > 0);
  expect(end.records[0]?.message.t).toBe('authenticated');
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
});

it('refuses private and missing registries with identical sealed bytes and close codes', async () => {
  const fx = await registriesFixture();
  const id = await makeRegistry(fx, 'Private');
  const ends = [];
  for (const registryId of [id, `cat_${'z'.repeat(22)}`]) {
    const end = await fx.open().handshake();
    await end.send({ t: 'guest', protocol: 'ferretry-relay/2', registryId, appSession: 'guest-page' });
    await end.pump(() => end.end !== undefined);
    ends.push(end);
  }
  expect(ends[0]?.end?.code).toBe(4403);
  expect(ends[0]?.end).toEqual(ends[1]?.end);
  expect(ends[0]?.records.map(r => r.text)).toEqual(ends[1]?.records.map(r => r.text));
});
