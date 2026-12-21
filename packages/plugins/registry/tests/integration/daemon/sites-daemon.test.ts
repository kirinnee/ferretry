/**
 * MARKETPLACE SITES through the kernel test host: the real daemon half, its real index worker and real routes. A site is
 * MADE from this machine's own registry, served by a fake public web at its official path, added by address, found in Find
 * as one more public list, and opened for download; what is read back is the setup that was made (the round trip).
 */
import { afterEach, describe, expect, it } from 'bun:test';
import type { PublicWebPort } from '@ferretry/kernel/contract';
import type { MakeSitePreview, RegistryFindAnswer, RegistrySitesAnswer } from '../../../contract/index.ts';
import { makeRegistry, mcpServer, type RegistryFixture, registriesFixture } from '../../support/daemon-host.ts';

let fixtures: RegistryFixture[] = [];
afterEach(async () => {
  for (const fx of fixtures) await fx.host.stop();
  fixtures = [];
});

const SITE = 'https://market.example.org';
const LIST = `${SITE}/v0.1/servers`;
const NAMESPACE = 'io.github.kirin';

/** A site is a folder of static files; the public web answers the one path, and refuses everything else. */
function staticSite(files: Map<string, string>): { web: PublicWebPort; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    web: {
      get: async (url, limits) => {
        asked.push(url);
        const text = files.get(url.split('?')[0] ?? url);
        if (text === undefined || limits.allowedHosts?.includes(new URL(url).hostname) !== true)
          return { url, status: 404, headers: {} as Record<string, string>, body: new Uint8Array() };
        return {
          url,
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
          body: new TextEncoder().encode(text),
        };
      },
    },
  };
}

const addMcp = async (fx: RegistryFixture, registry: string, mcp: string) => {
  const source = { kind: 'mcp', mcp };
  const preview = await fx.host.request('POST', `/v1/registries/${registry}/items/preview`, { body: { source } });
  const added = await fx.host.request('POST', `/v1/registries/${registry}/items`, {
    body: { source, digest: preview.json<{ digest: string }>().digest },
  });
  if (added.status !== 201) throw new Error(`add ${added.status} ${added.body}`);
};

describe('a marketplace site, made and then read by the same daemon', () => {
  it('finds the same items it made, and opens one for the public download review', async () => {
    // Arrange: a registry with two MCP items, one the standard format cannot carry.
    const files = new Map<string, string>();
    const { web, asked } = staticSite(files);
    const fx = await registriesFixture({
      publicWeb: web,
      mcp: [mcpServer('weather', ['-y', '@example/weather@1.2.3']), mcpServer('local-tool', ['server.js'])],
    });
    fixtures.push(fx);
    const registry = await makeRegistry(fx, 'Team');
    await addMcp(fx, registry, 'weather');
    await addMcp(fx, registry, 'local-tool');

    // Act: make the site (preview only), serve its files, add the address.
    const made = await fx.host.request('POST', '/v1/registry-site/preview', {
      body: { registryId: registry, namespace: NAMESPACE },
    });
    expect(made.status).toBe(200);
    const preview = made.json<MakeSitePreview>();
    for (const file of preview.files) files.set(`${SITE}/${file.path}`, file.text);
    const added = await fx.host.request('POST', '/v1/registry-sites', { body: { address: `${SITE}/` } });
    expect(added.status).toBe(200);
    await fx.host.runJob('registries-find-boot');
    const found = await fx.host.request('GET', '/v1/registry-find', {
      query: { q: 'weather', list: added.json<{ id: string }>().id },
    });
    const answer = found.json<RegistryFindAnswer>();

    // Assert: what was made is what is found, named by its host and never signed.
    expect(preview).toMatchObject({
      servers: 1,
      leftOut: [{ name: 'local-tool', kind: 'mcp' }],
      carriedOnlyBySignedFile: 0,
    });
    expect(preview.files.map(file => file.path)).toEqual([
      'v0.1/servers',
      'ferretry-registry.json',
      'README.md',
      '.ferretry-site.json',
    ]);
    expect(answer.items.map(item => [item.name, item.list.name, item.list.type, item.signed, item.version])).toEqual([
      [`${NAMESPACE}/weather`, 'market.example.org', 'public', false, '1.0.0'],
    ]);
    const open = await fx.host.request('GET', `/v1/registry-find/${answer.items[0]?.id}`);
    expect(open.json()).toMatchObject({ open: { sheet: 'public-item', key: `${NAMESPACE}/weather` } });

    // The download is the public download that exists: the same exact setup, from the site's host only, not signed.
    const locator = { type: 'list', list: answer.items[0]?.list.id, key: `${NAMESPACE}/weather`, version: '1.0.0' };
    const opened = await fx.host.request('POST', '/v1/registry/public/open', { body: { public: locator } });
    expect(opened.status).toBe(200);
    expect(opened.json()).toMatchObject({ source: 'public', fetchedFrom: LIST, items: [{ kind: 'mcp' }] });
    expect(new Set(asked.map(url => new URL(url).hostname))).toEqual(new Set(['market.example.org']));
    expect(asked.every(url => url.startsWith(LIST))).toBe(true);
  });

  it('lists, refuses what is not a marketplace, and removes a site so its rows leave Find', async () => {
    const files = new Map([[LIST, JSON.stringify({ servers: [], metadata: { count: 0 } })]]);
    const fx = await registriesFixture({ publicWeb: staticSite(files).web });
    fixtures.push(fx);

    const refused = await fx.host.request('POST', '/v1/registry-sites', {
      body: { address: 'https://nothing.example.org' },
    });
    const insecure = await fx.host.request('POST', '/v1/registry-sites', {
      body: { address: 'http://market.example.org' },
    });
    const added = await fx.host.request('POST', '/v1/registry-sites', { body: { address: SITE } });
    const again = await fx.host.request('POST', '/v1/registry-sites', { body: { address: LIST } });
    const listed = (await fx.host.request('GET', '/v1/registry-sites')).json<RegistrySitesAnswer>();
    const removed = await fx.host.request(
      'DELETE',
      `/v1/registry-sites/${encodeURIComponent(added.json<{ id: string }>().id)}`,
    );
    const after = (await fx.host.request('GET', '/v1/registry-sites')).json<RegistrySitesAnswer>();

    expect([refused.status, insecure.status, added.status, again.status, removed.status]).toEqual([
      422, 422, 200, 409, 200,
    ]);
    expect(refused.body).toContain('site_unreadable');
    expect(insecure.body).toContain('site_refused');
    expect(listed.sites.map(site => site.name)).toEqual(['market.example.org']);
    expect(after.sites).toEqual([]);
  });
});
