/**
 * The browser entry for the Every ferret Add form: the REAL `AddMcpForm` over an in-memory client, framed as the
 * actions popover frames it (`.fy-action-form`). Nothing reads a network; every name and address is fake.
 *
 *   ?theme=<family>-<mode>
 *   ?case=default | oauth | project | settings
 *     default   a ferret's form on Every ferret, a command server
 *     oauth     a ferret's form on Every ferret, a URL that signs in ("you'll sign in next")
 *     project   a ferret's form on This project, a URL whose address answers 401 (the warning)
 *     settings  Settings › MCP servers › Add: no ferret, so Every ferret only
 */

import { createRoot } from 'react-dom/client';
import { AddMcpForm } from '../../../../app/views/add-mcp-form.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('case') ?? 'default';

const ANSWERS: Record<string, unknown> = {
  'GET /v1/grants': { capabilities: [{ capability: 'fleet', configure: true, configureRefusal: 'granted' }] },
  'GET /v1/ferrets/:ferretId/mcp': {
    project: { path: '/work/example/.mcp.json', name: 'Example app', etag: null, servers: [] },
  },
  'POST /v1/mcp/servers/preview': {
    scope: 'machine',
    replaces: false,
    ferrets: 4,
    oauth: scene === 'oauth' || scene === 'project' || scene === 'settings',
  },
  'POST /v1/ferrets/:ferretId/mcp/project/preview': {
    scope: 'project',
    path: '.mcp.json',
    etag: null,
    replaces: false,
    diff: [
      { kind: 'context', text: '{' },
      { kind: 'add', text: '  "mcpServers": { "docs": { "type": "http", "url": "https://mcp.example.test/mcp" } }' },
      { kind: 'context', text: '}' },
    ],
  },
};

const client = {
  call: async (route: string) => {
    if (!(route in ANSWERS)) throw new Error(`no route ${route}`);
    return ANSWERS[route];
  },
} as never;

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="fy-action-form" style={{ margin: '0 auto', maxWidth: 400 }}>
    <h2 className="fy-action-form__title">Add MCP server…</h2>
    <AddMcpForm
      agentName="Wren"
      client={client}
      {...(scene === 'settings' ? {} : { ferretId: 'f1' })}
      host={{ close: () => undefined }}
      {...(scene === 'project' ? { initialScope: 'project' as const } : {})}
      login="claude-you"
      origin="https://pwa.example.test"
      previewDebounceMs={0}
    />
  </div>,
);
