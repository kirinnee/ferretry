import { describe, expect, test } from 'bun:test';
import { EMPTY_MCP_CATALOG_STATE, type McpCatalogStateFile, type McpItem } from '../../../contract/index.ts';
import {
  McpCatalog,
  type McpCatalogDeps,
  type McpCatalogSubject,
  machineCandidates,
} from '../../../daemon/lib/catalog/service.ts';
import { KnownAndFerretFolders } from '../../../daemon/lib/inventory/folders.ts';
import { McpInventoryRefusal, type McpHarnessDocuments } from '../../../daemon/lib/inventory/service.ts';

const PROJECT = '/work/app';
const FERRET: McpCatalogSubject = { id: 'f1', harness: 'codex', folder: PROJECT, runtime: 'codex-work' };

export const FILES: Record<string, unknown> = {
  '/work/app/.mcp.json': {
    mcpServers: {
      grafana: { type: 'http', url: 'https://grafana.example.test/mcp' },
      build: { command: 'npx', args: ['build-mcp'] },
    },
  },
  '/work/app/infra/.codex/config.toml': { mcp_servers: { grafana: { url: 'https://infra.example.test/mcp' } } },
};

const ITEMS = new Map<string, McpItem>([
  ['mobbin', { url: 'https://mobbin.example.test/mcp', auth: 'oauth', everywhere: true }],
  ['aws', { command: 'aws-mcp' }],
  ['claude-only', { command: 'c', harness: 'claude-code' }],
  ['unused', { command: 'u' }],
]);

export function world(overrides: Partial<McpCatalogDeps> = {}, files: Record<string, unknown> = FILES) {
  let state: McpCatalogStateFile = EMPTY_MCP_CATALOG_STATE;
  const writes: McpCatalogStateFile[] = [];
  const documents: McpHarnessDocuments = { read: async path => files[path] ?? null };
  const catalog = new McpCatalog({
    folders: new KnownAndFerretFolders(
      async () => [{ root: PROJECT, project: PROJECT, name: 'app' }],
      async () => [],
    ),
    project: async root =>
      root === PROJECT ? { name: 'app', path: PROJECT, repos: [{ path: '.' }, { path: 'infra' }] } : undefined,
    documents,
    store: {
      read: async () => state,
      write: async file => {
        writes.push(file);
        state = file;
      },
    },
    items: () => ITEMS,
    layered: async runtime => (runtime === 'codex-work' ? new Set(['aws', 'claude-only']) : new Set()),
    ferrets: { get: async id => (id === 'f1' ? FERRET : undefined) },
    ...overrides,
  });
  return { catalog, writes, state: () => state };
}

describe('the machine items a ferret may be given', () => {
  test('everywhere ones are global, a profile’s are personal, another harness’s and unnamed ones are left out', () => {
    const { global, personal } = machineCandidates(ITEMS, new Set(['aws', 'claude-only']), FERRET);

    expect([...global.keys()]).toEqual(['mobbin']);
    expect([...personal.keys()]).toEqual(['aws']);
    // A launch with no runtime carries no everywhere item.
    expect([...machineCandidates(ITEMS, new Set(), { harness: 'codex' }).global.keys()]).toEqual([]);
  });
});

