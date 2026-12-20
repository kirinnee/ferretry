import { createRoot } from 'react-dom/client';
import { McpScreensPanel } from '../../../../app/mcp-apps/review.tsx';
import { sha256Hex } from '../../../../contract/rules.ts';
import { scriptedClient, type Call } from '../../../unit/app/mcp-fixtures.ts';

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'review';
const html = `<!doctype html><html><head><style>body{font:16px system-ui;padding:24px;color:CanvasText;background:Canvas}h1{font-size:20px}.bars{display:flex;align-items:end;gap:12px;height:100px}.bars i{display:block;background:currentColor;width:36px}</style></head><body><h1>Chart preview</h1><p>No data connected</p><div class="bars"><i style="height:36%"></i><i style="height:65%"></i><i style="height:90%"></i></div><script>
parent.postMessage({jsonrpc:'2.0',id:1,method:'ui/initialize',params:{protocolVersion:'2026-01-26'}},'*');
addEventListener('message',event=>{if(event.data?.id===1&&event.data.result){document.body.dataset.initialized='yes';parent.postMessage({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'refresh',arguments:{}}},'*');}});
</script></body></html>`;
const screen = {
  uri: 'ui://charts/summary',
  name: 'Revenue chart',
  html,
  sha256: sha256Hex(html),
  bytes: new TextEncoder().encode(html).byteLength,
  tools: ['chart', 'refresh'],
};
const calls: Call[] = [];
let on = false;
let approved = view === 'approved';
const client = scriptedClient(
  {
    'GET /v1/mcp/screens/status': () => ({ servers: [{ server: 'Charts', on, approved }] }),
    'POST /v1/mcp/screens/read': {
      id: 'charts',
      server: 'Charts',
      source: 'This machine · personal server',
      digest: 'a'.repeat(64),
      snapshot: '11111111-1111-4111-8111-111111111111',
      screens:
        view === 'refused'
          ? [
              {
                ...screen,
                name: `Remote script ${'x'.repeat(180)}`,
                tools: [`refresh_${'x'.repeat(180)}`],
                html: '<script src="https://scripts.example.invalid/chart.js"></script>',
                refusal: 'This screen loads scripts from outside the reviewed page. It cannot be approved.',
              },
            ]
          : [
              screen,
              {
                ...screen,
                uri: 'ui://charts/table',
                name: 'Data table',
                html: '<h1>Data table preview</h1><p>No data connected</p>',
                sha256: sha256Hex('<h1>Data table preview</h1><p>No data connected</p>'),
              },
            ],
    },
    'POST /v1/mcp/screens/approve': () => {
      approved = true;
      return { server: 'Charts', count: 2 };
    },
    'POST /v1/mcp/screens/switch': (call: { body?: unknown }) => {
      on = (call.body as { on: boolean }).on;
      return { server: 'Charts', on };
    },
  },
  calls,
);
Object.assign(window, { __screenReview: { calls } });
createRoot(document.getElementById('root') as HTMLElement).render(
  <main className="mx-auto flex w-full max-w-4xl flex-col gap-sm p-panel">
    <header>
      <p className="m-0 text-meta text-muted">Settings / MCP servers</p>
      <h1 className="m-0 text-title font-semibold">Charts</h1>
      <p className="m-0 text-cell text-muted">Personal server · This machine</p>
    </header>
    <McpScreensPanel id="charts" client={client} />
  </main>,
);
