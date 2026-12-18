/**
 * Repository trust over fake data, in a real browser (REG-W1c): the REAL ferret MCP panel with a repository server waiting
 * for its first approval (the ask with its three scopes), and the REAL Settings › MCP › Trusted repositories list.
 *
 *   ?theme=<family>-<mode>&view=ask|ask-org|settings   (ask-org: the organization already covers the repository, and the
 *   server runs a repository file)
 */
import { createRoot } from 'react-dom/client';
import { McpServersPanel } from '../../../../app/views/servers-panel.tsx';
import { McpTrustSection } from '../../../../app/views/trust-section.tsx';
import { McpInventorySchema } from '../../../../contract/index.ts';
import { mcpServer, NOW, RUNTIMES, scriptedClient } from '../../../unit/app/mcp-fixtures.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'ask';

const inventory = McpInventorySchema.parse({
  problems: [],
  servers: [
    mcpServer({
      name: 'lint',
      scope: 'project',
      transport: 'stdio',
      target: 'npx lint --fix',
      source: '/work/app/.mcp.json',
      project: { root: '/work/app' },
      runtimes: [{ runtime: 'claude-work', approval: 'pending' }],
      origin: { layer: 'repo', repo: 'app' },
      enabled: false,
      switches: {},
    }),
  ],
});

const basePreview = {
  name: 'lint',
  transport: 'stdio',
  command: 'npx',
  args: ['lint', '--fix'],
  envNames: ['LINT_HOME'],
  headerNames: [],
  variableNames: [],
  loaderEnv: [],
  root: '/work/app',
  digest: 'a'.repeat(64),
  trust: {
    origin: 'github.com/example-org/app',
    branch: 'feature/login',
    org: 'example-org',
    scopes: ['branch', 'repo', 'org'],
    defaultScope: 'repo',
    defaultRides: true,
  },
};

const preview =
  view === 'ask-org'
    ? { ...basePreview, trust: { ...basePreview.trust, covered: 'org', placeOnly: true } }
    : view === 'ask'
      ? { ...basePreview, trust: { ...basePreview.trust, neutral: true } }
      : basePreview;

const trusted = {
  items: [
    {
      id: '0000000000000001',
      scope: 'org',
      label: 'example-org',
      servers: ['lint', 'build'],
      rides: true,
      org: 'active',
      narrow: ['repo', 'branch'],
    },
    {
      id: '0000000000000002',
      scope: 'repo',
      label: 'github.com/example-org/app',
      servers: ['lint', 'serve-local'],
      placeOnly: ['serve-local'],
      rides: true,
      narrow: ['branch', 'exact'],
    },
    {
      id: '0000000000000003',
      scope: 'branch',
      label: 'github.com/someone-else/tool',
      branch: 'feature/try-it',
      where: 'feature/try-it',
      servers: ['serve'],
      rides: false,
      narrow: [],
    },
    {
      id: '0000000000000004',
      scope: 'org',
      label: 'another-org',
      servers: [],
      rides: true,
      org: 'waiting',
      narrow: [],
    },
  ],
};

const client = scriptedClient({
  'GET /v1/ferrets/:ferretId/mcp/servers': inventory,
  'GET /v1/runtimes': RUNTIMES,
  'POST /v1/ferrets/:ferretId/mcp/servers/approve/preview': preview,
  'GET /v1/mcp/trust': trusted,
});

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-ready="" className="mx-auto max-w-xl p-4">
      {view === 'settings' ? (
        <McpTrustSection client={client} canChange />
      ) : (
        <McpServersPanel client={client} ferretId="ferret-a" now={() => NOW} searchDebounceMs={0} />
      )}
    </div>,
  );