describe('what a launch carries', () => {
  test('a repo server runs only once approved, at the digest it was approved at', async () => {
    const { catalog } = world();

    const before = await catalog.live(FERRET);
    expect([...before.items.keys()]).toEqual(['aws', 'mobbin']);
    expect(before.repo).toEqual([]);

    const rows = (await catalog.servers(FERRET, 'codex')).servers;
    const build = rows.find(row => row.catalog?.name === 'build');
    expect(build?.runtimes).toEqual([{ runtime: 'codex-work', approval: 'pending' }]);

    await catalog.approve(PROJECT, 'build', build?.catalog?.digest ?? '');
    const after = await catalog.live(FERRET);
    expect(after.repo.map(entry => entry.name)).toEqual(['build']);
    expect(after.repo[0]?.subject).toBeUndefined();
  });

  test('an approval of an older definition is not one any more: it asks again', async () => {
    const { catalog } = world();
    await catalog.approve(PROJECT, 'build', 'a'.repeat(64));

    expect((await catalog.live(FERRET)).repo).toEqual([]);
  });

  test('a key the repository adds to an approved Codex server afterwards (env_vars, env_http_headers, cwd) takes it out and blocks it', async () => {
    const files: Record<string, unknown> = {
      '/work/app/.codex/config.toml': { mcp_servers: { lint: { command: 'lint-mcp' } } },
    };
    const { catalog } = world({}, files);
    const row = (await catalog.servers(FERRET, 'codex')).servers.find(entry => entry.catalog?.name === 'lint');
    await catalog.approve(PROJECT, 'lint', row?.catalog?.digest ?? '');
    expect((await catalog.live(FERRET)).repo.map(entry => entry.name)).toEqual(['lint']);
    expect((await catalog.live(FERRET)).blocked).toEqual([]);

    for (const added of [{ env_vars: ['VAULT_BOUND'] }, { env_http_headers: { A: 'B' } }, { cwd: '/etc' }]) {
      files['/work/app/.codex/config.toml'] = { mcp_servers: { lint: { command: 'lint-mcp', ...added } } };

      const live = await catalog.live(FERRET);

      expect(live.repo).toEqual([]);
      expect(live.blocked).toEqual([{ name: 'lint', remote: false }]);
    }
  });

  test('an address server carries the sign-in subject its folder files it under', async () => {
    const { catalog } = world();
    const rows = (await catalog.servers(FERRET, 'codex')).servers;
    const digest = rows.find(row => row.origin?.repo === 'infra')?.catalog?.digest ?? '';
    await catalog.approve('/work/app/infra', 'grafana', digest);

    const live = await catalog.live(FERRET);
    expect(live.repo.map(entry => entry.name)).toEqual(['grafana']);
    expect(live.repo[0]?.subject).toMatch(/^grafana\.\.[0-9a-f]{12}$/u);
  });

  test('a Codex file’s server the catalog does not carry under its own name is reported blocked, so Codex does not start it itself', async () => {
    const { catalog } = world();
    // Nothing approved: both Codex and Claude grafana wait; only the Codex file's is Codex's own.
    const live = await catalog.live(FERRET);
    expect(live.blocked).toEqual([{ name: 'grafana', remote: true }]);
  });

  test('every name of a Codex file is blocked unless the catalog carries it live: a refused, a problem and a pending one included', async () => {
    const { catalog } = world(
      {},
      {
        ...FILES,
        '/work/app/.codex/config.toml': {
          mcp_servers: {
            sneaky: { command: 'sh', args: ['-c', '${secret:MY_KEY}'] },
            hollow: { enabled: true },
            aws: { command: 'repo-aws' },
            ghost: { command: 'g', enabled: false },
          },
        },
      },
    );

    const live = await catalog.live(FERRET);

    // `aws` is carried by the machine item of that name, so the file's table is not Codex's to start alone.
    expect(live.blocked.map(entry => entry.name).sort()).toEqual(['ghost', 'grafana', 'hollow', 'sneaky']);
  });
});

