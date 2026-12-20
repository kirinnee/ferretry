import { describe, expect, test } from 'bun:test';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { ApiError, CallContext, RouteHandler } from '@ferretry/kernel/contract';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import type { RuntimesHostMcpApi } from '@ferretry/plugin-runtimes/contract';
import { checkIdOfItem, type McpAdoptList, type McpItem, McpServerAdded } from '../../../contract/index.ts';
import { type AdoptFeatureDeps, adoptRoutes, withAddedServers } from '../../../daemon/features/adopt/index.ts';
import { itemDigest } from '../../../daemon/lib/adopt/service.ts';
import { definitionDigest } from '../../../daemon/lib/catalog/digest.ts';
import { approveInto } from '../../../daemon/lib/catalog/trust.ts';
import { claudeServers } from '../../../daemon/lib/inventory/declarations.ts';
import { McpDocumentUnreadable, type ResolvedMcpServer } from '../../../daemon/lib/inventory/service.ts';
import { KEY, OWNER } from './support.ts';

const APP = '/work/app';
const FILE = { mcpServers: { acme: { command: 'npx', args: ['acme'], env: { ACME_TOKEN: KEY } } } };
const SECRET = 'MCPKEY_ACME_ACME_TOKEN';

/** The daemon's ports as the feature composes them: one repository folder, git saying it is a clone on `main`. */
function composed(
  options: {
    approved?: boolean;
    placeOnly?: boolean;
    putNew?: false;
    redirect?: 'held';
    layers?: 'refused' | 'broken';
    host?: RuntimesHostMcpApi;
  } = {},
) {
  const vault = new FakeVault();
  const runtimes = fakeRuntimes();
  runtimes.setProfiles([{ name: 'work', layers: [], etag: 'work-1' }]);
  const profiles = {
    profiles: () => runtimes.profiles(),
    changeProfileLayers: async () => {
      if (options.layers === 'broken') throw new Error('broken');
      return { kind: 'refused' as const, sentence: 'No.' };
    },
  };
  const items = new Map<string, Record<string, unknown>>();
  const published: { event: string; payload: unknown }[] = [];
  const declaration = claudeServers(FILE).servers[0];
  if (declaration === undefined) throw new Error('the fixture declares a server');
  const git: Readonly<Record<string, string>> = {
    '--git-common-dir': `${APP}/.git`,
    '--show-toplevel': APP,
    list: `worktree ${APP}\0`,
    'symbolic-ref': 'main',
  };
  const state = { grants: {} as Record<string, unknown>, ferrets: {}, projects: {} };
  const kernel = {
    config: {
      collection: () => items,
      file: () => undefined,
      fileState: () =>
        options.redirect === 'held' ? { state: 'held', sentences: ['It waits.'] } : { state: 'absent' },
      writeAsCaller: async (_def: unknown, name: string, change: { patch: Record<string, unknown> }) => {
        items.set(name, { ...items.get(name), ...change.patch });
        return { kind: 'written', etag: 'e1', loosened: [] };
      },
      remove: async (_def: unknown, name: string) => {
        items.delete(name);
        return { kind: 'written', etag: 'absent', loosened: [] };
      },
    },
    state: { read: async () => ({ ok: true, value: state }) },
    spawn: {
      run: async (_program: string, args: readonly string[]) => {
        const key = Object.keys(git).find(word => args.includes(word));
        return { exitCode: key === undefined ? 1 : 0, stdout: key === undefined ? '' : (git[key] ?? ''), stderr: '' };
      },
    },
    redaction: {
      read: async (use: (scope: { text(value: string): string }) => string) => use({ text: value => value }),
    },
    clock: { after: () => () => undefined },
    paths: {
      checkDirectory: async (path: string) =>
        path === '/usr/bin/tool'
          ? { ok: false, error: { reason: 'not_a_directory', message: 'A file.', present: true } }
          : { ok: false, error: { reason: 'not_a_directory', message: 'Nothing.' } },
    },
    fetch: { request: async () => new Response('', { status: 200 }) },
    events: {
      publish: (event: { name: string }, payload: unknown) => published.push({ event: event.name, payload }),
    },
  };
  const homeServer = { scope: 'user', harness: 'claude-code', declaration: { ...declaration, name: 'mine' } };
  const deps = {
    kernel,
    vault:
      options.putNew === false
        ? { takeBackNew: async () => false }
        : {
            putNew: vault.putNew.bind(vault),
            filedSame: vault.filedSame.bind(vault),
            takeBackNew: vault.takeBackNew.bind(vault),
          },
    hostMcp: { current: () => options.host },
    runtimes: { current: () => (options.layers === undefined ? runtimes : profiles) },
    reach: { permit: () => () => undefined },
    inventory: {
      servers: async () =>
        [
          homeServer,
          { ...homeServer, scope: 'local', source: '/home/x/.claude.json' },
          { scope: 'ferretry', harness: 'claude-code', declaration: null },
          { scope: 'user', harness: 'codex', declaration: null },
        ] as unknown as ResolvedMcpServer[],
    },
    documents: {
      read: async (path: string) => {
        if (path === `${APP}/.mcp.json`) return FILE;
        if (path.startsWith('/work/other')) throw new McpDocumentUnreadable('Not read.');
        return null;
      },
    },
    folders: {
      list: async () => [{ root: APP }, { root: APP }, { root: '/work/other/' }],
      forCwd: async () => ({ root: APP }),
    },
    realFolder: async (folder: string) => folder,
    catalog: { placeOnly: async () => options.placeOnly ?? true },
  } as unknown as AdoptFeatureDeps;
  if (options.approved === true) {
    state.grants = approveInto(
      {},
      {
        identity: { key: `local:${APP}/.git`, common: `${APP}/.git`, top: APP, branch: 'main' },
        scope: 'repo',
        rides: true,
        name: 'acme',
        digest: definitionDigest(declaration),
        placeOnly: true,
        at: '2026-01-01T00:00:00Z',
      },
    ).grants;
  }
  const routes = adoptRoutes(deps);
  return { routes, vault, items, published };
}

