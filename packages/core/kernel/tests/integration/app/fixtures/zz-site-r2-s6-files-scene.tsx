/** THROWAWAY (website pictures): Settings > Files. The REAL list of setting files and the REAL "Edit as YAML" sheet over a made-up machine. ?view=list|edit */
import { createRoot } from 'react-dom/client';
import { ConfigFileEditor } from '../../../../app/config-files/editor.tsx';
import { ConfigFilesPanel } from '../../../../app/config-files/panel.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'list';
const DIRECTORY = '/home/kai/.ferretry/config';
const LIMITS = `# What a ferret may use of this machine.
fleet:
  cpuWeight: 50
  memoryHigh: 40G
  memoryMax: 90%
perFerret:
  cpuWeight: 100
  memoryHigh: 10G
  memoryMax: 12G
`;
const FILES = [
  ['kernel', 'machine.yaml'],
  ['ferrets', 'limits.yaml'],
  ['warden', 'warden.yaml'],
  ['agenda', 'agenda.yaml'],
  ['board', 'board.yaml'],
  ['browsers', 'browsers.yaml'],
  ['usage', 'usage.yaml'],
  ['conversation', 'conversation.yaml'],
  ['voice', 'voice.yaml'],
  ['lessons', 'learning.yaml'],
] as const;
const noop = () => undefined;
const client = {
  call: async (route: string) =>
    route === 'GET /v1/config/file'
      ? { path: 'limits.yaml', absolutePath: `${DIRECTORY}/limits.yaml`, exists: true, text: LIMITS, etag: 'site-etag-1', issues: [] }
      : {},
};
const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
createRoot(root).render(
  view === 'edit' ? (
    <ConfigFileEditor client={client as never} onChanged={noop} onClose={noop} path="limits.yaml" />
  ) : (
    <div className="mx-auto flex w-full max-w-3xl flex-col p-4" data-scene-ready="">
      <ConfigFilesPanel
        confirming={{}}
        discarding={{}}
        onConfirm={noop}
        onDiscard={noop}
        onEdit={noop}
        view={{ directory: DIRECTORY, files: FILES.map(([kind, path]) => ({ kind, path, state: 'ok' })), issues: [], pending: [] }}
        write={async () => undefined}
      />
    </div>
  ),
);