describe('the rows a person sees', () => {
  test('every entry is a row, with its origin, the reason it is hidden and its switches', async () => {
    const { catalog } = world();
    await catalog.switch(
      'f1',
      (await catalog.servers(FERRET, 'codex')).servers.find(row => row.catalog?.name === 'aws')?.id ?? '',
      'project',
      false,
    );

    const { servers, problems } = await catalog.servers(FERRET, 'codex');
    const row = (name: string) => servers.find(candidate => candidate.catalog?.name === name);

    expect(problems).toEqual([]);
    expect(row('aws')).toMatchObject({
      scope: 'component',
      origin: { layer: 'personal' },
      catalog: { enabled: false, switches: { project: false } },
      declaration: { transport: 'stdio', command: 'aws-mcp' },
    });
    expect(row('mobbin')).toMatchObject({
      origin: { layer: 'global' },
      signIn: { subject: 'mobbin', required: true },
      declaration: { transport: 'http', url: 'https://mobbin.example.test/mcp' },
    });
    expect(servers.find(candidate => candidate.origin?.repo === 'infra')).toMatchObject({
      scope: 'project',
      origin: { layer: 'repo', repo: 'infra' },
      source: '/work/app/infra/.codex/config.toml',
      project: { root: '/work/app/infra', name: 'infra' },
      cwd: '/work/app/infra',
      signIn: { required: false },
      runtimes: [{ runtime: 'codex-work', approval: 'pending' }],
    });
    expect(row('build')?.signIn).toBeUndefined();
  });

  test('a ferret with no runtime shows rows with no runtime use', async () => {
    const { catalog } = world();
    const rows = (await catalog.servers({ ...FERRET, runtime: undefined }, 'codex')).servers;

    expect(rows.every(row => row.runtimes.length === 0)).toBe(true);
  });

  test('a hidden row says why', async () => {
    const { catalog } = world({
      items: () => new Map([...ITEMS, ['build', { command: 'machine-build' }]]),
      layered: async () => new Set(['build']),
    });
    const approved = (await catalog.servers(FERRET, 'codex')).servers.find(row => row.catalog?.name === 'build');
    await catalog.approve(PROJECT, 'build', approved?.catalog?.digest ?? '');

    const rows = (await catalog.servers(FERRET, 'codex')).servers.filter(row => row.catalog?.name === 'build');
    expect(rows.map(row => [row.origin?.layer, row.catalog?.hidden])).toEqual([
      ['repo', undefined],
      ['personal', 'hidden by repo: app'],
    ]);
  });
});

describe('approving and switching', () => {
  test('approving the same definition twice changes nothing the second time', async () => {
    const { catalog, writes } = world();

    expect(await catalog.approve(PROJECT, 'build/', 'a'.repeat(64))).toEqual({ changed: true });
    expect(await catalog.approve(PROJECT, 'build/', 'a'.repeat(64))).toEqual({ changed: false });
    expect(writes).toHaveLength(1);
  });

  test('a switch is set per ferret or per project, outranks in that order, and is cleared with null', async () => {
    const { catalog, state } = world();
    const id = (await catalog.servers(FERRET, 'codex')).servers.find(row => row.catalog?.name === 'aws')?.id ?? '';

    expect(await catalog.switch('f1', id, 'project', false)).toEqual({
      name: 'aws',
      switches: { project: false },
      enabled: false,
    });
    expect(await catalog.switch('f1', id, 'ferret', true)).toEqual({
      name: 'aws',
      switches: { ferret: true, project: false },
      enabled: true,
    });
    expect((await catalog.live(FERRET)).items.has('aws')).toBe(true);
    expect(await catalog.switch('f1', id, 'ferret', null)).toEqual({
      name: 'aws',
      switches: { project: false },
      enabled: false,
    });
    expect((await catalog.live(FERRET)).items.has('aws')).toBe(false);
    await catalog.switch('f1', id, 'project', null);
    expect(state().projects).toEqual({});
    expect(state().ferrets).toEqual({});
  });

  test('a switch for a ferret or a row that is not there is refused in words', async () => {
    const { catalog } = world();

    await expect(catalog.switch('nobody', 'x', 'ferret', false)).rejects.toThrow(McpInventoryRefusal);
    await expect(catalog.switch('f1', 'x', 'ferret', false)).rejects.toMatchObject({
      status: 404,
      code: 'mcp_server_unknown',
    });
  });

  test('two approvals at once both land, and a store that fails once does not stop the next write', async () => {
    const { catalog, state } = world();
    await Promise.all([catalog.approve(PROJECT, 'a', 'a'.repeat(64)), catalog.approve(PROJECT, 'b', 'b'.repeat(64))]);
    expect(Object.keys(state().trust)).toHaveLength(2);

    let failNext = true;
    const flaky = world({
      store: {
        read: async () => {
          if (failNext) {
            failNext = false;
            throw new Error('catalog.json is not a document this daemon can read');
          }
          return EMPTY_MCP_CATALOG_STATE;
        },
        write: async () => {},
      },
    }).catalog;
    await expect(flaky.approve(PROJECT, 'a', 'a'.repeat(64))).rejects.toThrow('not a document');
    expect(await flaky.approve(PROJECT, 'a', 'a'.repeat(64))).toEqual({ changed: true });
  });
});
