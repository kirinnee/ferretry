import { describe, expect, test } from 'bun:test';
import { EMPTY_MCP_CATALOG_STATE, type McpCatalogStateFile } from '../../../contract/index.ts';
import type { RepoFacts } from '../../../daemon/lib/catalog/repo-identity.ts';
import { McpCatalog, type McpCatalogSubject } from '../../../daemon/lib/catalog/service.ts';
import { KnownAndFerretFolders } from '../../../daemon/lib/inventory/folders.ts';
import { McpInventoryRefusal, type McpHarnessDocuments } from '../../../daemon/lib/inventory/service.ts';
import { FakeOrgs, NOW } from '../../support/trust.ts';

/**
 * Trust scopes through the merged catalog (docs/mcp-scopes.md › Trust scopes): which repository a ferret is in decides
 * whether an approval covers its servers.
 */

/** An address server: the only kind that rides (docs/mcp-scopes.md › Trust scopes › What rides). */
const BUILD = { type: 'http', url: 'https://mcp.example.invalid/build' };
const server = (entry: object = BUILD) => ({ mcpServers: { build: entry } });

/** Five folders: a repository and a worktree of it, a second clone of it, a fork, and a repository of the same organization. */
const FOLDERS: Record<string, RepoFacts> = {
  '/w/app': { common: '/w/app/.git', top: '/w/app', origin: 'git@github.com:Liftoff/app.git', branch: 'main' },
  // Another checkout of the clone, on the same branch name (detached heads and a re-created worktree can).
  '/w/app-wt2': { common: '/w/app/.git', top: '/w/app-wt2', origin: 'git@github.com:Liftoff/app.git', branch: 'main' },
  '/w/other': { common: '/w/other/.git', origin: 'https://github.com/other/thing.git', branch: 'main' },
  '/w/app-wt': { common: '/w/app/.git', origin: 'git@github.com:Liftoff/app.git', branch: 'feature' },
  '/w/app-clone': { common: '/w/app-clone/.git', origin: 'https://github.com/liftoff/app', branch: 'main' },
  '/w/fork': { common: '/w/fork/.git', origin: 'https://github.com/someone/app.git', branch: 'main' },
  '/w/api': { common: '/w/api/.git', origin: 'https://github.com/liftoff/api.git', branch: 'main' },
  '/w/scratch': { common: '/w/scratch/.git', branch: 'main' },
  // A person's home folder with no checkout: git knows nothing of it (see the home folder test below).
  '/home/someone': { common: '/home/someone' },
  '/w/detached': { common: '/w/detached/.git', origin: 'https://github.com/liftoff/detached.git' },
};

const subject = (folder: string): McpCatalogSubject => ({
  id: `f-${folder}`,
  harness: 'claude-code',
  folder,
  runtime: 'rt',
});

function world(files: Record<string, unknown> = {}, orgs = new FakeOrgs()) {
  let state: McpCatalogStateFile = EMPTY_MCP_CATALOG_STATE;
  const documents: McpHarnessDocuments = {
    read: async path =>
      files[path] ??
      (path.endsWith('/.mcp.json') && FOLDERS[path.slice(0, -'/.mcp.json'.length)] !== undefined ? server() : null),
  };
  const catalog = new McpCatalog({
    folders: new KnownAndFerretFolders(
      async () => Object.keys(FOLDERS).map(root => ({ root, project: root })),
      async () => [],
    ),
    project: async () => undefined,
    documents,
    mcpFormat: () => 'json',
    store: {
      read: async () => state,
      write: async file => {
        state = file;
      },
    },
    items: () => new Map(),
    layered: async () => new Set(),
    ferrets: { get: async () => undefined },
    facts: async root => FOLDERS[root] ?? { common: root },
    orgs,
    now: () => NOW,
  });
  const digestOf = async (folder: string) =>
    (await catalog.servers(subject(folder), 'claude-code')).servers.find(row => row.catalog?.name === 'build')?.catalog
      ?.digest ?? '';
  const runs = async (folder: string) => (await catalog.live(subject(folder))).repo.map(entry => entry.name);
  const row = async (folder: string) =>
    (await catalog.servers(subject(folder), 'claude-code')).servers.find(entry => entry.catalog?.name === 'build');
  const approve = async (
    folder: string,
    scope: 'branch' | 'repo' | 'org' | undefined,
    rides = true,
    placeOnly = false,
  ) => await catalog.approve(folder, 'build', await digestOf(folder), { scope, rides }, placeOnly);
  const setState = async (next: McpCatalogStateFile): Promise<void> => {
    state = next;
  };
  return { catalog, orgs, state: () => state, setState, digestOf, runs, row, approve };
}

