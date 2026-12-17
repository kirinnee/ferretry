/**
 * A ferret's MCP servers panel over fake data, in a real browser (REG-W1): the REAL panel, an in-memory client, and the merged
 * catalog's rows: a repo server with its origin chip and both switches, a personal one switched off for its project, a global
 * one hidden by a repo server, and a repo server waiting for approval.
 *
 *   ?theme=<family>-<mode>
 */
import { createRoot } from 'react-dom/client';
import { McpServersPanel } from '../../../../app/views/servers-panel.tsx';
import { McpInventorySchema } from '../../../../contract/index.ts';
import { mcpServer, NOW, RUNTIMES, scriptedClient } from '../../../unit/app/mcp-fixtures.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const inventory = McpInventorySchema.parse({
  problems: [],
  servers: [
    mcpServer({
      name: 'grafana',
      scope: 'project',
      source: '/work/infra/.mcp.json',
      project: { root: '/work/infra' },
      runtimes: [{ runtime: 'claude-work', approval: 'approved' }],
      origin: { layer: 'repo', repo: 'infra' },
      enabled: true,
      switches: { ferret: true },
    }),
    mcpServer({
      name: 'aws',
      scope: 'component',
      origin: { layer: 'personal' },
      enabled: false,
      switches: { project: false },
    }),
    mcpServer({
      name: 'old-grafana',
      scope: 'component',
      origin: { layer: 'global' },
      enabled: false,
      hidden: 'hidden by repo: infra',
      switches: {},
    }),
    mcpServer({
      name: 'lint',
      scope: 'project',
      transport: 'stdio',
      target: 'npx lint',
      source: '/work/infra/.mcp.json',
      project: { root: '/work/infra' },
      runtimes: [{ runtime: 'claude-work', approval: 'pending' }],
      origin: { layer: 'repo', repo: 'infra' },
      enabled: true,
      switches: {},
    }),
  ],
});

const client = scriptedClient({ 'GET /v1/ferrets/:ferretId/mcp/servers': inventory, 'GET /v1/runtimes': RUNTIMES });

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-ready="" className="mx-auto max-w-xl p-4">
      <McpServersPanel client={client} ferretId="ferret-a" now={() => NOW} searchDebounceMs={0} />
    </div>,
  );
