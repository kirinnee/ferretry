import { describe, expect, test } from 'bun:test';
import { registrySiteRoutes, type SitesSubsystem } from '../../../daemon/lib/routes/registry-sites.ts';
import { SiteAddressRefused } from '../../../daemon/lib/sites/address.ts';
import { SiteReadFailed } from '../../../daemon/lib/sites/reader.ts';
import { SiteRefusal } from '../../../daemon/lib/sites/service.ts';
import { RegistryRefusal } from '../../../daemon/lib/shared-registries/refusal.ts';
import { callRoute } from '../../support/route-driver.ts';

const registryId = `cat_${'A'.repeat(22)}`;
const siteId = 'site:0123456789ab';
const site = {
  id: siteId,
  name: 'market.example.org',
  address: 'https://market.example.org/v0.1/servers',
  state: 'on',
  rows: 1,
} as const;

function world(over: Partial<SitesSubsystem> = {}) {
  const calls: unknown[] = [];
  const subsystem: SitesSubsystem = {
    list: async () => ({ sites: [site] }),
    add: async address => {
      calls.push(['add', address]);
      return site;
    },
    offers: async address => {
      calls.push(['offers', address]);
      return {
        id: siteId,
        name: 'market.example.org',
        address: 'https://market.example.org/v0.1/servers',
        added: false,
        offers: [{ name: 'io.example/weather', kind: 'mcp' as const }],
        total: 1,
        more: false,
      };
    },
    remove: async id => {
      calls.push(['remove', id]);
    },
    exportRegistry: async id => ({ id }) as never,
    make: async (_file, namespace) => ({
      namespace,
      files: [{ path: 'v0.1/servers', text: '{}' }],
      leftOut: [],
      servers: 0,
      carriedOnlyBySignedFile: 0,
    }),
    ...over,
  };
  return { routes: registrySiteRoutes(subsystem), calls };
}
const status = async (work: ReturnType<typeof callRoute>) => {
  const answered = await work;
  return answered.error === undefined ? answered.response.status : answered.error.status;
};
const code = async (work: ReturnType<typeof callRoute>) => {
  const answered = await work;
  return answered.error?.code;
};