describe('worktrees and clones of one repository', () => {
  test('a worktree of an approved repository shares the approval, a second clone of the same origin too, a fork does not', async () => {
    const w = world();
    expect(await w.runs('/w/app')).toEqual([]);

    expect(await w.approve('/w/app', 'repo')).toMatchObject({ changed: true, scope: 'repo' });

    expect(await w.runs('/w/app')).toEqual(['build']);
    expect(await w.runs('/w/app-wt')).toEqual(['build']);
    expect(await w.runs('/w/app-clone')).toEqual(['build']);
    expect(await w.runs('/w/fork')).toEqual([]);
    expect(await w.runs('/w/api')).toEqual([]);
    expect((await w.row('/w/fork'))?.runtimes).toEqual([{ runtime: 'rt', approval: 'pending' }]);
  });

  test('a branch approval is for that branch only, in every worktree that is on it', async () => {
    const w = world();
    await w.approve('/w/app', 'branch');

    expect(await w.runs('/w/app')).toEqual(['build']);
    expect(await w.runs('/w/app-clone')).toEqual(['build']);
    expect(await w.runs('/w/app-wt')).toEqual([]);
  });

  test('a folder with no origin is its own repository: nothing else is covered by it, and it is covered by nothing else', async () => {
    const w = world();
    await w.approve('/w/scratch', 'repo');
    expect(await w.runs('/w/scratch')).toEqual(['build']);
    expect(await w.runs('/w/app')).toEqual([]);

    const other = world();
    await other.approve('/w/app', 'repo');
    expect(await other.runs('/w/scratch')).toEqual([]);
  });
});

describe('a person’s own home folder', () => {
  test('its `.mcp.json` stays under the server approval: the home folder rule of the harness files (docs/repo-trust.md) gives it nothing', async () => {
    const w = world();
    expect(await w.runs('/home/someone')).toEqual([]);
    expect((await w.row('/home/someone'))?.runtimes).toEqual([{ runtime: 'rt', approval: 'pending' }]);
    // Approving another repository covers it no more than it covers any other folder with no origin.
    await w.approve('/w/app', 'repo');
    expect(await w.runs('/home/someone')).toEqual([]);
    await w.approve('/home/someone', 'repo');
    expect(await w.runs('/home/someone')).toEqual(['build']);
  });
});

