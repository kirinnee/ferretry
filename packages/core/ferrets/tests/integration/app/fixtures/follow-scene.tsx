/**
 * Scratch scene for pictures of an open file following a ferret (never merged). The REAL FilesTab over a scripted client whose
 * file a test changes from outside (`window.__setDisk(content, version)`), as a ferret writing it would.
 */
import { createRoot } from 'react-dom/client';
import { FilesTab } from '../../../../app/features/files/files-tab.tsx';
import '../../../../app/features/files/files.css';
import { fsClient, scopeOf } from '../../../unit/app/files/support/fs-client.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

export const FILE = `import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface Route {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly handler: (request: IncomingMessage) => Promise<unknown>;
}

const MAX_BODY = 1_048_576; // 1 MiB
const routes = new Map<string, Route>();

export function register(route: Route): void {
  routes.set(\`\${route.method} \${route.path}\`, route);
}

async function send(response: ServerResponse, status: number, body: unknown): Promise<void> {
  const text = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': text.length });
  response.end(text);
}

export function start(port = 8080): void {
  const server = createServer(async (request, response) => {
    const route = routes.get(\`\${request.method} \${request.url}\`);
    if (route === undefined) return void send(response, 404, { error: 'not found' });
    try {
      await send(response, 200, await route.handler(request));
    } catch (error) {
      await send(response, 500, { error: String(error) });
    }
  });
  server.listen(port, () => console.log(\`listening on \${port}\`));
}
`;
(window as unknown as { __file: string }).__file = FILE;
const PATH = 'server.ts';
const fixture = {
  listings: { '': { entries: [{ name: PATH, type: 'file' as const, size: FILE.length }] } },
  files: { [PATH]: { path: PATH, content: FILE, version: 'a'.repeat(64) } } as Record<string, unknown>,
  save: () => new Error('never saved by a follow'),
};
(window as unknown as { __setDisk: (content: string, version: string) => void }).__setDisk = (content, version) => {
  fixture.files = { [PATH]: { path: PATH, content, version } };
};
const scope = scopeOf(fsClient(() => fixture as never), 'work');

createRoot(document.getElementById('root') as HTMLElement).render(
  <div style={{ display: 'flex', flexDirection: 'column', height: '100dvh' }} className="bg-bg text-fg">
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <FilesTab scope={scope} cwd="/work" />
    </div>
  </div>,
);
