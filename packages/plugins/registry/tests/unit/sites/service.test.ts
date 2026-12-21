import { describe, expect, test } from 'bun:test';
import {
  EMPTY_SITES_DOCUMENT,
  RegistrySiteService,
  type SiteRefusal,
  type RegistrySitesDocument,
} from '../../../daemon/lib/sites/service.ts';
import { siteAddress, SiteAddressRefused } from '../../../daemon/lib/sites/address.ts';
import { SiteReadFailed } from '../../../daemon/lib/sites/reader.ts';
import { fakeWeb, LIST_URL, page, serverLine } from './support.ts';

const NOW = () => Date.parse('2026-12-20T20:00:00Z');

function world(
  options: { document?: RegistrySitesDocument; broken?: boolean; answers?: Parameters<typeof fakeWeb>[0] } = {},
) {
  const written: RegistrySitesDocument[] = [];
  let changed = 0;
  const { web, asked } = fakeWeb(options.answers ?? { [LIST_URL]: page([serverLine('io.example/a')]) });
  const service = new RegistrySiteService({
    web,
    now: NOW,
    changed: () => {
      changed += 1;
    },
    store: {
      read: async () => {
        if (options.broken) throw new Error('damaged');
        return options.document ?? EMPTY_SITES_DOCUMENT;
      },
      write: async value => {
        written.push(value);
      },
    },
  });
  return { service, written, asked, changes: () => changed };
}
const code = async (work: Promise<unknown>) => ((await work.catch((error: unknown) => error)) as SiteRefusal).code;

describe('what a site offers, before it is added', () => {
  test('reads the first page once and keeps nothing', async () => {
    const { service, written, asked, changes } = world({
      answers: { [LIST_URL]: page([serverLine('io.example/a'), serverLine('io.example/b', '2.0.0')], 'p2') },
    });
    const offers = await service.offers('https://market.example.org');
    expect(offers).toMatchObject({
      name: 'market.example.org',
      address: LIST_URL,
      added: false,
      total: 2,
      more: true,
      offers: [
        { name: 'io.example/a', kind: 'mcp', version: '1.0.0' },
        { name: 'io.example/b', kind: 'mcp', version: '2.0.0' },
      ],
    });
    expect(asked.map(call => call.url)).toEqual([LIST_URL]);
    expect(written).toEqual([]);
    expect(changes()).toBe(0);
    expect(service.lists()).toHaveLength(0);
  });
  test('names at most 25 and counts them all, leaves out a name with hidden characters, and says a site already added is', async () => {
    const lines = Array.from({ length: 30 }, (_, index) => serverLine(`io.example/s${index}`));
    const { service } = world({ answers: { [LIST_URL]: page([...lines, serverLine('io.example/\u202eevil')]) } });
    const before = await service.offers('https://market.example.org');
    expect(before.offers).toHaveLength(25);
    expect(before.total).toBe(30);
    expect(before.more).toBe(false);
    expect(JSON.stringify(before)).not.toContain('evil');
    await service.add('https://market.example.org');
    expect((await service.offers('https://market.example.org')).added).toBe(true);
  });
  test('a refused address or an unreadable site says why, as adding does', async () => {
    const { service } = world({ answers: {} });
    await expect(service.offers('http://x.example')).rejects.toBeInstanceOf(SiteAddressRefused);
    await expect(service.offers('https://market.example.org')).rejects.toBeInstanceOf(SiteReadFailed);
  });
});

describe('the sites this machine reads', () => {
  test('adding reads the first page once, keeps the address as accepted, and tells Find', async () => {
    const { service, written, asked, changes } = world();
    const added = await service.add('  https://market.example.org/?token=abc ');
    expect(added).toMatchObject({ name: 'market.example.org', address: LIST_URL, state: 'reading', rows: 0 });
    expect(asked.map(call => call.url)).toEqual([LIST_URL]);
    expect(written).toEqual([{ version: 1, sites: [{ id: added.id, address: LIST_URL }] }]);
    expect(JSON.stringify(written)).not.toContain('token');
    expect(changes()).toBe(1);
    expect((await service.list()).sites).toHaveLength(1);
    expect(service.lists()).toHaveLength(1);
    expect(service.site(added.id)?.listUrl).toBe(LIST_URL);
    expect(service.site('site:000000000000')).toBeUndefined();
  });
  test('a GitHub repository is kept as the address that was given, so its name survives a restart', async () => {
    const raw = 'https://raw.githubusercontent.com/kirin/mcp-market/HEAD/v0.1/servers';
    const { service, written } = world({ answers: { [raw]: page([]) } });
    const added = await service.add('https://github.com/kirin/mcp-market');
    expect(added.name).toBe('github.com/kirin/mcp-market');
    expect(written[0]?.sites[0]?.address).toBe('https://github.com/kirin/mcp-market');
    const again = world({ document: written[0] as RegistrySitesDocument, answers: { [raw]: page([]) } });
    expect((await again.service.list()).sites[0]?.name).toBe('github.com/kirin/mcp-market');
  });
  test('an address that is not an address or not a marketplace is refused in its own words; one already added or one too many with its code', async () => {
    const { service } = world();
    await expect(service.add('http://market.example.org')).rejects.toBeInstanceOf(SiteAddressRefused);
    await expect(world({ answers: {} }).service.add('https://market.example.org')).rejects.toBeInstanceOf(
      SiteReadFailed,
    );
    await service.add('https://market.example.org');
    expect(await code(service.add('https://market.example.org/v0.1/servers'))).toBe('site_known');
    const answers: Record<string, string> = {};
    for (let at = 0; at < 17; at += 1) answers[`https://s${String(at)}.example.org/v0.1/servers`] = page([]);
    const full = world({ answers });
    for (let at = 0; at < 16; at += 1) await full.service.add(`https://s${String(at)}.example.org`);
    expect(await code(full.service.add('https://s16.example.org'))).toBe('sites_full');
  });
  test('removing drops the site and tells Find; one that is not added is refused', async () => {
    const { service, written, changes } = world();
    const added = await service.add('https://market.example.org');
    await service.remove(added.id);
    expect(written.at(-1)).toEqual({ version: 1, sites: [] });
    expect(service.lists()).toHaveLength(0);
    expect(changes()).toBe(2);
    expect(await code(service.remove(added.id))).toBe('site_unknown');
  });
  test('sites kept earlier are read again at start, and Find is told once', async () => {
    const id = (await siteAddress('https://market.example.org')).id;
    const { service, changes } = world({
      document: { version: 1, sites: [{ id, address: 'https://market.example.org' }] },
    });
    expect((await service.list()).sites.map(site => site.id)).toEqual([id]);
    expect(changes()).toBe(1);
  });
  test('an address that no longer reads as the same site, or a damaged file, leaves no site and nothing is read under another name', async () => {
    const stale = world({
      document: {
        version: 1,
        sites: [
          { id: 'site:000000000000', address: 'https://market.example.org' },
          { id: 'site:000000000001', address: 'http://nope.example.org' },
        ],
      },
    });
    expect((await stale.service.list()).sites).toEqual([]);
    expect(stale.changes()).toBe(0);
    expect((await world({ broken: true }).service.list()).sites).toEqual([]);
  });
});
