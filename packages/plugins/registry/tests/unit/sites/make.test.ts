import { describe, expect, test } from 'bun:test';
import {
  planSiteWrite,
  type SiteFolderEntry,
  SITE_LEDGER_FILE,
  SITE_LIST_FILE,
  SITE_SIGNED_FILE,
  SiteLedgerSchema,
} from '../../../contract/index.ts';
import { SERVER_SCHEMA, makeSite } from '../../../daemon/lib/sites/make.ts';
import { siteAddress } from '../../../daemon/lib/sites/address.ts';
import { readSitePage } from '../../../daemon/lib/sites/reader.ts';
import { readSiteEntry } from '../../../daemon/lib/sites/reader.ts';
import { fakeWeb } from './support.ts';

type Setup =
  | { transport: 'command'; command: string; args: string[]; env: Record<string, string> }
  | { transport: 'url'; url: string; auth?: 'oauth'; oauth?: { clientId: string } };
const item = (name: string, mcp: Setup, over: Record<string, unknown> = {}) => ({
  kind: 'mcp',
  name,
  summary: `about ${name}`,
  itemVersion: 1,
  mcp,
  ...over,
});
const command = (command: string, args: string[], env: Record<string, string> = {}): Setup => ({
  transport: 'command',
  command,
  args,
  env,
});
const file = (items: unknown[]) =>
  ({
    format: 'ferretry-catalog-file',
    version: 1,
    items,
    signedManifest: { manifest: { publisher: 'daemon-1' } },
  }) as never;
const NS = 'io.github.kirin';

const listOf = (made: Awaited<ReturnType<typeof makeSite>>) =>
  JSON.parse(made.files.find(f => f.path === SITE_LIST_FILE)?.text ?? '') as {
    servers: { server: Record<string, unknown> }[];
    metadata: { count: number };
  };

