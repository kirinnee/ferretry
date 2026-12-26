/** THROWAWAY scene (never committed to a PR branch): the list card of one approval, over made-up files. ?mode=light|dark ?marks=1 */
import { createRoot } from 'react-dom/client';
import '../../../src/styles/index.css';
import { applyThemeAxes } from '../../../src/theme/preferences.ts';
import { HeldSetCard } from '../../../../core/kernel/app/config-files/held-set-request.tsx';

const params = new URLSearchParams(window.location.search);
const mode = params.get('mode') === 'dark' ? 'dark' : 'light';
applyThemeAxes(
  document.documentElement,
  { style: 'paint', palette: 'watercolour', keepPalette: false, mode, textScale: 'default' } as never,
  mode,
);
const made = 'Made by the ferret :wren (named by its session credential).';
const FILES = [
  { path: 'logins/demo-login.yaml', etag: 'e1', changes: ['a new login may be used by runtimes'], madeByLine: made },
  { path: 'profiles/demo-profile.yaml', etag: 'e2', changes: ['a profile may run tools without asking'], madeByLine: made },
  { path: 'runtimes/demo-runtime.yaml', etag: 'e3', changes: ['a runtime may spend up to 40 a day'], madeByLine: made },
  { path: 'models/demo-model.yaml', etag: 'e4', changes: ['a model costing up to 15 per million tokens'], madeByLine: made },
  { path: 'limits.yaml', etag: 'e5', changes: ['the daily spend cap is raised from 50 to 200'], madeByLine: made },
];
const client = { call: async () => ({}), subscribe: () => () => undefined } as never;
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div style={{ padding: 16, maxWidth: 720, margin: '0 auto' }} data-scene-ready>
      <HeldSetCard
        client={client}
        files={FILES as never}
        markOf={file => (params.get('marks') === '1' ? (file.path === 'limits.yaml' ? 'joined' : file.path === 'models/demo-model.yaml' ? 'edited' : undefined) : undefined)}
        onDone={() => undefined}
        onRefresh={() => undefined}
      />
    </div>,
  );