describe('a GitHub organization', () => {
  test('approving at that scope trusts the approved server in every repository of the organization, once it is listed', async () => {
    const w = world();
    expect(await w.approve('/w/app', 'org')).toMatchObject({ changed: true, scope: 'org' });
    expect(w.orgs.effective()).toEqual(['liftoff']);

    expect(await w.runs('/w/api')).toEqual(['build']);
    expect(await w.runs('/w/app-wt')).toEqual(['build']);
    expect(await w.runs('/w/fork')).toEqual([]);
    expect(await w.runs('/w/scratch')).toEqual([]);
  });

  test('an organization whose addition waits for the owner covers nothing until it is confirmed; removing it ends the trust at once', async () => {
    const orgs = new FakeOrgs();
    orgs.holdAdds = true;
    const w = world({}, orgs);

    const held = await w.approve('/w/app', 'org');
    expect(held).toMatchObject({ scope: 'org', orgHeld: true });
    expect(await w.runs('/w/app')).toEqual([]);
    expect(await w.runs('/w/api')).toEqual([]);
    expect((await w.catalog.trust()).items[0]).toMatchObject({ scope: 'org', org: 'waiting' });

    orgs.confirm();
    expect(await w.runs('/w/app')).toEqual(['build']);
    expect(await w.runs('/w/api')).toEqual(['build']);

    await orgs.remove('liftoff');
    expect(await w.runs('/w/api')).toEqual([]);
    expect((await w.catalog.trust()).items[0]).toMatchObject({ scope: 'org', org: 'absent' });
  });

  test('an organization somebody listed by hand covers its repositories but approves no server by itself', async () => {
    const w = world({}, new FakeOrgs(['Liftoff']));
    expect(await w.runs('/w/api')).toEqual([]);
    expect(await w.catalog.trustContext('/w/api')).toMatchObject({ covered: 'org' });

    // The first server approved in it makes the approval, and it then runs in the organization's other repositories.
    expect(await w.approve('/w/api', undefined)).toMatchObject({ scope: 'org', changed: true });
    expect(await w.runs('/w/api')).toEqual(['build']);
    expect(await w.runs('/w/app')).toEqual(['build']);
  });

  test('an organization already listed is not listed twice', async () => {
    const w = world({}, new FakeOrgs(['liftoff']));
    await w.approve('/w/app', 'org');
    expect(w.orgs.effective()).toEqual(['liftoff']);
  });
});

describe('a server that is added or changed', () => {
  const changed = server({ ...BUILD, args: ['--serve', '--other'] });

  test('a changed definition asks again, whether the approval rides or not', async () => {
    for (const rides of [true, false]) {
      const files: Record<string, unknown> = {};
      const w = world(files);
      await w.approve('/w/app', 'repo', rides);
      files['/w/app/.mcp.json'] = changed;

      expect(await w.runs('/w/app')).toEqual([]);
      expect((await w.row('/w/app'))?.runtimes).toEqual([{ runtime: 'rt', approval: 'pending' }]);
    }
  });

  test('an added server asks again, in a repository something already covers, and a rename is no way round it', async () => {
    const files: Record<string, unknown> = {};
    const w = world(files);
    await w.approve('/w/app', 'repo', true);

    files['/w/app/.mcp.json'] = { mcpServers: { build: BUILD, lint: { command: '/usr/bin/lint-mcp' } } };
    expect(await w.runs('/w/app')).toEqual(['build']);
    files['/w/app/.mcp.json'] = { mcpServers: { renamed: BUILD } };
    expect(await w.runs('/w/app')).toEqual([]);

    // Asking again lands in the scope that already covers the repository: no choice is put to the person.
    expect(await w.catalog.trustContext('/w/app')).toMatchObject({ covered: 'repo' });
    const digest = (await w.catalog.servers(subject('/w/app'), 'claude-code')).servers[0]?.catalog?.digest ?? '';
    expect(await w.catalog.approve('/w/app', 'renamed', digest, {})).toMatchObject({ scope: 'repo', changed: true });
    expect(await w.runs('/w/app')).toEqual(['renamed']);
  });

  test('the same approved digest rides to the other branches and worktrees; with riding off it does not', async () => {
    const riding = world();
    await riding.approve('/w/app', 'repo', true);
    expect(await riding.runs('/w/app-wt')).toEqual(['build']);
    expect(await riding.runs('/w/app-clone')).toEqual(['build']);

    const strict = world();
    await strict.approve('/w/app', 'repo', false);
    expect(await strict.runs('/w/app')).toEqual(['build']);
    expect(await strict.runs('/w/app-wt')).toEqual([]);
    expect(await strict.runs('/w/app-clone')).toEqual([]);
    // Elsewhere it is a repository the person has not answered for: the ask offers every scope, and an answer there is its own.
    expect(await strict.catalog.trustContext('/w/app-wt')).not.toHaveProperty('covered');
    await strict.approve('/w/app-wt', 'repo', false);
    expect(await strict.runs('/w/app-wt')).toEqual(['build']);
    expect(await strict.runs('/w/app')).toEqual(['build']);
    expect((await strict.catalog.trust()).items).toHaveLength(2);
  });
});