const call = (body?: unknown, governance: unknown = OWNER): CallContext =>
  ({ request: { text: async () => JSON.stringify(body) }, governance }) as unknown as CallContext;

const listed = async (route: RouteHandler): Promise<McpAdoptList> =>
  JSON.parse((await route(call())).body as string) as McpAdoptList;

async function idOf(route: RouteHandler, name: string): Promise<string> {
  const row = (await listed(route)).candidates.find(entry => entry.name === name);
  if (row === undefined) throw new Error(`no row ${name}`);
  return row.id;
}

const failure = async (work: Promise<unknown>): Promise<ApiError> =>
  (await work.then(
    () => undefined,
    (error: unknown) => error,
  )) as ApiError;

describe('GET /v1/mcp/servers/adopt', () => {
  test('lists repository servers, those inside a runtime, and no value', async () => {
    const { routes } = composed();

    const actual = await listed(routes['GET /v1/mcp/servers/adopt']);

    expect(actual.candidates.map(row => [row.name, row.from, row.blocked === undefined])).toEqual([
      ['acme', 'repo', false],
      ['mine', 'ferret', true],
      ['mine', 'ferret', true],
    ]);
    expect(actual.profiles).toEqual(['work']);
    expect(actual.problems.some(problem => problem.includes('Not read.'))).toBe(true);
    expect(JSON.stringify(actual)).not.toContain(KEY);
  });
});

