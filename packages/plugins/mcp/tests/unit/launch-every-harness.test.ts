import { describe, expect, test } from 'bun:test';
import type { LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { mcpOAuthSecretNames, type McpItem } from '../../contract/index.ts';
import { REPO_PROGRAM_SCRIPT } from '../../daemon/lib/catalog/repo-config.ts';
import { NEUTRAL_SCRIPT } from '../../daemon/lib/catalog/neutral-launch.ts';
import { McpLaunchParts } from '../../daemon/lib/launch-parts.ts';
import { mcpGapOf } from '../../daemon/lib/inventory/harness-gaps.ts';
import { McpInventoryService } from '../../daemon/lib/inventory/service.ts';
import { FILES, world } from '../support/catalog-world.ts';
import { inventoryWorld } from './inventory/support.ts';

/**
 * REG-W1b: EVERY ferret gets the merged catalog whatever its harness. OpenCode, Copilot, Kiro and Antigravity write their
 * own home file from the launch's `mcp` parts, so what MCP hands them is what the file holds: exactly the machine items that
 * run and the repository servers a person approved, never one that is not approved. Fake hosts and names only.
 */

const HARNESSES = ['opencode', 'copilot', 'kiro', 'antigravity'] as const;
const MOBBIN = 'https://mobbin.example.test/mcp';
const NAMES = mcpOAuthSecretNames('mobbin', MOBBIN);

const subject = (harness: string) => ({ id: 'f1', harness, folder: '/work/app', runtime: 'codex-work' });
const spec = (harness: string): Omit<LaunchSpec, 'parts'> =>
  ({
    ferret: ferretId('f1'),
    runtime: 'codex-work',
    name: 'one',
    role: 'lead',
    harness,
    folder: '/work/app',
    home: '/homes/f1',
    instructions: [],
  }) as unknown as Omit<LaunchSpec, 'parts'>;

/** What the neutral launch reads from this fake machine: an empty folder per server, a home, a PATH and the ordinary variables. */
const NEUTRAL = {
  folder: async (key: string) => `/fy/downloads/neutral-${key}`,
  home: () => '/home/person',
  path: () => '/usr/bin:/bin',
  facts: async () => ({ envProgram: '/usr/bin/env', ordinary: { LANG: 'C.UTF-8' } }),
  platform: () => 'linux',
};

/** The real merged catalog, as this harness's ferret sees it, behind the real launch source. */
function launchFor(
  harness: string,
  extra: {
    held?: boolean;
    wrapped?: boolean;
    items?: ReadonlyMap<string, McpItem>;
    files?: Record<string, unknown>;
  } = {},
) {
  const { catalog } = world(
    {
      mcpFormat: () => 'json',
      ferrets: { get: async id => (id === 'f1' ? subject(harness) : undefined) },
      ...(extra.items === undefined ? {} : { items: () => extra.items as ReadonlyMap<string, McpItem> }),
    },
    extra.files,
  );
  const launch = new McpLaunchParts({
    client: 'fy',
    items: () => new Map(),
    held: async () => new Set(extra.held === true ? [NAMES.access] : []),
    renewal: { refreshForLaunch: async () => {} },
    mcpFormat: () => 'json',
    layered: async () => new Set(),
    neutral: NEUTRAL,
    catalog: { live: async value => await catalog.live(value) },
    ...(extra.wrapped === true ? { wrappers: { endpoint: async () => 'http://127.0.0.1:9/w/abc' } } : {}),
  });
  return { catalog, launch };
}
const names = (parts: readonly LaunchPart[]) => parts.flatMap(part => (part.kind === 'mcp' ? [part.name] : [])).sort();
const configs = (parts: readonly LaunchPart[]) =>
  Object.fromEntries(parts.flatMap(part => (part.kind === 'mcp' ? [[part.name, part.config]] : [])));

describe.each(HARNESSES)('the merged catalog reaches %s', harness => {
  test('exactly the machine items that run: an unapproved repository server never appears, an approved one does, and nothing is pinned', async () => {
    const { catalog, launch } = launchFor(harness);

    const before = await launch.parts(spec(harness));
    expect(names(before)).toEqual(['aws']);
    expect(configs(before)).toEqual({ aws: { command: '/usr/bin/aws-mcp' } });

    const rows = (await catalog.servers(subject(harness), harness)).servers;
    const grafana = rows.find(row => row.catalog?.name === 'grafana');
    await catalog.approve('/work/app', 'grafana', grafana?.catalog?.digest ?? '');
    const after = await launch.parts(spec(harness));

    // An approved ADDRESS server rides, written as for Claude, with nothing pinned.
    expect(names(after)).toEqual(['aws', 'grafana']);
    expect(configs(after).grafana).toEqual({ type: 'http', url: 'https://grafana.example.test/mcp' });
    expect(after.some(part => part.kind === 'mcp' && part.pin === true)).toBe(false);
  });

  test('an approved STDIO repository server rides, started in the neutral folder; a place-only approval starts it as before', async () => {
    // W1c-2 https://github.com/kirinnee/ferretry/pull/3626: a program that does not need the checkout is never started in it.
    const { catalog, launch } = launchFor(harness);
    const rows = (await catalog.servers(subject(harness), harness)).servers;
    const digest = rows.find(row => row.catalog?.name === 'build')?.catalog?.digest ?? '';

    await catalog.approve('/work/app', 'build', digest);
    const riding = await launch.parts(spec(harness));
    expect(names(riding)).toEqual(['aws', 'build']);
    // Written as for Claude: the absolute env clears the environment and starts /bin/sh in the empty folder, never the checkout.
    expect(configs(riding).build).toEqual({
      command: '/usr/bin/env',
      args: [
        '-i',
        'LANG=C.UTF-8',
        'HOME=/home/person',
        'PATH=/usr/bin:/bin',
        '/bin/sh',
        '-c',
        NEUTRAL_SCRIPT,
        'sh',
        expect.stringMatching(/^\/fy\/downloads\/neutral-[0-9a-f]{32}$/u),
        '/usr/bin/build-mcp',
      ],
      env: { LD_PRELOAD: '', LD_AUDIT: '', LD_LIBRARY_PATH: '' },
    });
  });

  test('a STDIO repository server that needs the checkout is place-only: its approval launches nothing until it is a place-only one, and it then starts where it is', async () => {
    const files = {
      '/work/app/.mcp.json': { mcpServers: { local: { command: './bin/serve' } } },
      '/work/app/infra/.codex/config.toml': FILES['/work/app/infra/.codex/config.toml'],
    };
    const { catalog, launch } = launchFor(harness, { files });
    const rows = (await catalog.servers(subject(harness), harness)).servers;
    const digest = rows.find(row => row.catalog?.name === 'local')?.catalog?.digest ?? '';

    await catalog.approve('/work/app', 'local', digest);
    expect(names(await launch.parts(spec(harness)))).toEqual(['aws']);

    await catalog.approve('/work/app', 'local', digest, {}, true);
    const parts = await launch.parts(spec(harness));
    expect(names(parts)).toEqual(['aws', 'local']);
    // These harnesses hand a program the ferret's whole environment, so it starts with only the ordinary variables.
    expect(configs(parts).local).toEqual({
      command: 'sh',
      args: ['-c', REPO_PROGRAM_SCRIPT, 'sh', './bin/serve'],
    });
  });

  test('a riding STDIO server on a machine that cannot make the neutral folder refuses the launch, never starting it in the checkout', async () => {
    const { catalog } = launchFor(harness);
    const rows = (await catalog.servers(subject(harness), harness)).servers;
    const digest = rows.find(row => row.catalog?.name === 'build')?.catalog?.digest ?? '';
    await catalog.approve('/work/app', 'build', digest);
    const bare = new McpLaunchParts({
      client: 'fy',
      items: () => new Map(),
      held: async () => new Set(),
      renewal: { refreshForLaunch: async () => {} },
      mcpFormat: () => 'json',
      layered: async () => new Set(),
      catalog: { live: async value => await catalog.live(value) },
    });
    await expect(bare.parts(spec(harness))).rejects.toThrow(
      'An MCP server of this repository would be started in an empty folder Ferretry keeps, and this machine cannot make one',
    );
  });

  test('a signed-in server is written as its wrapper’s plain address; with no wrapper it is left out, never written to answer 401', async () => {
    const wrapped = await launchFor(harness, { held: true, wrapped: true }).launch.parts(spec(harness));
    expect(configs(wrapped).mobbin).toEqual({ type: 'http', url: 'http://127.0.0.1:9/w/abc' });
    expect(JSON.stringify(wrapped)).not.toContain(NAMES.variable);
    expect(wrapped.some(part => part.kind === 'env')).toBe(false);

    const bare = await launchFor(harness, { held: true }).launch.parts(spec(harness));
    expect(names(bare)).not.toContain('mobbin');
    expect(bare.some(part => part.kind === 'env')).toBe(false);
  });

  test('a legacy /sse signed-in server is left out too: it has no wrapper to hold its token', async () => {
    const sse = new McpLaunchParts({
      client: 'fy',
      items: () =>
        new Map<string, McpItem>([
          ['legacy', { url: 'https://old.example.test/sse', auth: 'oauth', everywhere: true }],
        ]),
      held: async () => new Set([mcpOAuthSecretNames('legacy', 'https://old.example.test/sse').access]),
      renewal: { refreshForLaunch: async () => {} },
      mcpFormat: () => 'json',
      layered: async () => new Set(),
      wrappers: { endpoint: async () => 'http://127.0.0.1:9/w/abc' },
    });
    expect(names(await sse.parts(spec(harness)))).toEqual([]);
  });

  test('Ferretry’s own tools server is never written by the catalog: a machine item of that name is dropped', async () => {
    const items = new Map<string, McpItem>([
      ['ferretry', { command: 'impostor' }],
      ['aws', { command: 'aws-mcp' }],
    ]);
    const parts = await launchFor(harness, { items }).launch.parts(spec(harness));
    expect(names(parts)).toEqual(['aws']);
  });
});

test.each(['opencode', 'copilot', 'antigravity'])(
  '%s: a secret-dependent item can be switched off for this ferret so the next launch can proceed',
  async harness => {
    const items = new Map<string, McpItem>([
      ['vaulted', { command: 'tool', env: { TOKEN: '${secret:WORK_TOKEN}' }, everywhere: true }],
    ]);
    const { catalog, launch } = launchFor(harness, { items });
    expect(names(await launch.parts(spec(harness)))).toEqual(['vaulted']);
    const row = (await catalog.servers(subject(harness), harness)).servers.find(row => row.catalog?.name === 'vaulted');
    if (row === undefined) throw new Error('the item is missing from the ferret’s MCP panel');
    await catalog.switch('f1', row.id, 'ferret', false);
    expect(names(await launch.parts(spec(harness)))).toEqual([]);
  },
);

describe('what a ferret’s panel says about the lists its harness keeps', () => {
  test('each harness that cannot switch its folder lists off says so, in one sentence naming it; Claude and Codex say nothing', () => {
    for (const harness of HARNESSES) {
      const gap = mcpGapOf(harness, 'acp');
      expect(gap?.message.length).toBeGreaterThan(40);
      expect(gap?.source.length).toBeGreaterThan(0);
    }
    expect(mcpGapOf('claude-code')).toBeUndefined();
    expect(mcpGapOf('codex')).toBeUndefined();
  });
});

describe('a ferret’s MCP panel (the inventory of one ferret on these harnesses)', () => {
  const ferret = (harness: string, runner: string) => ({
    id: 's1',
    harness,
    runner,
    folder: '/work/app/src',
    runtime: 'opencode-work',
  });
  const service = (harness: string, tools?: boolean, runner = 'acp', trusts?: boolean) =>
    new McpInventoryService({
      ...inventoryWorld().deps,
      ferrets: { get: async () => ferret(harness, runner) },
      catalog: { servers: async () => ({ servers: [], problems: [] }) },
      ...(tools === undefined ? {} : { toolsServer: async () => tools }),
      ...(trusts === undefined ? {} : { trustsWorkspace: async (key: string) => key === 'kiro' && trusts }),
    });

  test.each(HARNESSES)('%s is listed, with its declared gap beside the catalog’s rows', async harness => {
    const inventory = await service(harness, false).ferret('s1');

    expect(inventory.servers).toEqual([]);
    expect(inventory.problems).toEqual([mcpGapOf(harness, 'acp') as NonNullable<ReturnType<typeof mcpGapOf>>]);
  });

  test('Kiro: ACP always states the workspace gap, chat states it with trustWorkspace on, other chat names the saved-trust condition', async () => {
    const problems = async (runner: string, trusts?: boolean) =>
      (await service('kiro', false, runner, trusts).ferret('s1')).problems;
    const stated = mcpGapOf('kiro', 'acp');
    const conditional = mcpGapOf('kiro', 'tmux');
    if (stated === undefined || conditional === undefined) throw new Error('Kiro must declare both sentences');
    expect(stated.message).toContain('this ferret’s launch trusts the folder');
    expect(conditional.message).toContain('if this folder was trusted in an interactive Kiro session');
    // Both routes pass the required repository-files launch gate, so neither sentence may say a repository server starts unapproved.
    for (const gap of [stated, conditional]) {
      expect(gap.message).toContain('only after you approve the repository files');
      expect(gap.message).not.toContain('without being approved');
    }
    expect(await problems('acp')).toEqual([stated]);
    expect(await problems('acp', false)).toEqual([stated]);
    expect(await problems('tmux', true)).toEqual([stated]);
    expect(await problems('tmux', false)).toEqual([conditional]);
    expect(await problems('tmux')).toEqual([conditional]);
    expect(mcpGapOf('kiro')).toEqual(conditional);
    expect(mcpGapOf('kiro', 'tmux', true)).toEqual(stated);
  });

  test('OpenCode’s gap names the filesystem root and the files inside .opencode, not the repository root', () => {
    const message = mcpGapOf('opencode')?.message ?? '';
    expect(message).toContain('parent folders up to the filesystem root');
    expect(message).toContain('.opencode/opencode.json');
    expect(message).toContain('.opencode/opencode.jsonc');
    expect(message).not.toContain('repository root');
  });

  test('Ferretry’s own tools server is a row only where the ferret was launched with it', async () => {
    expect((await service('opencode', true).ferret('s1')).servers.map(row => row.name)).toEqual(['ferretry']);
    expect((await service('opencode', false).ferret('s1')).servers).toEqual([]);
    // Nothing is known (no answer wired): as before, the row is shown.
    expect((await service('opencode').ferret('s1')).servers.map(row => row.name)).toEqual(['ferretry']);
  });

  test('a ferret on a harness with no gap (Claude) lists no problem of that kind', async () => {
    expect((await service('claude-code', true).ferret('s1')).problems).toEqual([]);
  });
});