describe('the ask', () => {
  test('a repository nothing covers must be given a scope', async () => {
    const w = world();
    await expect(w.approve('/w/app', undefined)).rejects.toMatchObject({ code: 'mcp_trust_scope', status: 409 });
    expect(w.state().grants).toEqual({});
  });

  test('a branch needs a branch, and an organization needs a GitHub origin', async () => {
    const w = world();
    await expect(w.approve('/w/detached', 'branch')).rejects.toBeInstanceOf(McpInventoryRefusal);
    await expect(w.approve('/w/scratch', 'org')).rejects.toMatchObject({ code: 'mcp_trust_no_org' });
    await expect(w.approve('/w/detached', 'branch')).rejects.toMatchObject({ code: 'mcp_trust_no_branch' });
  });

  test('says which repository it is, what covers it and which scopes can be picked', async () => {
    const w = world();
    expect(await w.catalog.trustContext('/w/app')).toEqual({
      origin: 'github.com/liftoff/app',
      branch: 'main',
      org: 'liftoff',
      scopes: ['branch', 'repo', 'org'],
      defaultScope: 'repo',
      defaultRides: true,
    });
    expect(await w.catalog.trustContext('/w/scratch')).toEqual({
      branch: 'main',
      scopes: ['branch', 'repo'],
      defaultScope: 'repo',
      defaultRides: true,
    });

    await w.approve('/w/app', 'repo');
    expect(await w.catalog.trustContext('/w/app-wt')).toMatchObject({ covered: 'repo', branch: 'feature' });
    // No scope chosen: the approval goes into the scope that already covers the repository.
    expect(await w.approve('/w/app-wt', undefined)).toMatchObject({ changed: false, scope: 'repo' });
  });
});

