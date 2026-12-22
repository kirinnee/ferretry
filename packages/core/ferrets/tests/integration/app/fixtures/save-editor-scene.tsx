/**
 * Scratch scene for pictures of the Files-tab editor (never merged). The REAL FilesTab over a scripted client holding one
 * 30-line TypeScript file, and above it the shell's REAL SideTabRow whose file tab turns "unsaved" when a draft has text.
 *
 *   ?theme=<family>-<mode>
 *   ?scene=app        the Files tab (default)
 *   ?scene=closemany  the shell's bulk close question naming an unsaved file
 *   ?conflict=1       the first Save answers 409 with a ferret's edited copy
 */
import { DaemonCallError } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { useSyncExternalStore } from 'react';
import type { PhoneTab } from '../../../../../../app/src/shell/ferret-workspace-model.ts';
import { CloseManyAsk } from '../../../../../../app/src/shell/close-many-ask.tsx';
import { SideTabRow } from '../../../../../../app/src/shell/side-tab-row.tsx';
import { draftsFor } from '../../../../app/features/files/file-drafts.ts';
import { hasUnsaved } from '../../../../app/features/files/file-edit-model.ts';
import { FilesTab } from '../../../../app/features/files/files-tab.tsx';
import '../../../../app/features/files/files.css';
import { fsClient, scopeOf } from '../../../unit/app/files/support/fs-client.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'app';

const FILE = `import { createServer } from 'node:http';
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
const THEIRS = FILE.replace(
  'const MAX_BODY = 1_048_576; // 1 MiB',
  'const MAX_BODY = 2_097_152; // 2 MiB, raised by the ferret',
).replace("{ error: 'not found' }", "{ error: 'no such route', status: 404 }");
const V1 = 'a'.repeat(64);
const V2 = 'b'.repeat(64);
const PATH = 'server.ts';
const KEY = `ferrets.files:${PATH}`;

const fixture = {
  listings: {
    '': { entries: [{ name: 'server.ts', type: 'file' as const, size: FILE.length }] },
  },
  files: { [PATH]: { path: PATH, content: FILE, version: V1 } },
  save: () =>
    params.get('conflict') === '1'
      ? new DaemonCallError(409, 'changed', 'changed', { current: { content: THEIRS, version: V2 } })
      : { version: V2 },
};
const scope = scopeOf(
  fsClient(() => fixture as never),
  'work',
);

const Shell = () => {
  const drafts = draftsFor(scope, null);
  const snap = useSyncExternalStore(drafts.subscribe, drafts.snapshot, drafts.snapshot);
  const unsaved = [...snap.drafts].some(([, state]) => hasUnsaved(state));
  const tabs: PhoneTab[] = [
    { key: 'chat', label: 'Chat' },
    { key: 'terminals.terminals:a', label: 'dev server', opener: 'Kit', inUse: true },
    { key: KEY, label: 'server.ts', ...(unsaved ? { status: 'unsaved' as const } : {}) },
  ];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100dvh' }} className="bg-bg text-fg">
      <SideTabRow rowId="scene" tabs={tabs} active={KEY} onSelect={() => {}} choices={[]} onChoose={() => {}} />
      {scene === 'closemany' ? (
        <>
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <FilesTab scope={scope} cwd="/work" />
          </div>
          <CloseManyAsk
            named={[{ key: KEY, label: 'server.ts', status: 'unsaved' }]}
            quiet={[
              { key: 'chat', label: 'Chat' },
              { key: 'terminals.terminals:b', label: 'bash' },
            ]}
            onAnswer={() => {}}
          />
        </>
      ) : (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <FilesTab scope={scope} cwd="/work" />
        </div>
      )}
    </div>
  );
};

createRoot(document.getElementById('root') as HTMLElement).render(<Shell />);
