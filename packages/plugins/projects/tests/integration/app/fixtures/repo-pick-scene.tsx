/** THROWAWAY picture scene: the repository picker over a stand-in daemon; made-up names only. ?rows=special|thousand|plain */
import { createRoot } from 'react-dom/client';
import { RepositoryPicker } from '../../../../app/features/repository-pick/repository-picker.tsx';
import type { ProjectsClient } from '../../../../app/lib/client.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-dark';
const kind = params.get('rows') ?? 'plain';

const now = Date.now();
const repo = (id: number, owner: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  owner,
  name,
  private: id % 3 === 0,
  fork: false,
  archived: false,
  pushedAt: new Date(now - id * 86_400_000 * 2).toISOString(),
  defaultBranch: 'main',
  address: `https://github.com/${owner}/${name}`,
  affiliation: 'owner',
  ...extra,
});
const special = [
  repo(1, 'anna', 'evening-boats'),
  repo(2, 'anna', 'the-very-long-name-of-a-repository-that-keeps-going-on-and-on-and-on', { private: true, archived: true }),
  repo(3, 'anna', 'timetable'),
  repo(4, 'harbour-studio', 'timetable'),
  repo(5, 'anna', 'tide-tables', { canPush: false }),
  repo(6, 'anna', 'lantern', { sizeKb: 1_300_000 }),
  repo(7, 'anna', 'winter-garden'),
  repo(8, 'anna', 'quarterly-harbour-timetable-importer-service-for-the-evening-boats-v1', { private: true }),
  repo(9, 'anna', 'quarterly-harbour-timetable-importer-service-for-the-evening-boats-v2'),
];
const thousand = Array.from({ length: 1000 }, (_, i) => repo(i + 1, 'anna', `sketch-${i + 1}`));
const rows = kind === 'thousand' ? thousand : kind === 'special' ? special : special;
const answer = {
  account: 'github-1',
  login: 'anna',
  repositories: rows,
  complete: true,
  limit: 1000,
  search: false,
  readAt: new Date(now).toISOString(),
  organisations: [],
};
const client = { call: async () => answer } as unknown as ProjectsClient;
const accounts = {
  accounts: [{ id: 'github-1', login: 'anna', name: 'Anna Example' }],
  error: null,
  stepUp: false,
  reload: () => undefined,
  confirm: () => undefined,
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-[760px] p-4" data-scene-ready="">
      <h1 className="m-0 mb-4 font-semibold text-title">Which repositories belong here?</h1>
      <RepositoryPicker
        client={client}
        accounts={accounts as never}
        connectAccount={undefined}
        where="project"
        placement={{ kind: 'folder', folder: '~/work/evening-boats' }}
        context={{ here: new Set<number>(kind === 'special' ? [7] : []), onComputer: new Set<number>(kind === 'special' ? [6] : []), takenFolders: new Set<string>(kind === 'special' ? ['timetable'] : []) }}
        onAdd={() => undefined}
        onPasteLink={() => undefined}
      />
    </div>,
  );
