import type { MakeSitePreview, RegistrySite, SiteFile, SiteOffers } from '../../../../contract/wire/registry-site.ts';
import { siteLedgerText } from '../../../../contract/site-folder.ts';
import type { SiteDirectoryHandle, SiteFileHandle } from '../../../../app/features/sites/site-folder.ts';
import { REGISTRY } from '../support/registry-views.ts';

export const SITE_ID = 'site:0123456789ab';
export const AT = '2026-12-20T12:00:00.000Z';
export const site = (overrides: Partial<RegistrySite> = {}): RegistrySite => ({
  id: SITE_ID,
  name: 'market.example.org',
  address: 'https://market.example.org',
  state: 'on',
  rows: 2,
  readAt: AT,
  ...overrides,
});

export const offersOf = (overrides: Partial<SiteOffers> = {}): SiteOffers => ({
  id: SITE_ID,
  name: 'market.example.org',
  address: 'https://market.example.org/v0.1/servers',
  added: false,
  offers: [
    { name: 'io.example/weather', kind: 'mcp', version: '1.2.3' },
    { name: 'io.example/calendar', kind: 'mcp' },
  ],
  total: 2,
  more: false,
  ...overrides,
});

export async function sitePreview(): Promise<MakeSitePreview> {
  const files: SiteFile[] = [
    {
      path: 'v0.1/servers',
      text: `${JSON.stringify({ servers: ['weather', 'calendar'].map(name => ({ server: { name: `io.github.kirin/${name}`, description: `${name} tools`, version: '2.3.4', remotes: [{ type: 'streamable-http', url: `https://${name}.example.org/mcp` }] } })), metadata: { count: 2 } }, null, 2)}\n`,
    },
    { path: 'ferretry-registry.json', text: '{"fake":"signed export fixture"}\n' },
    {
      path: 'README.md',
      text: '# MCP servers, in the standard registry format\n\nThis fake folder lists 2 MCP servers under io.github.kirin/.\n\nv0.1/servers is the list.\nferretry-registry.json carries skills too.\nPer-server pages are not here.\n\nPut this folder on a static host, then add its address in Ferretry.\n',
    },
  ];
  files.push({ path: '.ferretry-site.json', text: await siteLedgerText(files) });
  return {
    registryId: REGISTRY,
    namespace: 'io.github.kirin',
    files,
    leftOut: [{ name: 'local-tools', kind: 'mcp', reason: 'Local commands need a public package.' }],
    servers: 2,
    carriedOnlyBySignedFile: 1,
  };
}

export function memoryFolder(name = 'market-site', seed: Readonly<Record<string, string>> = {}) {
  const data = new Map(Object.entries(seed));
  const writes: { path: string; text: string }[] = [];
  const creates: string[] = [];
  const closed: string[] = [];
  const aborted: string[] = [];
  let failRead = '';
  let failWrite = '';
  let failAbort = false;
  const file = (path: string): SiteFileHandle => ({
    kind: 'file',
    getFile: async () => {
      if (path === failRead) throw new Error('unreadable fixture');
      return { text: async () => data.get(path) ?? '' };
    },
    createWritable: async () => ({
      write: async text => {
        if (path === failWrite) throw new Error('unwritable fixture');
        writes.push({ path, text });
        data.set(path, text);
      },
      close: async () => {
        closed.push(path);
      },
      abort: async () => {
        aborted.push(path);
        if (failAbort) throw new Error('abort fixture failure');
      },
    }),
  });
  const directory = (path: string): SiteDirectoryHandle => ({
    kind: 'directory',
    name: path === '' ? name : (path.split('/').at(-1) as string),
    entries: async function* () {
      const prefix = path === '' ? '' : `${path}/`;
      const seen = new Set<string>();
      for (const key of data.keys()) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        const child = rest.split('/')[0] as string;
        if (seen.has(child)) continue;
        seen.add(child);
        const full = `${prefix}${child}`;
        yield [child, rest.includes('/') ? directory(full) : file(full)];
      }
    },
    getDirectoryHandle: async child => {
      const next = path === '' ? child : `${path}/${child}`;
      creates.push(next);
      return directory(next);
    },
    getFileHandle: async child => file(path === '' ? child : `${path}/${child}`),
  });
  return {
    handle: directory(''),
    data,
    writes,
    creates,
    closed,
    aborted,
    failReading: (path: string) => {
      failRead = path;
    },
    failWriting: (path: string) => {
      failWrite = path;
    },
    failAborting: () => {
      failAbort = true;
    },
  };
}
