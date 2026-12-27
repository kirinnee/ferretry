/** THROWAWAY scene (never committed): the real project page on its Files tab over fake data, with the real file reader hook. */
import { RouterProvider } from '@ferretry/app/testing/router';
import { WithAppHooks } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { createFileReader } from '../../../../../../core/ferrets/app/features/files/project-file-reader.tsx';
import { FERRETS_FILE_READER_HOOK } from '@ferretry/core-ferrets/contract';
import { CONVERSATION_KEEP_WORDS_HOOK } from '@ferretry/plugin-conversation/contract';
import { ProjectInfoSchema } from '../../../../contract/index.ts';
import type { ProjectsClient } from '../../../../app/lib/client.ts';
import { ProjectDetailPage } from '../../../../app/views/project-detail.tsx';
import { answerFor, FILES, STATUS, statusOf, summaryOf } from '../../../unit/app/support/finder-fixtures.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const ID = '00000000-0000-4000-8000-000000000001';
const PROJECT = ProjectInfoSchema.parse({
  id: ID,
  name: 'lantern',
  path: '/fake/lantern',
  source: 'existing-folder',
  createdAt: '2026-08-01T10:00:00.000Z',
  lastActivity: new Date(Date.now() - 40_000).toISOString(),
  accounts: [],
  repos: [
    { path: '.', remote: 'https://github.com/fake-org/zinc', provider: 'github' },
    { path: 'argon', remote: 'https://github.com/fake-org/argon', provider: 'github' },
  ],
});
const PATHS = ['README.md', 'src/entry.ts', 'argon/lib/long.ts', 'config/private.pem', 'secrets/keys.txt'];
const LONG = Array.from({ length: 160 }, (_, i) => `export const row${i + 1} = ${i + 1}; // a line of a long file for the reader`).join('\n');
const refuse = (code: string) => Object.assign(new Error('refused'), { status: 403, code });
const kept: unknown[] = [];
(window as unknown as { __kept: unknown[] }).__kept = kept;

const client = {
  call: async (route: string, init?: { query?: Record<string, string> }) => {
    if (route === 'GET /v1/projects/:id/folder') return { present: true };
    if (route === 'GET /v1/projects') return [PROJECT];
    if (route === 'GET /v1/ferrets')
      return [
        { id: 'f2', name: 'plum', harness: 'codex', folder: '/fake/lantern', state: 'stopped', stateAt: '2026-08-01T10:00:00.000Z' },
        { id: 'f1', name: 'hayden', harness: 'claude', folder: '/fake/lantern', state: 'working', stateAt: '2026-08-06T10:00:00.000Z' },
        { id: 'f3', name: 'a-ferret-with-a-rather-long-callsign', harness: 'claude', folder: '/fake/lantern', state: 'idle', stateAt: '2026-08-05T10:00:00.000Z' },
      ];
    if (route === FILES) return answerFor(summaryOf(), init?.query?.q, Number(init?.query?.limit ?? 50), false, PATHS);
    if (route === STATUS) return statusOf(summaryOf());
    if (route === 'GET /v1/projects/:id/files/content') {
      const path = init?.query?.path ?? '';
      if (path === 'config/private.pem') throw refuse('project_file_private');
      if (path === 'secrets/keys.txt') throw refuse('project_folder_private');
      const content = path === 'argon/lib/long.ts' ? LONG : '# lantern\n\nA small project.\n\nRun it with `lantern start`.\n';
      return { path, size: content.length, content };
    }
    throw new Error(`no route ${route}`);
  },
  subscribe: () => () => undefined,
} as unknown as ProjectsClient;

const provided = {
  [FERRETS_FILE_READER_HOOK]: createFileReader(client as never),
  [CONVERSATION_KEEP_WORDS_HOOK]: { keep: (ferret: string, words: string) => void kept.push([ferret, words]) },
};
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-ready="" style={{ height: '100dvh' }}>
      <WithAppHooks provided={provided}>
        <RouterProvider>
          <ProjectDetailPage client={client} daemon="fake" projectId={ID} />
        </RouterProvider>
      </WithAppHooks>
    </div>,
  );