describe('marketplace site routes', () => {
  test('anyone with sharing.use reads the list; a person adds and removes', async () => {
    const { routes, calls } = world();
    expect(await status(callRoute(routes, 'GET', '/v1/registry-sites', { ferret: true }))).toBe(200);
    expect(
      await status(
        callRoute(routes, 'POST', '/v1/registry-sites', { body: { address: 'https://market.example.org' } }),
      ),
    ).toBe(200);
    expect(await status(callRoute(routes, 'DELETE', '/v1/registry-sites/:id', { params: { id: siteId } }))).toBe(200);
    expect(calls).toEqual([
      ['add', 'https://market.example.org'],
      ['remove', siteId],
    ]);
  });
  test('a person reads what an address offers, which keeps nothing; a ferret does not', async () => {
    const { routes, calls } = world();
    const answered = await callRoute(routes, 'POST', '/v1/registry-sites/offers', {
      body: { address: 'https://market.example.org' },
    });
    if (answered.error !== undefined) throw answered.error;
    expect(JSON.parse(String(answered.response.body))).toMatchObject({ total: 1, added: false });
    expect(
      await code(
        callRoute(routes, 'POST', '/v1/registry-sites/offers', {
          ferret: true,
          body: { address: 'https://market.example.org' },
        }),
      ),
    ).toBe('forbidden');
    expect(await status(callRoute(routes, 'POST', '/v1/registry-sites/offers', { body: { address: '' } }))).toBe(400);
    const refused = world({
      offers: async () => {
        throw new SiteReadFailed('There is no v0.1/servers file at this address.');
      },
    });
    expect(
      await code(
        callRoute(refused.routes, 'POST', '/v1/registry-sites/offers', { body: { address: 'https://x.example' } }),
      ),
    ).toBe('site_unreadable');
    expect(calls).toEqual([['offers', 'https://market.example.org']]);
  });
  test('a ferret never adds a site, removes one or makes one', async () => {
    const { routes, calls } = world();
    for (const [method, path, params, body] of [
      ['POST', '/v1/registry-sites', {}, { address: 'https://market.example.org' }],
      ['DELETE', '/v1/registry-sites/:id', { id: siteId }, undefined],
      ['POST', '/v1/registry-site/preview', {}, { registryId, namespace: 'io.github.kirin' }],
    ] as const)
      expect(await code(callRoute(routes, method, path, { ferret: true, params, body }))).toBe('forbidden');
    expect(calls).toEqual([]);
  });
  test('an address that is refused, or that does not answer with a list, says why in its own words', async () => {
    const refused = world({
      add: async () => {
        throw new SiteAddressRefused('Only https:// addresses are read.');
      },
    });
    expect(await code(callRoute(refused.routes, 'POST', '/v1/registry-sites', { body: { address: 'http://x' } }))).toBe(
      'site_refused',
    );
    const unread = world({
      add: async () => {
        throw new SiteReadFailed('There is no v0.1/servers file at this address.');
      },
    });
    expect(
      await status(callRoute(unread.routes, 'POST', '/v1/registry-sites', { body: { address: 'https://x.example' } })),
    ).toBe(422);
    expect(
      await code(callRoute(unread.routes, 'POST', '/v1/registry-sites', { body: { address: 'https://x.example' } })),
    ).toBe('site_unreadable');
    for (const [refusal, expected] of [
      ['sites_full', 409],
      ['site_known', 409],
      ['site_unknown', 404],
    ] as const) {
      const w = world({
        add: async () => {
          throw new SiteRefusal(refusal, 'no');
        },
      });
      expect(
        await status(callRoute(w.routes, 'POST', '/v1/registry-sites', { body: { address: 'https://x.example' } })),
      ).toBe(expected);
    }
    const odd = world({
      add: async () => {
        throw new TypeError('bug');
      },
    });
    await expect(
      callRoute(odd.routes, 'POST', '/v1/registry-sites', { body: { address: 'https://x.example' } }),
    ).rejects.toThrow('bug');
  });
  test('a body that is not an address, and an id that is not a site, are refused', async () => {
    const { routes } = world();
    expect(await status(callRoute(routes, 'POST', '/v1/registry-sites', { body: { address: '' } }))).toBe(400);
    expect(await status(callRoute(routes, 'DELETE', '/v1/registry-sites/:id', { params: { id: 'nope' } }))).toBe(404);
    expect(await code(callRoute(routes, 'DELETE', '/v1/registry-sites/:id', { params: { id: '%E0%A4%A' } }))).toBe(
      'site_unknown',
    );
  });
  test('the preview answers every file and writes nothing; the registry and namespace are checked first', async () => {
    const { routes } = world();
    const answered = await callRoute(routes, 'POST', '/v1/registry-site/preview', {
      body: { registryId, namespace: 'io.github.kirin' },
    });
    if (answered.error !== undefined) throw answered.error;
    expect(JSON.parse(String(answered.response.body))).toMatchObject({
      registryId,
      namespace: 'io.github.kirin',
      files: [{ path: 'v0.1/servers' }],
    });
    expect(
      await status(
        callRoute(routes, 'POST', '/v1/registry-site/preview', {
          body: { registryId, namespace: 'io.modelcontextprotocol.x' },
        }),
      ),
    ).toBe(400);
    const gone = world({
      exportRegistry: async () => {
        throw new RegistryRefusal('registry_unknown', 'There is no such registry.');
      },
    });
    expect(
      await status(
        callRoute(gone.routes, 'POST', '/v1/registry-site/preview', {
          body: { registryId, namespace: 'io.github.kirin' },
        }),
      ),
    ).toBe(404);
  });
});