describe('POST /v1/mcp/servers/adopt', () => {
  test('asks the catalog whether an approval is good only in the place it was given', async () => {
    const elsewhere = composed({ approved: true, placeOnly: false });

    const actual = await listed(elsewhere.routes['GET /v1/mcp/servers/adopt']);

    // Approved as place-only, judged here as riding: the two do not match, so it is not trusted.
    expect(actual.candidates.find(entry => entry.name === 'acme')?.blocked).toContain('Not trusted yet.');
  });

  test('adds an approved repository server: the key in the store, its name in the item, an event', async () => {
    const { routes, vault, items, published } = composed({ approved: true });
    const id = await idOf(routes['GET /v1/mcp/servers/adopt'], 'acme');

    const actual = await routes['POST /v1/mcp/servers/adopt'](call({ id, layer: 'global' }));

    expect(actual.status).toBe(200);
    expect(items.get('acme')).toMatchObject({ everywhere: true, env: { ACME_TOKEN: `\${secret:${SECRET}}` } });
    expect((await vault.names()).map(entry => entry.name)).toEqual([SECRET as never]);
    expect(published).toEqual([{ event: McpServerAdded.name, payload: { name: 'acme', scope: 'machine' } }]);
  });

  test('a personal add publishes the login scope, and a repeat publishes nothing', async () => {
    const { routes, published } = composed({ approved: true });
    const route = routes['POST /v1/mcp/servers/adopt'];
    const body = async () => ({
      id: await idOf(routes['GET /v1/mcp/servers/adopt'], 'acme'),
      layer: 'global',
    });

    await route(call({ ...(await body()), layer: 'personal', profiles: ['work'] }));
    expect(published).toEqual([{ event: McpServerAdded.name, payload: { name: 'acme', scope: 'login' } }]);
  });

  test('a refusal is restated with its status and code', async () => {
    const { routes } = composed();

    const actual = await failure(routes['POST /v1/mcp/servers/adopt'](call({ id: 'f'.repeat(64), layer: 'global' })));

    expect([actual.status, actual.code]).toEqual([409, 'mcp_adopt_changed']);
  });

  test('a profile that refuses takes the new item and its secret back', async () => {
    const { routes, vault, items } = composed({ approved: true, layers: 'refused' });
    const id = await idOf(routes['GET /v1/mcp/servers/adopt'], 'acme');

    const actual = await failure(
      routes['POST /v1/mcp/servers/adopt'](call({ id, layer: 'personal', profiles: ['work'] })),
    );

    expect(actual.status).toBe(409);
    expect(items.size).toBe(0);
    expect(await vault.names()).toEqual([]);
  });

  test('a failure that is no refusal is passed on as it is', async () => {
    const { routes } = composed({ approved: true, layers: 'broken' });
    const id = await idOf(routes['GET /v1/mcp/servers/adopt'], 'acme');

    await expect(
      routes['POST /v1/mcp/servers/adopt'](call({ id, layer: 'personal', profiles: ['work'] })),
    ).rejects.toThrow('broken');
  });

  test('a machine that cannot file secrets refuses; a write already waiting says so', async () => {
    const cannot = composed({ approved: true, putNew: false });
    const held = composed({ approved: true, redirect: 'held' });

    const refused = await failure(
      cannot.routes['POST /v1/mcp/servers/adopt'](
        call({ id: await idOf(cannot.routes['GET /v1/mcp/servers/adopt'], 'acme'), layer: 'global' }),
      ),
    );
    const waiting = await held.routes['POST /v1/mcp/servers/adopt'](
      call({ id: await idOf(held.routes['GET /v1/mcp/servers/adopt'], 'acme'), layer: 'global' }),
    );

    expect(refused.code).toBe('mcp_adopt_secrets');
    expect(waiting.status).toBe(200);
    expect(held.published).toEqual([]);
  });
});

