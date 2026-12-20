/** Real Worker/Durable Objects, real envelope and the composed Registry daemon; fake external providers only. */
import { afterEach, expect, test } from 'bun:test';
import { registriesFixture, type RegistryFixture } from '../../support/daemon-host.ts';
import { linkStoreWorld, LinkStoreClient, HOUR } from '../../support/worker/link-store-fakes.ts';
import { linkWorld } from '../../support/worker/links.ts';
import { relayCrypto } from '../../support/worker/identities.ts';
import {
  linkFetchToken,
  fromBase64UrlFixed,
  openLinkEnvelope,
  sealLinkEnvelope,
  verifyLinkBundle,
} from '../../../worker/src/lib/index.ts';
import { REGISTRY_LINK_OPEN_PATH, type RegistryLinkOpened } from '../../../contract/wire/index.ts';

const fixtures: RegistryFixture[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.host.stop();
});
const at = '2026-11-07T09:00:00.000Z';
const end = '2026-11-07T10:00:00.000Z';

async function made() {
  const link = await linkWorld({ kind: 'one-time', issuedAt: at, notAfter: end, expiresAt: end });
  // Obviously fake runtime-only seed: no real shared address or production key is a fixture.
  const key = 'A'.repeat(43);
  const sealed = await sealLinkEnvelope(relayCrypto, key, link.secrets.bundleId, 1, link.text);
  if (!sealed.ok) throw Error('fixture envelope failed');
  const token = await linkFetchToken(relayCrypto, key, link.secrets.bundleId);
  const tokenBytes = token === null ? null : fromBase64UrlFixed(token, 32);
  if (tokenBytes === null || token === null) throw Error('fixture token failed');
  const world = await linkStoreWorld();
  world.advance(Date.parse(at) - world.clock.now);
  const client = new LinkStoreClient(world, link.identity);
  const upload = await client.upload({
    bundleId: link.secrets.bundleId,
    kind: 'one-time',
    lastsMs: HOUR,
    expiresInMs: HOUR,
    token: tokenBytes,
    envelope: sealed.value,
  });
  expect(upload.response.status).toBe(200);
  const daemon = await registriesFixture();
  fixtures.push(daemon);
  return { link, key, token, world, daemon };
}

test('a peek never spends; one open verifies and survives reload by opened id without another fetch', async () => {
  const { link, key, token, world, daemon } = await made();
  expect((await daemon.host.request('GET', '/v1/registry/links/ready')).json()).toEqual({
    ready: true,
    scopes: ['machine', 'project', 'runtime'],
  });
  const bundleId = link.secrets.bundleId;
  expect((await world.open('peek', bundleId, token)).status).toBe(200);
  expect((await world.open('peek', bundleId, token)).status).toBe(200);
  const response = await world.open('fetch', bundleId, token);
  expect(response.status).toBe(200);
  const opened = await openLinkEnvelope(relayCrypto, key, bundleId, new Uint8Array(await response.arrayBuffer()));
  if (!opened.ok) throw Error('fixture did not open');
  expect(
    (
      await verifyLinkBundle(relayCrypto, opened.value.bundle, {
        publisher: link.identity.daemonId,
        bundleId,
        sequence: opened.value.sequence,
        now: new Date(at),
      })
    ).ok,
  ).toBe(true);
  const accepted = await daemon.host.request('POST', REGISTRY_LINK_OPEN_PATH, {
    body: { publisher: link.identity.daemonId, bundle: opened.value.bundle },
  });
  expect(accepted.status).toBe(200);
  const held = accepted.json<RegistryLinkOpened>();
  expect(held.provenance).toMatchObject({ source: 'link', publisher: link.identity.daemonId, name: 'pdf-tools' });
  expect(JSON.stringify(held)).not.toContain(bundleId);
  expect((await world.open('fetch', bundleId, token)).status).toBe(410);
  const resumed = await daemon.host.request('POST', '/v1/registry/links/resume', { body: { openedId: held.openedId } });
  expect(resumed.status).toBe(200);
  expect(resumed.json()).toEqual(held);
  const otherDaemon = await registriesFixture();
  fixtures.push(otherDaemon);
  expect(
    (await otherDaemon.host.request('POST', '/v1/registry/links/resume', { body: { openedId: held.openedId } })).status,
  ).toBe(410);
  await daemon.clock.advance(600_000);
  expect(
    (await daemon.host.request('POST', '/v1/registry/links/resume', { body: { openedId: held.openedId } })).status,
  ).toBe(410);
  world.assertLogsFixed();
});

test('wrong key, damaged ciphertext and another signer are refused before the daemon holds anything', async () => {
  const { link, key, token, world, daemon } = await made();
  const response = await world.open('fetch', link.secrets.bundleId, token);
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect((await openLinkEnvelope(relayCrypto, 'B'.repeat(43), link.secrets.bundleId, bytes)).ok).toBe(false);
  const changed = bytes.slice();
  changed[changed.length - 1] = (changed.at(-1) ?? 0) ^ 1;
  expect((await openLinkEnvelope(relayCrypto, key, link.secrets.bundleId, changed)).ok).toBe(false);
  const another = await linkWorld();
  const mismatched = await daemon.host.request('POST', REGISTRY_LINK_OPEN_PATH, {
    body: { publisher: another.identity.daemonId, bundle: link.bundle },
  });
  expect(mismatched.status).toBe(422);
  const damaged = structuredClone(link.bundle);
  if (damaged.item.kind !== 'skill') throw Error('expected skill');
  const firstFile = damaged.item.skill.files[0];
  if (firstFile === undefined) throw Error('fixture has no file');
  firstFile.content = 'changed foreign text';
  expect(
    (
      await daemon.host.request('POST', REGISTRY_LINK_OPEN_PATH, {
        body: { publisher: link.identity.daemonId, bundle: damaged },
      })
    ).status,
  ).toBe(422);
  expect((await daemon.host.request('GET', '/v1/registry-installs')).json()).toMatchObject({ installs: [] });
  world.assertLogsFixed();
});
