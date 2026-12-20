import { describe, expect, it } from 'bun:test';
import type { RegistryClient } from '../../../../app/features/registries/registries-api.ts';
import { addSite, listSites, previewSite, removeSite } from '../../../../app/features/sites/sites-api.ts';
import { site, sitePreview, SITE_ID } from './support.ts';
import { REGISTRY } from '../support/registry-views.ts';

function recorder(answer: unknown) {
  const calls: { path: string; init?: RequestInit }[] = [];
  const client = {
    request: async (path: string, schema: { parse(value: unknown): unknown }, init?: RequestInit) => {
      calls.push({ path, init });
      return schema.parse(answer);
    },
  } as RegistryClient;
  return { client, calls };
}
describe('marketplace API boundary', () => {
  it('reads and adds with checked requests and responses', async () => {
    const read = recorder({ sites: [site()] });
    expect((await listSites(read.client)).sites).toEqual([site()]);
    expect(read.calls[0]?.path).toBe('/v1/registry-sites');
    const add = recorder(site());
    await addSite(add.client, ' https://market.example.org ');
    expect(add.calls[0]).toEqual({
      path: '/v1/registry-sites',
      init: {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"address":"https://market.example.org"}',
      },
    });
    await expect(addSite(add.client, '')).rejects.toThrow();
    expect(add.calls).toHaveLength(1);
    await expect(listSites(recorder({ sites: [{}] }).client)).rejects.toThrow();
  });
  it('encodes the site id for removal and validates both sides', async () => {
    const remove = recorder({ removed: SITE_ID });
    await removeSite(remove.client, SITE_ID);
    expect(remove.calls[0]).toEqual({ path: '/v1/registry-sites/site%3A0123456789ab', init: { method: 'DELETE' } });
    await expect(removeSite(remove.client, 'bad')).rejects.toThrow();
  });
  it('previews the registry without any save call and rejects an invalid namespace', async () => {
    const preview = await sitePreview();
    const read = recorder(preview);
    expect(await previewSite(read.client, { registryId: REGISTRY, namespace: ' io.github.kirin ' })).toEqual(preview);
    expect(read.calls[0]?.path).toBe('/v1/registry-site/preview');
    expect(JSON.parse(String(read.calls[0]?.init?.body))).toEqual({
      registryId: REGISTRY,
      namespace: 'io.github.kirin',
    });
    await expect(
      previewSite(read.client, { registryId: REGISTRY, namespace: 'io.modelcontextprotocol.bad' }),
    ).rejects.toThrow();
    expect(read.calls).toHaveLength(1);
  });
});