describe('what was approved, narrowed and taken back', () => {
  test('lists each approval with its scope, the servers under it, where it is good and what it can be narrowed to', async () => {
    const w = world();
    await w.approve('/w/app', 'repo');
    await w.approve('/w/scratch', 'branch', false);

    const { items } = await w.catalog.trust();
    expect(items.map(item => [item.label, item.scope, item.rides, item.where, item.narrow])).toEqual([
      ['/w/scratch/.git', 'branch', false, 'main', []],
      ['github.com/liftoff/app', 'repo', true, undefined, ['branch', 'exact']],
    ]);
    expect(items[1]?.servers).toEqual(['build']);
  });

  test('narrowing an organization goes to its repository, then its branch, then to only where it was approved', async () => {
    const w = world();
    await w.approve('/w/app', 'org');
    const org = (await w.catalog.trust()).items[0];
    expect(org).toMatchObject({ scope: 'org', org: 'active', rides: true, narrow: ['repo', 'branch'] });

    await w.catalog.narrow(org?.id ?? '', 'repo');
    expect(w.orgs.effective()).toEqual([]);
    expect(await w.runs('/w/api')).toEqual([]);
    expect(await w.runs('/w/app-wt')).toEqual(['build']);

    const repo = (await w.catalog.trust()).items[0];
    expect(repo).toMatchObject({ scope: 'repo', narrow: ['branch', 'exact'] });
    await w.catalog.narrow(repo?.id ?? '', 'branch');
    expect(await w.runs('/w/app-wt')).toEqual([]);
    expect(await w.runs('/w/app')).toEqual(['build']);

    const branch = (await w.catalog.trust()).items[0];
    expect(branch).toMatchObject({ scope: 'branch', branch: 'main', narrow: ['exact'] });
    await w.catalog.narrow(branch?.id ?? '', 'exact');
    expect((await w.catalog.trust()).items[0]).toMatchObject({ rides: false, where: 'main', narrow: [] });
    expect(await w.runs('/w/app-clone')).toEqual([]);
    expect(await w.runs('/w/app')).toEqual(['build']);
  });

  test('a repository narrows to only where it was approved, and then no other branch runs it', async () => {
    const w = world();
    await w.approve('/w/app', 'repo');
    expect(await w.runs('/w/app-wt')).toEqual(['build']);

    await w.catalog.narrow((await w.catalog.trust()).items[0]?.id ?? '', 'exact');

    expect(await w.runs('/w/app')).toEqual(['build']);
    expect(await w.runs('/w/app-wt')).toEqual([]);
  });

  test('an organization narrows straight to its branch', async () => {
    const w = world();
    await w.approve('/w/app', 'org');
    await w.catalog.narrow((await w.catalog.trust()).items[0]?.id ?? '', 'branch');

    expect(w.orgs.effective()).toEqual([]);
    expect((await w.catalog.trust()).items[0]).toMatchObject({ scope: 'branch', branch: 'main' });
  });

  test('an organization listed by hand has no approval to narrow, only to take back', async () => {
    const w = world({}, new FakeOrgs(['liftoff']));
    const item = (await w.catalog.trust()).items[0];
    expect(item).toMatchObject({ scope: 'org', servers: [], narrow: [] });
    await expect(w.catalog.narrow(item?.id ?? '', 'repo')).rejects.toMatchObject({ status: 404 });

    await w.catalog.revoke(item?.id ?? '');
    expect(w.orgs.effective()).toEqual([]);
  });

  test('taking one back makes what it covered ask again; an organization leaves the allowlist with it', async () => {
    const w = world();
    await w.approve('/w/app', 'repo');
    const id = (await w.catalog.trust()).items[0]?.id ?? '';
    expect(await w.catalog.revoke(id)).toEqual({ changed: true });
    expect(await w.runs('/w/app-wt')).toEqual([]);
    expect((await w.catalog.trust()).items).toEqual([]);

    await w.approve('/w/app', 'org');
    await w.catalog.revoke((await w.catalog.trust()).items[0]?.id ?? '');
    expect(w.orgs.effective()).toEqual([]);
  });

  test('an approval that is gone, or one that cannot be narrowed that way, is said in words', async () => {
    const w = world();
    await expect(w.catalog.revoke('0123456789abcdef')).rejects.toMatchObject({
      status: 404,
      code: 'mcp_trust_unknown',
    });
    await expect(w.catalog.narrow('0123456789abcdef', 'exact')).rejects.toMatchObject({ status: 404 });

    await w.approve('/w/scratch', 'branch', false);
    const id = (await w.catalog.trust()).items[0]?.id ?? '';
    await expect(w.catalog.narrow(id, 'exact')).rejects.toMatchObject({ status: 409, code: 'mcp_trust_cannot_narrow' });
    await expect(w.catalog.narrow(id, 'repo')).rejects.toMatchObject({ status: 409 });
  });
});

/** A server that names a file of the checkout needs it (place-only); a host binary and a package runner name none and ride (neutral launch). */
const FILE = { type: 'stdio', command: 'node', args: ['mcp/server.js'] };
const HOST_BINARY = { type: 'stdio', command: '/usr/bin/build-mcp', args: ['--serve'] };
const PACKAGE = { type: 'stdio', command: 'npx', args: ['-y', 'build-mcp@1.0.0'] };
const everywhere = (entry: object): Record<string, unknown> =>
  Object.fromEntries(Object.keys(FOLDERS).map(root => [`${root}/.mcp.json`, server(entry)]));