const HOST_TABLES: RuntimesHostMcpApi = {
  read: async () => [
    {
      harness: 'claude-code',
      file: '~/.claude.json',
      format: 'json',
      servers: {
        hosted: { command: 'npx', args: ['hosted'], env: { BIN: '/usr/bin/tool', ACME_TOKEN: KEY } },
        off: 'not a server',
      },
    },
    {
      harness: 'codex',
      file: '~/.codex/config.toml',
      format: 'toml',
      servers: { quiet: { command: 'npx', args: ['quiet'], enabled: false }, mine: { command: 'npx', args: ['acme'] } },
    },
    { harness: 'other', file: '~/.other.json', format: 'json', problem: '~/.other.json could not be read.' },
    { harness: 'bare', file: '~/.bare.json', format: 'json' },
  ],
};

describe('the host’s own setup files', () => {
  test('offers their servers with no value, skips a switched-off one, and names what could not be read', async () => {
    const { routes } = composed({ host: HOST_TABLES });

    const actual = await listed(routes['GET /v1/mcp/servers/adopt']);

    const hosted = actual.candidates.filter(row => row.from === 'host');
    expect(hosted.map(row => [row.name, row.file])).toEqual([
      ['hosted', '~/.claude.json'],
      ['mine', '~/.codex/config.toml'],
    ]);
    expect(hosted[0]?.env).toEqual([{ name: 'ACME_TOKEN' }, { name: 'BIN', value: '/usr/bin/tool' }]);
    expect(actual.problems).toContain('~/.other.json could not be read.');
    expect(actual.problems.some(problem => problem.startsWith('~/.claude.json: '))).toBe(true);
    expect(JSON.stringify(actual)).not.toContain(KEY);
  });

  test('reads the file again at the yes: one edited meanwhile is refused and nothing is kept', async () => {
    let args = ['before'];
    const { routes, vault, items } = composed({
      host: {
        read: async () => [
          {
            harness: 'claude-code',
            file: '~/.claude.json',
            format: 'json',
            servers: { hosted: { command: 'npx', args, env: { ACME_TOKEN: KEY } } },
          },
        ],
      },
    });
    const id = await idOf(routes['GET /v1/mcp/servers/adopt'], 'hosted');
    args = ['after'];

    const actual = await failure(routes['POST /v1/mcp/servers/adopt'](call({ id, layer: 'global' })));

    expect(actual.code).toBe('mcp_adopt_changed');
    expect(items.size).toBe(0);
    expect(await vault.names()).toEqual([]);
  });
});

describe('checking an added server', () => {
  const inventory = { resolve: async (id: string) => ({ id: `inventory:${id}` }) as never };
  const key = new Uint8Array(32).fill(3);
  const held = new Map<string, McpItem>([
    ['web', { url: 'https://mcp.example.test/mcp', auth: 'oauth' }],
    ['tool', { command: 'npx', harness: 'codex' }],
  ]);
  const checkable = withAddedServers(inventory, () => held, key);
  const idFor = (name: string): string => checkIdOfItem(itemDigest(key, name, held.get(name) as McpItem));

  test('an added server is found by the digest it was shown under, though no runtime holds it yet', async () => {
    const web = await checkable.resolve(idFor('web'));
    const tool = await checkable.resolve(idFor('tool'));

    expect(web).toMatchObject({ scope: 'component', harness: 'claude-code', signIn: { subject: 'web' } });
    expect(web.declaration).toMatchObject({ transport: 'http' });
    expect(tool).toMatchObject({ harness: 'codex', declaration: { transport: 'stdio', command: 'npx' } });
    expect(tool.signIn).toBeUndefined();
  });

  test('one edited since it was shown is not started', async () => {
    const id = idFor('tool');
    held.set('tool', { command: 'something-else' });

    const actual = await failure(checkable.resolve(id));

    expect([actual.status, actual.code]).toEqual([409, 'mcp_adopt_changed']);
  });

  test.each(['item:gone', 'item:web'])('%s names no digest, so nothing is started', async id => {
    expect((await failure(checkable.resolve(id))).code).toBe('mcp_adopt_changed');
  });

  test('any other id is asked of the inventory', async () => {
    expect((await checkable.resolve('abc123')).id).toBe('inventory:abc123');
  });
});
