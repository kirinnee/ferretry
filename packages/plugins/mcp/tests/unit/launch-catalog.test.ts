import { describe, expect, test } from 'bun:test';
import {
  type KnownHarnessKey,
  type LaunchPart,
  LaunchPartsRefusal,
  type LaunchSpec,
} from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import { type McpItem, mcpOAuthSecretNames } from '../../contract/index.ts';
import type { LiveCatalog } from '../../daemon/lib/catalog/service.ts';
import { claudeServers, type McpDeclaration } from '../../daemon/lib/inventory/declarations.ts';
import { McpLaunchParts } from '../../daemon/lib/launch-parts.ts';
import type { RepoServer } from '../../daemon/lib/catalog/repo-servers.ts';
import { REPO_PROGRAM_SCRIPT } from '../../daemon/lib/catalog/repo-config.ts';
import { NEUTRAL_SCRIPT } from '../../daemon/lib/catalog/neutral-launch.ts';

/**
 * What a launch writes from the merged catalog (REG-W1): the machine items that run, then every repository server that
 * runs, in the harness's own format, signed in when a token is held; and, for Codex, the repository's own servers it would
 * start by itself written turned off. The catalog is a stand-in here; `project-launch.test.ts` runs the real one.
 */

const claude = (entry: Record<string, unknown>): McpDeclaration => {
  const [declaration] = claudeServers({ mcpServers: { x: entry } }).servers;
  if (declaration === undefined) throw new Error('not a server');
  return declaration;
};
const server = (declaration: McpDeclaration): RepoServer => ({
  repo: { name: 'infra', root: '/work/infra' },
  file: '/work/infra/.mcp.json',
  format: 'json',
  declaration,
  digest: 'd'.repeat(64),
});

/** A repository server that is not started in the neutral folder: an address, or a program that needs the checkout. */
const PLACED = { neutral: false, places: [] as readonly string[] };
const URL_SERVER = 'https://repo.example.test/mcp';
const NAMES = mcpOAuthSecretNames('grafana..0123456789ab', URL_SERVER);

const spec = (harness: KnownHarnessKey): Omit<LaunchSpec, 'parts'> =>
  ({
    ferret: ferretId('f1'),
    runtime: 'rt',
    name: 'one',
    role: 'lead',
    harness,
    folder: '/work/infra',
    home: '/homes/f1',
    instructions: [],
  }) as unknown as Omit<LaunchSpec, 'parts'>;

async function partsFor(
  harness: KnownHarnessKey,
  live: LiveCatalog,
  options: { readonly held?: readonly SecretName[]; readonly format?: 'json' | 'toml' | undefined } = {},
): Promise<readonly LaunchPart[]> {
  const asked: unknown[] = [];
  const parts = await new McpLaunchParts({
    client: 'fy',
    items: () => new Map<string, McpItem>([['ignored', { command: 'never' }]]),
    held: async () => new Set(options.held ?? []),
    renewal: { refreshForLaunch: async names => void asked.push(names) },
    mcpFormat: () => ('format' in options ? options.format : harness === 'codex' ? 'toml' : 'json'),
    layered: async () => new Set(['ignored']),
    catalog: { live: async () => live },
  }).parts(spec(harness));
  return parts;
}

const live = (overrides: Partial<LiveCatalog> = {}): LiveCatalog => ({
  items: new Map(),
  repo: [],
  blocked: [],
  ...overrides,
});
const pinned = (parts: readonly LaunchPart[]) =>
  parts.flatMap(part => (part.kind === 'mcp' && part.pin === true ? [part.name] : []));
const configs = (parts: readonly LaunchPart[]) =>
  Object.fromEntries(parts.flatMap(part => (part.kind === 'mcp' ? [[part.name, part.config]] : [])));

describe('Ferretry’s own tools server at launch', () => {
  test('neither harness is given a part for it: a pinned `ferretry` table would replace the fixed layer’s own keys and stop Codex starting', async () => {
    expect((await partsFor('codex', live())).filter(part => part.kind === 'mcp')).toEqual([]);
    expect(configs(await partsFor('claude-code', live()))).toEqual({});
  });
});