describe('making a site from a registry', () => {
  test('writes the official list at its exact path with no ending, the signed file, a README and the ledger last', async () => {
    const made = await makeSite(file([item('weather', command('npx', ['-y', '@example/weather@1.2.3']))]), NS);
    expect(made.files.map(f => f.path)).toEqual([SITE_LIST_FILE, SITE_SIGNED_FILE, 'README.md', SITE_LEDGER_FILE]);
    expect(SITE_LIST_FILE).toBe('v0.1/servers');
    const list = listOf(made);
    expect(list.metadata).toEqual({ count: 1 });
    expect(list.servers[0]?.server).toMatchObject({
      $schema: SERVER_SCHEMA,
      name: 'io.github.kirin/weather',
      description: 'about weather',
      version: '1.0.0',
      packages: [
        {
          registryType: 'npm',
          identifier: '@example/weather',
          version: '1.2.3',
          runtimeHint: 'npx',
          transport: { type: 'stdio' },
        },
      ],
    });
    expect(SiteLedgerSchema.parse(JSON.parse(made.files.at(-1)?.text ?? '')).files.map(f => f.path)).toEqual([
      SITE_LIST_FILE,
      SITE_SIGNED_FILE,
      'README.md',
    ]);
    expect(made).toMatchObject({ namespace: NS, servers: 1, carriedOnlyBySignedFile: 0, leftOut: [] });
    expect(made.files[2]?.text).toContain('1 MCP server under `io.github.kirin/`');
  });
  test('every kind of setup reads back as the same setup, through the reader the daemon itself uses', async () => {
    const setups: [string, Setup][] = [
      [
        'npm',
        command('npx', ['-y', '@example/weather@1.2.3', 'docs'], {
          MODE: 'fast',
          WEATHER_KEY: '${secret:WEATHER_KEY}',
        }),
      ],
      ['pypi', command('uvx', ['weather==2.0.0-rc.1'], {})],
      [
        'oci',
        command('docker', ['run', '--rm', '-i', '-e', 'A_KEY', '-e', 'B', 'example/weather:1.2.3'], {
          A_KEY: '${secret:A_KEY}',
          B: 'x',
        }),
      ],
      ['remote', { transport: 'url', url: 'https://example.org/mcp' }],
    ];
    const made = await makeSite(file(setups.map(([name, mcp], at) => item(name, mcp, { itemVersion: at + 1 }))), NS);
    expect(made.leftOut).toEqual([]);
    const listText = made.files[0]?.text ?? '';
    const site = await siteAddress('https://market.example.org');
    const { web } = fakeWeb({ [site.listUrl]: listText });
    const read = await readSitePage(web, site, undefined);
    expect(read.entries.map(e => e.key)).toEqual(setups.map(([name]) => `${NS}/${name}`));
    for (const [at, [name, mcp]] of setups.entries()) {
      const back = await readSiteEntry(web, site, `${NS}/${name}`, `${String(at + 1)}.0.0`);
      expect(back).toMatchObject({ kind: 'setup', setup: mcp });
    }
  });
  test('only secret NAMES are written, never a value; a literal stays a literal', async () => {
    const made = await makeSite(
      file([
        item(
          'weather',
          command('npx', ['-y', '@example/weather@1.2.3'], { WEATHER_KEY: '${secret:WEATHER_KEY}', MODE: 'fast' }),
        ),
      ]),
      NS,
    );
    const server = listOf(made).servers[0]?.server as { packages: { environmentVariables: unknown[] }[] };
    expect(server.packages[0]?.environmentVariables).toEqual([
      { name: 'WEATHER_KEY', isRequired: true, isSecret: true },
      { name: 'MODE', value: 'fast' },
    ]);
  });
  test.each([
    ['a command with no package', command('node', ['server.js']), /no package for it|no package/u],
    ['an unknown npm shape', command('npx', ['-y', 'weather']), /no package/u],
    [
      'a docker command with other flags',
      command('docker', ['run', '--rm', '-i', '-p', '1:1', 'example/weather:1.0.0']),
      /no package/u,
    ],
    [
      'a secret named differently from its variable',
      command('npx', ['-y', 'x@1.0.0'], { KEY: '${secret:OTHER}' }),
      /another name/u,
    ],
    [
      'a variable name the format cannot hold',
      command('npx', ['-y', 'x@1.0.0'], { lower: 'x' }),
      /name the standard format cannot hold/u,
    ],
    ['an OAuth server', { transport: 'url', url: 'https://example.org/mcp', auth: 'oauth' } as Setup, /OAuth/u],
    [
      'an OAuth client id',
      { transport: 'url', url: 'https://example.org/mcp', oauth: { clientId: 'c' } } as Setup,
      /OAuth/u,
    ],
  ])('is left out by name, with the reason: %s', async (_label, mcp, reason) => {
    const made = await makeSite(file([item('odd', mcp), item('fine', command('npx', ['-y', 'x@1.0.0']))]), NS);
    expect(made.leftOut).toHaveLength(1);
    expect(made.leftOut[0]).toMatchObject({ name: 'odd', kind: 'mcp' });
    expect(made.leftOut[0]?.reason).toMatch(reason);
    expect(made.servers).toBe(1);
  });
  test('a name too long for the standard, or one that would not read back, is left out', async () => {
    const long = await makeSite(file([item('x'.repeat(190), command('npx', ['-y', 'x@1.0.0']))]), NS);
    expect(long.leftOut[0]?.reason).toMatch(/longer than 200/u);
    const hostile = await makeSite(
      file([item('weather', command('npx', ['-y', 'x@1.0.0'], { A: '1' }), { summary: 'about' })]),
      'bad namespace!',
    );
    expect(hostile.leftOut[0]?.reason).toMatch(/would not read back/u);
  });
  test('a long summary is cut to the format’s 100 characters, with a mark; skills are counted, not carried', async () => {
    const made = await makeSite(
      file([
        item('weather', command('npx', ['-y', 'x@1.0.0']), { summary: 'é'.repeat(150) }),
        { kind: 'skill', name: 'notes', summary: 's', itemVersion: 1 },
        { kind: 'tool', name: 'tool', summary: 't', itemVersion: 1 },
      ]),
      NS,
    );
    const description = String(listOf(made).servers[0]?.server.description);
    expect([...description]).toHaveLength(100);
    expect(description.endsWith('…')).toBe(true);
    expect(made.carriedOnlyBySignedFile).toBe(2);
    expect(made.files[2]?.text).toContain('1 MCP server under');
  });
  test('a registry with no MCP items makes an empty list, and says "0 MCP servers"', async () => {
    const made = await makeSite(file([]), NS);
    expect(listOf(made)).toEqual({ servers: [], metadata: { count: 0 } });
    expect(made.files[2]?.text).toContain('0 MCP servers');
  });
  test('nothing private is written: no path, no machine address, no share link, no member list', async () => {
    const made = await makeSite(file([item('weather', command('npx', ['-y', 'x@1.0.0'], { K: '${secret:K}' }))]), NS);
    const all = made.files.map(f => f.text).join('\n');
    for (const forbidden of ['/home/', '/Users/', 'localhost', '127.0.0.1', 'fy_share_', 'lnk_', 'mbr_', 'password'])
      expect(all).not.toContain(forbidden);
  });
  test('the files it makes may be written into an empty folder and, written again, into the one it made', async () => {
    const made = await makeSite(file([item('weather', command('npx', ['-y', 'x@1.0.0']))]), NS);
    const disk = new Map<string, string>();
    const view = () => ({
      entries: [...disk.keys()].flatMap((path): SiteFolderEntry[] => [
        ...(path.includes('/') ? [{ path: path.split('/')[0] as string, kind: 'dir' as const }] : []),
        { path, kind: 'file' as const },
      ]),
      textOf: async (path: string) => disk.get(path),
    });
    expect((await planSiteWrite(view(), made.files)).ok).toBe(true);
    for (const f of made.files) disk.set(f.path, f.text);
    expect((await planSiteWrite(view(), made.files)).ok).toBe(true);
  });
});
