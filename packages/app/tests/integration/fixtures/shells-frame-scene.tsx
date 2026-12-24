/** THROWAWAY: the REAL Shells Settings tab over a fake client that can say a kernel.config-changed frame (invented names). */
import { createRoot } from 'react-dom/client';
import { shellLoosens } from '../../../../plugins/shells/contract/index.ts';
import { createShellsSettings } from '../../../../plugins/shells/app/views/shells-settings.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const hash = (seed: string): string => `sha256-${seed.repeat(43).slice(0, 43)}=`;
const lock = (name: string) => ({
  format: 1,
  name,
  source: { kind: 'flake', ref: `github:example/shells/abc123#${name}`, rev: 'b'.repeat(40), narHash: hash('C') },
  resolvedAt: '2026-12-20T12:00:00Z',
  floating: false,
});
const row = (name: string, locked: boolean) => ({
  name,
  description: 'An invented shell.',
  kind: 'packages',
  locked,
  floating: false,
  ...(locked ? { narHash: hash('B') } : {}),
  build: locked ? 'built' : 'not-built',
  usedBy: [],
});
let shells = [row('default', true), row('web', true)];
const listeners = new Set<(frame: unknown) => void>();

const client = {
  call: async (route: string, init?: { body?: { name: string; item: { packages?: string[]; floating: boolean } } }) => {
    if (route === 'GET /v1/shells') return { shells };
    if (route === 'GET /v1/shells/nix') return { present: true, version: '2.24.0', path: '/nix/bin/nix' };
    if (route === 'POST /v1/shells/preview') return { name: init?.body?.name, lock: lock(init?.body?.name ?? '') };
    if (route === 'POST /v1/shells' && init?.body !== undefined)
      return { name: init.body.name, lock: lock(init.body.name), held: shellLoosens(undefined, init.body.item) };
    throw new Error(`not scripted: ${route}`);
  },
  subscribe: (_event: unknown, listener: (frame: unknown) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
// The owner presses Allow in the card over the page: the shell is in the file now.
(window as unknown as { __allow: (name: string) => void }).__allow = (name: string) => {
  shells = [...shells, row(name, false)];
  for (const listener of listeners) listener({ plugin: 'shells', path: `shells/${name}.yaml`, state: 'valid', etag: 'e1' });
};

const Tab = createShellsSettings(client as never);
createRoot(document.getElementById('root') as HTMLElement).render(
  <main className="fy-settings-page" style={{ padding: 16, maxWidth: 760 }}>
    <Tab {...({} as never)} />
  </main>,
);