describe('a server that needs the checkout is good only where it was approved; an address, a host binary and a package runner ride', () => {
  const stdioEntries = { 'a repository file': FILE };
  for (const [label, entry] of Object.entries(stdioEntries))
    test.each(['org', 'repo'] as const)(
      `${label}, approved at %s scope, runs here and asks again on another branch, another checkout, a clone and the organization's other repositories`,
      async scope => {
        const w = world(everywhere(entry));
        expect(await w.approve('/w/app', scope, true, true)).toMatchObject({ changed: true, scope });

        // The same place still runs.
        expect(await w.runs('/w/app')).toEqual(['build']);
        expect(await w.runs('/w/app')).toEqual(['build']);
        // Elsewhere it is a new definition to the owner: another branch, another checkout, a second clone, another repository.
        for (const folder of ['/w/app-wt', '/w/app-wt2', '/w/app-clone', '/w/api'])
          expect([folder, await w.runs(folder)]).toEqual([folder, []]);
        expect((await w.row('/w/api'))?.runtimes).toEqual([{ runtime: 'rt', approval: 'pending' }]);
      },
    );

  const riders = { 'an address server': BUILD, 'a host binary': HOST_BINARY, 'a package runner': PACKAGE };
  for (const [label, entry] of Object.entries(riders))
    test.each([
      ['org', ['/w/app', '/w/app-wt', '/w/app-wt2', '/w/app-clone', '/w/api']],
      ['repo', ['/w/app', '/w/app-wt', '/w/app-wt2', '/w/app-clone']],
    ] as const)(`${label} approved at %s scope rides to the places it covers`, async (scope, places) => {
      const w = world(everywhere(entry));
      await w.approve('/w/app', scope, true);
      for (const folder of places) expect([folder, await w.runs(folder)]).toEqual([folder, ['build']]);
    });

  test('a stdio server that rides is launched neutrally in every place; one that needs the checkout is not', async () => {
    const w = world(everywhere(PACKAGE));
    await w.approve('/w/app', 'repo', true);
    for (const folder of ['/w/app', '/w/app-wt'])
      expect((await w.catalog.live(subject(folder))).repo.map(entry => [entry.name, entry.neutral])).toEqual([
        ['build', true],
      ]);
    const file = world(everywhere(FILE));
    await file.approve('/w/app', 'repo', true, true);
    expect((await file.catalog.live(subject('/w/app'))).repo.map(entry => [entry.name, entry.neutral])).toEqual([
      ['build', false],
    ]);
  });

  test('its places are every repository of the project and the main checkout of a worktree, so a PATH entry there is left out', async () => {
    const w = world(everywhere(PACKAGE));
    await w.approve('/w/app', 'repo', true);
    const [entry] = (await w.catalog.live(subject('/w/app'))).repo;
    expect(entry?.places).toContain('/w/app');
  });

  test('the catalog says whether a definition is place-only for a repository', async () => {
    const w = world();
    const stdio = {
      name: 'build',
      transport: 'stdio',
      command: 'node',
      args: ['/w/app/mcp/server.js'],
      env: {},
    } as const;
    expect(await w.catalog.placeOnly('/w/app', stdio)).toBe(true);
    expect(await w.catalog.placeOnly('/w/app', { ...stdio, command: 'build-mcp', args: ['--serve'] })).toBe(false);
  });

  test('approving it elsewhere is its own approval and takes nothing from the first', async () => {
    const w = world(everywhere(FILE));
    await w.approve('/w/app', 'repo', true, true);
    await w.approve('/w/app-wt', 'repo', true, true);

    expect(await w.runs('/w/app')).toEqual(['build']);
    expect(await w.runs('/w/app-wt')).toEqual(['build']);
    expect(await w.runs('/w/app-wt2')).toEqual([]);
    const [item] = (await w.catalog.trust()).items;
    expect(item).toMatchObject({ scope: 'repo', servers: ['build'], placeOnly: ['build'] });
  });

  test('the ask says so', async () => {
    const w = world();
    expect(await w.catalog.trustContext('/w/app', true)).toMatchObject({ placeOnly: true });
    expect(await w.catalog.trustContext('/w/app', false)).not.toHaveProperty('placeOnly');
    // A program that rides says it is started in an empty folder, not in the checkout.
    expect(await w.catalog.trustContext('/w/app', false, true)).toMatchObject({ neutral: true });
    expect(await w.catalog.trustContext('/w/app', false)).not.toHaveProperty('neutral');
  });

  test('narrowing keeps what is placed', async () => {
    const w = world(everywhere(FILE));
    await w.approve('/w/app', 'org', true, true);
    const org = (await w.catalog.trust()).items[0];
    await w.catalog.narrow(org?.id ?? '', 'repo');
    expect(await w.runs('/w/app')).toEqual(['build']);
    expect(await w.runs('/w/api')).toEqual([]);
    expect((await w.catalog.trust()).items[0]).toMatchObject({ scope: 'repo', placeOnly: ['build'] });
  });
});

