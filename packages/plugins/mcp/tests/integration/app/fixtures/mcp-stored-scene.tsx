/**
 * Settings › MCP servers with servers that are stored and not on, in a real browser over fake data.
 *
 *   ?theme=<family>-<mode>
 *   ?stored=<name>   a link that names one server
 *
 * `wiki` is already on, so it is not under "Stored, not on": its rows (one per harness) hold "Always loaded".
 */
import { createRoot } from 'react-dom/client';
import { McpSettings } from '../../../../app/views/servers-settings.tsx';
import type { McpStoredServer } from '../../../../contract/stored.ts';
import { MCP, mcpConnection, mcpServer, NOW, RUNTIMES, scriptedClient } from '../../../unit/app/mcp-fixtures.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const stored = (name: string, over: Partial<McpStoredServer>): McpStoredServer => ({
  name,
  etag: 'a'.repeat(64),
  env: [],
  headers: [],
  everywhere: false,
  profiles: [],
  pinned: false,
  ...over,
});

let servers: McpStoredServer[] = [
  stored('wiki', { url: 'https://wiki.example.test/mcp', everywhere: true }),
  stored('docs', { url: 'https://docs.example.test/mcp' }),
  stored('issue-tracker', {
    origin: 'Team tools',
    command: 'npx',
    args: ['-y', '@example/issue-tracker-mcp', '--project', 'storefront', '--read-only', '--log-level', 'warn'],
    env: [{ name: 'TRACKER_TOKEN' }, { name: 'TRACKER_HOST', value: 'https://tracker.example.test' }],
  }),
];

const client = scriptedClient({
  'GET /v1/mcp': {
    ...MCP,
    servers: [
      ...MCP.servers,
      ...(['claude-code', 'codex', 'opencode'] as const).map(harness =>
        mcpServer({ id: `wiki-${harness}`, name: 'wiki', harness, target: 'https://wiki.example.test/mcp' }),
      ),
    ],
  },
  'GET /v1/runtimes': RUNTIMES,
  'GET /v1/logins': { logins: [] },
  'GET /v1/mcp/auth': { connections: [mcpConnection()] },
  'GET /v1/mcp/trust': { items: [] },
  'GET /v1/grants': { capabilities: [{ capability: 'fleet', configure: true, configureRefusal: 'granted' }] },
  'GET /v1/mcp/stored': () => ({ servers, profiles: ['personal', 'work'], runtimes: true }),
  'POST /v1/mcp/stored/:name/use': (call: { params?: Readonly<Record<string, string>>; body?: unknown }) => {
    const body = call.body as { pinned?: boolean };
    if (body.pinned !== undefined) {
      servers = servers.map(server => (server.name === 'wiki' ? { ...server, pinned: body.pinned === true } : server));
      return { name: 'wiki', everywhere: true, profiles: [], held: [] };
    }
    servers = servers.filter(server => server.name !== 'issue-tracker');
    return { name: 'issue-tracker', everywhere: true, profiles: [], held: [] };
  },
});

const linked = params.get('stored');
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-ready="" className="mx-auto max-w-3xl p-4">
      <McpSettings
        client={client}
        now={() => NOW}
        origin="https://ferretry.pages.dev"
        {...(linked === null ? {} : { linkedStored: linked })}
      />
    </div>,
  );
