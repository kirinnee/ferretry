/**
 * Scratch scene for pictures of the "Unsaved changes from <time>" state (never merged): the REAL FilesTab over a scripted
 * client, with a device door that already holds a draft of server.ts.
 *   ?theme=<family>-<mode>
 *   ?case=same      the draft was made from the version the file still has
 *   ?case=conflict  the file changed on the machine since
 *   ?case=removed   the machine now masks the file: the draft is removed and one line says so
 */
import type { DraftDoor, DraftRow } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { noteClientDrafts } from '../../../../../../app/src/storage/held-drafts.ts';
import { FilesTab } from '../../../../app/features/files/files-tab.tsx';
import '../../../../app/features/files/files.css';
import { fsClient, scopeOf } from '../../../unit/app/files/support/fs-client.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const kase = params.get('case') ?? 'same';

const FILE = `import { createServer } from 'node:http';

const MAX_BODY = 1_048_576; // 1 MiB
const routes = new Map<string, () => Promise<unknown>>();

export function start(port = 8080): void {
  const server = createServer(async (request, response) => {
    const route = routes.get(\`\${request.method} \${request.url}\`);
    response.end(JSON.stringify(route === undefined ? { error: 'not found' } : await route()));
  });
  server.listen(port);
}
`;
const V1 = 'a'.repeat(64);
const V2 = 'b'.repeat(64);
const PATH = 'server.ts';
const row: DraftRow = {
  baseVersion: V1,
  baseText: FILE,
  text: `${FILE}// TODO: reject bodies above MAX_BODY\n`,
  at: Date.now() - 14 * 60_000,
};
const rows = new Map<string, DraftRow>([[`work\n${PATH}`, row]]);
const door: DraftDoor = {
  keep: async (ferret, path, next) => void rows.set(`${ferret}\n${path}`, next) ?? true,
  read: async (ferret, path) => rows.get(`${ferret}\n${path}`),
  paths: async ferret =>
    [...rows.keys()].filter(key => key.startsWith(`${ferret}\n`)).map(key => key.slice(ferret.length + 1)),
  delete: async (ferret, path) => void rows.delete(`${ferret}\n${path}`),
};

const served =
  kase === 'conflict'
    ? { path: PATH, content: FILE.replace('1_048_576', '2_097_152'), version: V2 }
    : kase === 'removed'
      ? { path: PATH, content: FILE.replace('1_048_576', '••••'), redacted: true, readOnly: 'masked' as const }
      : { path: PATH, content: FILE, version: V1 };
const fixture = {
  listings: { '': { entries: [{ name: 'server.ts', type: 'file' as const, size: FILE.length }] } },
  files: { [PATH]: served },
};
const client = fsClient(() => fixture as never);
noteClientDrafts(client, door);
const scope = scopeOf(client, 'work');

createRoot(document.getElementById('root') as HTMLElement).render(
  <div style={{ display: 'flex', flexDirection: 'column', height: '100dvh' }} className="bg-bg text-fg">
    <FilesTab scope={scope} cwd="/work" />
  </div>,
);