describe('narrowing onto an approval that exists', () => {
  test('merges the approved servers of the two instead of overwriting the one that was there', async () => {
    const both = { mcpServers: { build: BUILD, lint: { type: 'http', url: 'https://mcp.example.invalid/lint' } } };
    const w = world(Object.fromEntries(Object.keys(FOLDERS).map(root => [`${root}/.mcp.json`, both])));
    const digests = Object.fromEntries(
      (await w.catalog.servers(subject('/w/app'), 'claude-code')).servers.map(row => [
        row.catalog?.name,
        row.catalog?.digest ?? '',
      ]),
    );
    await w.catalog.approve('/w/app', 'build', digests.build ?? '', { scope: 'repo', rides: true });
    await w.catalog.approve('/w/app', 'lint', digests.lint ?? '', { scope: 'org', rides: true });

    const org = (await w.catalog.trust()).items.find(item => item.scope === 'org');
    await w.catalog.narrow(org?.id ?? '', 'repo');

    const items = (await w.catalog.trust()).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ scope: 'repo', servers: ['build', 'lint'] });
    expect((await w.catalog.live(subject('/w/app-wt'))).repo.map(entry => entry.name).sort()).toEqual([
      'build',
      'lint',
    ]);
  });

  test('a name the two hold at different digests asks again, and a placed one is merged too', async () => {
    const w = world(everywhere(FILE));
    await w.approve('/w/app', 'repo', true, true);
    await w.approve('/w/app', 'org', true, true);
    await w.approve('/w/app', 'org');
    const file = w.state();
    const [repoId, orgId] = ['repo', 'org'].map(
      scope => Object.entries(file.grants).find(([, grant]) => grant.scope === scope)?.[0] ?? '',
    ) as [string, string];
    // The repository's grant holds the same name at another digest, and one placed server of its own.
    const repoGrant = file.grants[repoId];
    if (repoGrant === undefined) throw new Error('no repo grant');
    const stale = {
      ...repoGrant,
      servers: { build: '0'.repeat(64) },
      placed: { 'ffffffffffffffff:other': '1'.repeat(64) },
    };
    await w.setState({ ...file, grants: { ...file.grants, [repoId]: stale as never } });

    await w.catalog.narrow(orgId, 'repo');

    const merged = Object.values(w.state().grants);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.servers).toEqual({});
    expect(Object.keys(merged[0]?.placed ?? {}).sort()).toEqual(
      [expect.stringMatching(/^[0-9a-f]{16}:build$/u), 'ffffffffffffffff:other'].sort(),
    );
  });
});

describe('which organization is waiting', () => {
  test('only the organization whose addition is held waits; another one that left the allowlist is absent', async () => {
    const orgs = new FakeOrgs();
    const w = world({}, orgs);
    await w.approve('/w/other', 'org');
    await orgs.remove('other');
    orgs.holdAdds = true;
    await w.approve('/w/app', 'org');

    const byLabel = Object.fromEntries((await w.catalog.trust()).items.map(item => [item.label, item.org]));
    expect(byLabel).toEqual({ liftoff: 'waiting', other: 'absent' });
  });
});

describe('the one write queue, for the repository files', () => {
  test('update writes what the change answers, and writes nothing when it answers no document', async () => {
    const w = world();
    const first = await w.catalog.update(file => ({
      file: { ...file, waiting: { f1: { key: 'k', digest: 'd' } } },
      result: 'written',
    }));
    expect(first).toBe('written');
    expect(w.state().waiting.f1?.digest).toBe('d');
    const second = await w.catalog.update(() => ({ result: 'left alone' }));
    expect(second).toBe('left alone');
    expect(w.state().waiting.f1?.digest).toBe('d');
  });
});