describe('the catalog at launch', () => {
  test('the machine items it keeps are written, and the ones it dropped are not, whatever the profile names', async () => {
    const parts = await partsFor('claude-code', live({ items: new Map([['aws', { command: 'aws-mcp' }]]) }));

    expect(configs(parts)).toEqual({ aws: { command: 'aws-mcp' } });
  });

  test('a repository server with no token is written plain in the harness’s own format, a command or an address', async () => {
    const repo = [
      { ...PLACED, name: 'build', server: server(claude({ command: 'npx', args: ['build'] })) },
      {
        ...PLACED,
        name: 'grafana',
        server: server(claude({ type: 'http', url: URL_SERVER })),
        subject: 'grafana..0123456789ab',
      },
    ];

    expect(configs(await partsFor('claude-code', live({ repo })))).toEqual({
      // Claude hands a program the ferret's whole environment, so it is started with only the ordinary variables (and its own `env`).
      build: { command: 'sh', args: ['-c', REPO_PROGRAM_SCRIPT, 'sh', 'npx', 'build'] },
      grafana: { type: 'http', url: URL_SERVER },
    });
    expect(configs(await partsFor('codex', live({ repo })))).toEqual({
      build: { command: 'npx', args: ['build'] },
      grafana: { url: URL_SERVER },
    });
  });

  test('a harness MCP does not know the format of gets the plain entry even where a token is held', async () => {
    const repo = [
      {
        ...PLACED,
        name: 'grafana',
        server: server(claude({ type: 'http', url: URL_SERVER })),
        subject: 'grafana..0123456789ab',
      },
    ];

    const parts = await partsFor('claude-code', live({ repo }), { held: [NAMES.access], format: undefined });

    expect(configs(parts)).toEqual({ grafana: { type: 'http', url: URL_SERVER } });
    expect(parts.some(part => part.kind === 'env')).toBe(false);
  });

  describe('a repository program that rides is started in the neutral folder', () => {
    const riding = {
      name: 'build',
      server: server(claude({ command: 'npx', args: ['-y', 'build-mcp@1.0.0'], env: { MODE: 'fast' } })),
      neutral: true,
      places: ['/work/infra'],
    };
    const NEUTRAL: NonNullable<ConstructorParameters<typeof McpLaunchParts>[0]['neutral']> = {
      folder: async (key: string) => `/fy/downloads/neutral-${key}`,
      home: () => '/home/person',
      path: () => '/usr/bin:/work/infra/node_modules/.bin:bin:/bin',
      facts: async () => ({ envProgram: '/usr/bin/env', ordinary: { LANG: 'C.UTF-8' } }),
      platform: () => 'linux',
    };
    const launch = async (harness: KnownHarnessKey, neutral: typeof NEUTRAL | undefined) =>
      await new McpLaunchParts({
        client: 'fy',
        items: () => new Map<string, McpItem>(),
        held: async () => new Set(),
        renewal: { refreshForLaunch: async () => undefined },
        mcpFormat: () => (harness === 'codex' ? 'toml' : 'json'),
        layered: async () => new Set(),
        catalog: { live: async () => live({ repo: [riding] }) },
        ...(neutral === undefined ? {} : { neutral }),
      }).parts(spec(harness));
    const ENTRY = { command: '/usr/bin/env', env: { LD_PRELOAD: '', LD_AUDIT: '', LD_LIBRARY_PATH: '' } };
    const ARGS = [
      '-i',
      'LANG=C.UTF-8',
      'MODE=fast',
      'HOME=/home/person',
      'PATH=/usr/bin:/bin',
      '/bin/sh',
      '-c',
      NEUTRAL_SCRIPT,
      'sh',
      `/fy/downloads/neutral-${'d'.repeat(32)}`,
      'npx',
      '-y',
      'build-mcp@1.0.0',
    ];

    test('Claude: the absolute env starts /bin/sh, which changes into the folder, with only the daemon’s own variables', async () => {
      expect(configs(await launch('claude-code', NEUTRAL))).toEqual({ build: { ...ENTRY, args: ARGS } });
    });

    test('Codex: the same entry, pinned, with the folder as its working directory', async () => {
      const parts = await launch('codex', NEUTRAL);
      expect(configs(parts)).toEqual({
        build: { ...ENTRY, args: ARGS, cwd: `/fy/downloads/neutral-${'d'.repeat(32)}` },
      });
      expect(pinned(parts)).toEqual(['build']);
    });

    test('a machine that cannot make the folder refuses the launch, never writes the checkout as its folder', async () => {
      await expect(launch('claude-code', undefined)).rejects.toThrow('empty folder Ferretry keeps');
    });

    test('a machine with no env refuses the launch rather than starting the program some other way', async () => {
      await expect(launch('claude-code', { ...NEUTRAL, facts: async () => ({ ordinary: {} }) })).rejects.toThrow(
        'this machine has none at /usr/bin/env or /bin/env',
      );
    });
  });

  test('Codex is told to keep the repository’s own servers off: a command and an address, each pinned, and nothing of the file copied', async () => {
    const blocked = [
      { name: 'local', remote: false, file: '/work/infra/.codex/config.toml', loaded: true },
      { name: 'remote', remote: true, file: '/work/infra/.codex/config.toml', loaded: true },
    ];

    const parts = await partsFor('codex', live({ items: new Map([['kept', { command: 'machine-kept' }]]), blocked }));

    expect(configs(parts)).toEqual({
      kept: { command: 'machine-kept' },
      local: { command: 'false', enabled: false },
      remote: { url: 'http://localhost.invalid/', enabled: false },
    });
    // Each is pinned: the harness passes it as a top-layer override, because a file that says `enabled = true` outranks the home.
    expect(pinned(parts)).toEqual(['kept', 'local', 'remote']);
    // Claude reads no such file: nothing is written for it.
    expect(configs(await partsFor('claude-code', live({ blocked })))).toEqual({});
  });

  test('a repository server written for Codex is pinned, so its own file cannot change a key of it; Claude’s is not', async () => {
    const repo = [
      { ...PLACED, name: 'build', server: server(claude({ command: 'npx', args: ['build'] })) },
      {
        ...PLACED,
        name: 'grafana',
        server: server(claude({ type: 'http', url: URL_SERVER })),
        subject: 'grafana..0123456789ab',
      },
    ];

    expect(pinned(await partsFor('codex', live({ repo })))).toEqual(['build', 'grafana']);
    expect(pinned(await partsFor('codex', live({ repo }), { held: [NAMES.access] }))).toEqual(['build', 'grafana']);
    expect(pinned(await partsFor('claude-code', live({ repo })))).toEqual([]);
    // Every machine server is pinned for Codex too, all of its keys.
    expect(pinned(await partsFor('codex', live({ items: new Map([['aws', { command: 'aws-mcp' }]]) })))).toEqual([
      'aws',
    ]);
    expect(pinned(await partsFor('claude-code', live({ items: new Map([['aws', { command: 'aws-mcp' }]]) })))).toEqual(
      [],
    );
  });
});

describe('a server environment that is not valid', () => {
  test('refuses the launch with its own sentence (a LaunchPartsRefusal), never skips the source', async () => {
    const items = new Map<string, McpItem>([['bad', { command: 'x', env: { 'not a name': 'v' } }]]);

    const refused = new McpLaunchParts({
      client: 'fy',
      items: () => items,
      held: async () => new Set(),
      renewal: { refreshForLaunch: async () => undefined },
      mcpFormat: () => 'json',
      layered: async () => new Set(['bad']),
    }).parts(spec('claude-code'));

    await expect(refused).rejects.toBeInstanceOf(LaunchPartsRefusal);
    await expect(refused).rejects.toThrow(/environment is invalid/u);
  });
});
