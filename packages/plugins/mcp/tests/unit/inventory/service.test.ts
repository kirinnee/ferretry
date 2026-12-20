import { describe, it } from 'bun:test';
import { type McpInventoryServer, mcpProjectSubject, sha256Hex } from '../../../contract/index.ts';
import should from 'should';
import { McpInventoryRefusal, McpInventoryService } from '../../../daemon/lib/inventory/service.ts';
import { mcpInventoryFolders } from '../../../daemon/lib/inventory/folders.ts';
import {
  BROKEN,
  CLAUDE_HOME,
  CODEX_HOME,
  documents,
  inventoryWorld,
  PROJECT,
  PROJECT_KEY,
  WORKTREE,
} from './support.ts';

const byName = (servers: readonly McpInventoryServer[], name: string, scope?: string): McpInventoryServer => {
  const found = servers.find(server => server.name === name && (scope === undefined || server.scope === scope));
  if (found === undefined) throw new Error(`no ${scope ?? ''} server ${name}`);
  return found;
};

describe('McpInventoryService', () => {
  it('keeps a full opaque definition id stable only within its injected daemon key', async () => {
    // Arrange: fixed, obviously fake process keys, created only for this test.
    const files = new Map<string, unknown>([
      [
        `${CLAUDE_HOME}/.claude.json`,
        {
          mcpServers: {
            first: { url: 'https://mcp.example/mcp' },
            alias: { url: 'https://mcp.example/mcp' },
          },
        },
      ],
    ]);
    const deps = inventoryWorld(files).deps;
    const subject = new McpInventoryService({ ...deps, definitionKey: new Uint8Array(32).fill(1) });
    const otherDaemon = new McpInventoryService({ ...deps, definitionKey: new Uint8Array(32).fill(2) });

    // Act
    const actual = await subject.machine();
    const again = await subject.machine();
    const other = await otherDaemon.machine();

    // Assert
    const identity = byName(actual.servers, 'first').definitionId;
    should(identity).match(/^[a-f0-9]{64}$/u);
    should(identity).not.equal(sha256Hex('url:https://mcp.example/mcp'));
    should(identity).not.equal(byName(other.servers, 'first').definitionId);
    should(identity).equal(byName(actual.servers, 'alias').definitionId);
    should(identity).equal(byName(again.servers, 'first').definitionId);
  });
  it('identifies definitions using the catalog rule before redacting programs and addresses', async () => {
    // Arrange
    const files = new Map<string, unknown>([
      [
        `${CLAUDE_HOME}/.claude.json`,
        {
          mcpServers: {
            notes: { command: 'npx', args: ['package-a'] },
            alias: { command: 'npx', args: ['package-a'] },
            first: { url: 'https://mcp.example/mcp?account=one' },
            second: { url: 'https://mcp.example/mcp?account=two' },
            firstAlias: { url: 'HTTPS://MCP.EXAMPLE/mcp?account=one#ignored' },
          },
        },
      ],
      [`${CODEX_HOME}/config.toml`, { mcp_servers: { notes: { command: 'npx', args: ['package-b'] } } }],
    ]);
    const subject = new McpInventoryService(inventoryWorld(files).deps);

    // Act
    const actual = await subject.machine();
    const notes = actual.servers.filter(server => server.name === 'notes');

    // Assert
    should(notes).have.length(2);
    should(notes[0]?.definitionId).match(/^[a-f0-9]{64}$/u);
    should(notes[0]?.definitionId).not.equal(notes[1]?.definitionId);
    should(byName(actual.servers, 'alias').definitionId).equal(notes[0]?.definitionId);
    should(byName(actual.servers, 'first').definitionId).not.equal(byName(actual.servers, 'second').definitionId);
    should(byName(actual.servers, 'first').definitionId).equal(byName(actual.servers, 'firstAlias').definitionId);
    should(byName(actual.servers, 'first').target).equal(byName(actual.servers, 'second').target);
    should(JSON.stringify(actual)).not.containEql('package-a');
    should(JSON.stringify(actual)).not.containEql('account=');
  });
  it('keeps credential-bearing URL paths out of inventory display targets', async () => {
    // Arrange
    const marker = ['FAKE', 'PATH', 'CREDENTIAL'].join('-');
    const files = new Map<string, unknown>([
      [`${CLAUDE_HOME}/.claude.json`, { mcpServers: { remote: { url: `https://mcp.example/${marker}/mcp` } } }],
    ]);
    const subject = new McpInventoryService(inventoryWorld(files).deps);

    // Act
    const actual = await subject.machine();

    // Assert
    should(byName(actual.servers, 'remote').target).equal('https://mcp.example');
    should(JSON.stringify(actual)).not.containEql(marker);
  });

  describe('one ferret', () => {
    it('should list what a Claude ferret sees from every scope, with each project server’s approval', async () => {
      // Arrange
      const w = inventoryWorld();
      const service = new McpInventoryService(w.deps);

      // Act
      const { servers, problems } = await service.ferret('s1');

      // Assert
      should(problems).deepEqual([]);
      should(servers.map(server => `${server.scope}:${server.name}`)).deepEqual([
        'ferretry:ferretry',
        'component:linear',
        'user:scratch',
        'project:docs',
        'project:tracker',
        'project:lint',
        'project:linear',
        'local:mine',
      ]);
      should(byName(servers, 'docs').runtimes).deepEqual([{ runtime: 'claude-work', approval: 'approved' }]);
      should(byName(servers, 'tracker').runtimes).deepEqual([{ runtime: 'claude-work', approval: 'disabled' }]);
      should(byName(servers, 'lint').runtimes).deepEqual([{ runtime: 'claude-work', approval: 'pending' }]);
      should(byName(servers, 'docs').source).equal(`${PROJECT}/.mcp.json`);
      should(byName(servers, 'mine').project).deepEqual({ root: PROJECT, name: 'app' });
    });

    it('should mark the same-named server a higher scope hides, rather than dropping it', async () => {
      // Arrange — `linear` is both a fleet component (user scope) and an APPROVED server in `.mcp.json`.
      const files = documents();
      const home = files.get(`${CLAUDE_HOME}/.claude.json`) as {
        projects: Record<string, { enabledMcpjsonServers: string[] }>;
      };
      home.projects[PROJECT]?.enabledMcpjsonServers.push('linear');
      const service = new McpInventoryService(inventoryWorld(files).deps);

      // Act
      const { servers } = await service.ferret('s1');

      // Assert — Claude prefers the project's declaration over the user scope's.
      should(byName(servers, 'linear', 'component').shadowedBy).equal('project');
      should(byName(servers, 'linear', 'project').shadowedBy).be.undefined();
    });

    it('should not let a project server nobody approved hide anything: Claude never loads it', async () => {
      // Arrange — the fixture's `linear` in `.mcp.json` is pending.
      const service = new McpInventoryService(inventoryWorld().deps);

      // Act
      const { servers } = await service.ferret('s1');

      // Assert
      should(byName(servers, 'linear', 'project').runtimes).deepEqual([
        { runtime: 'claude-work', approval: 'pending' },
      ]);
      should(byName(servers, 'linear', 'component').shadowedBy).be.undefined();
    });

    it('should read Ferretry’s own local-scope delivery of a project sign-in as that project server, not a second one', async () => {
      // Arrange
      const service = new McpInventoryService(inventoryWorld().deps);

      // Act
      const { servers } = await service.ferret('s1');

      // Assert
      should(servers.filter(server => server.name === 'docs').map(server => server.scope)).deepEqual(['project']);
      should(byName(servers, 'docs').shadowedBy).be.undefined();
    });

    it('should let a project’s web server sign in under its project subject, and a component under its name', async () => {
      // Arrange
      const w = inventoryWorld();
      w.connections = [
        {
          component: mcpProjectSubject('docs', PROJECT_KEY),
          state: 'signed-in',
          renewable: true,
          origin: { kind: 'repo', name: 'app' },
          secrets: [],
        },
      ];
      const service = new McpInventoryService(w.deps);

      // Act
      const { servers } = await service.ferret('s1');

      // Assert
      should(byName(servers, 'docs').signIn).deepEqual({
        subject: mcpProjectSubject('docs', PROJECT_KEY),
        required: false,
      });
      should(byName(servers, 'docs').connection?.state).equal('signed-in');
      should(byName(servers, 'linear', 'component').signIn).deepEqual({ subject: 'linear', required: true });
      // A command signs in to nothing.
      should(byName(servers, 'lint').signIn).be.undefined();
    });

    it('should share one sign-in subject between a project and its worktree', async () => {
      // Arrange — the worktree carries its own copy of `.mcp.json`.
      const files = documents();
      files.set(`${WORKTREE}/.mcp.json`, files.get(`${PROJECT}/.mcp.json`));
      const service = new McpInventoryService(inventoryWorld(files).deps);

      // Act
      const [project, worktree] = await Promise.all([service.ferret('s1'), service.ferret('s2')]);

      // Assert
      should(byName(worktree.servers, 'docs').signIn?.subject).equal(byName(project.servers, 'docs').signIn?.subject);
      should(byName(worktree.servers, 'docs').source).equal(`${WORKTREE}/.mcp.json`);
    });

    it('should never put a command’s arguments, an address’s query or a header on the wire', async () => {
      // Arrange
      const service = new McpInventoryService(inventoryWorld().deps);

      // Act
      const text = JSON.stringify(await service.ferret('s1'));

      // Assert
      should(text).not.containEql('sk-live');
      should(text).not.containEql('team=1');
      should(text).not.containEql('FY_MCP_');
      should(byName((await service.ferret('s1')).servers, 'scratch').target).equal('uvx');
    });

    it('should say which file it could not read, and list the rest', async () => {
      // Arrange
      const files = documents();
      files.set(`${PROJECT}/.mcp.json`, BROKEN);
      const service = new McpInventoryService(inventoryWorld(files).deps);

      // Act
      const { servers, problems } = await service.ferret('s1');

      // Assert
      should(problems).deepEqual([
        {
          source: `${PROJECT}/.mcp.json`,
          message: `${PROJECT}/.mcp.json is not valid JSON, so its MCP servers cannot be read.`,
        },
      ]);
      should(servers.some(server => server.scope === 'project')).be.false();
      should(servers.some(server => server.name === 'scratch')).be.true();
    });

    it('should refuse a session it does not know', async () => {
      // Arrange
      const service = new McpInventoryService(inventoryWorld().deps);

      // Act
      const refusal = await service.ferret('nope').catch((error: unknown) => error);

      // Assert
      should(refusal).be.instanceOf(McpInventoryRefusal);
      should((refusal as McpInventoryRefusal).status).equal(404);
    });
  });

  describe('a Codex ferret', () => {
    it('should read the trusted project’s .codex/config.toml, and say a project sign-in cannot reach Codex', async () => {
      // Arrange
      const w = inventoryWorld();
      const service = new McpInventoryService({
        ...w.deps,
        ferrets: {
          get: async () => (await import('./support.ts')).session(`${PROJECT}`, '/fy/fleet/bin/codex-work'),
        },
      });

      // Act
      const { servers } = await service.ferret('s1');

      // Assert
      should(servers.map(server => `${server.scope}:${server.name}:${server.transport}`)).deepEqual([
        'ferretry:ferretry:stdio',
        'component:linear:http',
        'project:search:sse',
        'project:off:stdio',
      ]);
      should(byName(servers, 'search').runtimes).deepEqual([{ runtime: 'codex-work', approval: 'approved' }]);
      should(byName(servers, 'off').runtimes).deepEqual([{ runtime: 'codex-work', approval: 'disabled' }]);
      should(byName(servers, 'search').signIn?.unsupported).match(/Codex/u);
    });

    it('should read an untrusted project’s servers as pending', async () => {
      // Arrange
      const files = documents();
      files.set(`${CODEX_HOME}/config.toml`, { mcp_servers: {} });
      const w = inventoryWorld(files);
      const service = new McpInventoryService({
        ...w.deps,
        ferrets: {
          get: async () => (await import('./support.ts')).session(`${PROJECT}`, '/fy/fleet/bin/codex-work'),
        },
      });

      // Act
      const { servers } = await service.ferret('s1');

      // Assert
      should(byName(servers, 'search').runtimes).deepEqual([{ runtime: 'codex-work', approval: 'pending' }]);
    });
  });

  describe('the machine', () => {
    it('should list each declaration once, with every runtime that sees it', async () => {
      // Arrange
      const service = new McpInventoryService(inventoryWorld().deps);

      // Act
      const { servers } = await service.machine();

      // Assert — the component is one row however many homes it was written into.
      const linear = servers.filter(server => server.name === 'linear' && server.scope === 'component');
      should(linear.map(server => server.harness)).deepEqual(['claude-code', 'codex']);
      should(servers.filter(server => server.scope === 'ferretry').map(server => server.runtimes)).deepEqual([
        [{ runtime: 'claude-work' }],
        [{ runtime: 'codex-work' }],
      ]);
      // A project server is listed for each folder that declares it; the worktree has no file here.
      should(byName(servers, 'docs').project).deepEqual({ root: PROJECT, name: 'app' });
      should(byName(servers, 'scratch').source).equal(`${CLAUDE_HOME}/.claude.json`);
      // No shadows on the machine view: which one wins is a question about one home and one folder.
      should(servers.some(server => server.shadowedBy !== undefined)).be.false();
    });

    it('should list a declaration once when two runtimes of the same harness both see it', async () => {
      // Arrange — a second Claude runtime with its own home, holding the same component.
      const spareHome = '/fy/fleet/homes/claude-spare-id';
      const world = inventoryWorld(
        new Map<string, unknown>([
          ...documents(),
          [
            `${spareHome}/.claude.json`,
            { mcpServers: { linear: { type: 'http', url: 'https://mcp.linear.app/mcp' } } },
          ],
          [`${spareHome}/settings.json`, {}],
        ]),
      );
      const service = new McpInventoryService({
        ...world.deps,
        accounts: async () => [
          ...(await world.deps.accounts()),
          { runtime: 'claude-spare', harness: 'claude-code', home: spareHome, wrapper: '/fy/fleet/bin/claude-spare' },
        ],
        components: async () => [
          { name: 'linear', runtimes: ['claude-work', 'claude-spare', 'codex-work'], auth: 'oauth' },
        ],
      });

      // Act
      const { servers } = await service.machine();

      // Assert — one row per declaration, carrying every runtime that sees it, and no duplicate runtime.
      const linear = servers.filter(
        server => server.name === 'linear' && server.scope === 'component' && server.harness === 'claude-code',
      );
      should(linear).have.length(1);
      should(linear[0]?.runtimes.map(use => use.runtime)).deepEqual(['claude-work', 'claude-spare']);
      const docs = servers.filter(server => server.name === 'docs' && server.scope === 'project');
      should(docs).have.length(1);
      should(docs[0]?.runtimes.map(use => use.runtime)).deepEqual(['claude-work', 'claude-spare']);
    });

    it('should hand the catalogs publisher every declaration with its id', async () => {
      // Arrange
      const service = new McpInventoryService(inventoryWorld().deps);

      // Act
      const servers = await service.servers();
      const wire = await service.machine();

      // Assert
      should(servers.map(server => server.id).sort()).deepEqual(wire.servers.map(server => server.id).sort());
    });

    it('should resolve an id from either view, and refuse one that is gone', async () => {
      // Arrange
      const service = new McpInventoryService(inventoryWorld().deps);
      const docs = byName((await service.machine()).servers, 'docs');

      // Act
      const resolved = await service.resolve(docs.id);
      const gone = await service.resolve('0'.repeat(24)).catch((error: unknown) => error);

      // Assert
      should(resolved.declaration).containEql({ name: 'docs', transport: 'http' });
      should((gone as McpInventoryRefusal).code).equal('mcp_server_unknown');
    });
  });

  describe('a request’s reads', () => {
    it('should go through one scoped view of the documents per request, never the shared one', async () => {
      // Arrange
      const w = inventoryWorld();
      const scopes: string[][] = [];
      const shared: string[] = [];
      const service = new McpInventoryService({
        ...w.deps,
        documents: {
          read: async path => {
            shared.push(path);
            return null;
          },
          scoped: () => {
            const seen: string[] = [];
            scopes.push(seen);
            return {
              read: async path => {
                seen.push(path);
                return await w.documents.read(path);
              },
            };
          },
        },
      });

      // Act
      await service.machine();
      await service.ferret('s1');

      // Assert
      should(shared).deepEqual([]);
      should(scopes).have.length(2);
      should(scopes.every(seen => seen.length > 0)).equal(true);
    });
  });

  describe('mcpInventoryFolders', () => {
    it('should join a live worktree to its registered project, and fall back to its repository', async () => {
      // Arrange
      const read = mcpInventoryFolders(
        { projects: async () => [{ id: 'p1', name: 'app', path: PROJECT }] },
        {
          list: async () => ({
            worktrees: [
              { path: WORKTREE, repositoryRoot: PROJECT, projectId: 'p1' },
              { path: '/wt/other', repositoryRoot: '/src/other' },
              { path: '/wt/gone', repositoryRoot: PROJECT, projectId: 'p1', removedAt: '2026-01-01T00:00:00.000Z' },
            ],
          }),
        },
      );

      // Act
      const folders = await read();

      // Assert
      should(folders).deepEqual([
        { root: PROJECT, project: PROJECT, name: 'app' },
        { root: WORKTREE, project: PROJECT, name: 'app' },
        { root: '/wt/other', project: '/src/other' },
      ]);
    });
  });
});
