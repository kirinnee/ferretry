/**
 * The browser entry for P3's visible parts over fake data (fake machine names, no daemon, no real frame): the Settings group
 * for the home machine and the plugin-layout switch, the overlay corner boxes, and the plugin layout with its bar.
 *
 *   ?theme=<family>-<mode>
 *   ?scene=settings|settings-one|overlays|layout|fallback
 */
import { createRoot } from 'react-dom/client';
import { HomeMachine } from '../../../src/hooks/home-machine.ts';
import { PluginLayoutHost } from '../../../src/hooks/layout-host.tsx';
import { OverlayLayer } from '../../../src/hooks/overlay-layer.tsx';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import { HomeMachineSettings } from '../../../src/shell/device-home-machine.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'settings';

const machine = (daemon: string, name: string) =>
  ({ daemon, machine: name, address: `https://${daemon}.example.test`, pairedAt: 1, lastSelectedAt: 1 }) as never;
const names =
  scene === 'settings-one'
    ? { a: 'Work laptop' }
    : {
        a: 'Work laptop',
        b: 'Home server with a very long machine name',
        c: 'The old desktop in the garage that nobody has renamed',
        d: 'Cloud build box 04',
      };
const daemons = Object.entries(names).map(([id, name]) => machine(id, name));
const home = new HomeMachine(null, () => Object.keys(names));
if (scene !== 'settings') home.choose('a');
home.setLayoutOn(scene === 'layout' || scene === 'fallback');

const overlay = (id: string, corner: string, width: number, height: number) => ({ id, corner, width, height });
const plugin = (id: string, hooks: object) =>
  ({
    entry: { id },
    resolution: { kind: 'fetched', hash: 'x', code: 'x', from: 'daemon' },
    described: { title: `${id} title`, panels: [], hooks },
  }) as never;
const layout = {
  id: 'wide',
  tree: {
    kind: 'split',
    axis: 'row',
    children: [
      { weight: 2, node: { kind: 'view', plugin: 'board', view: 'main', surface: 'screen' } },
      { node: { kind: 'view', plugin: 'notes', view: 'side', surface: 'panel' } },
    ],
  },
};
const plugins =
  scene === 'overlays'
    ? [
        plugin('notes', {
          overlays: [
            overlay('a', 'top-right', 200, 80),
            overlay('b', 'bottom-right', 480, 360),
            overlay('c', 'bottom-left', 160, 60),
          ],
        }),
      ]
    : scene === 'fallback'
      ? []
      : [plugin('notes', { layout })];

const runtime = {
  home,
  loading: {
    subscribe: () => () => undefined,
    version: () => 0,
    plugins: (daemon: string) => (daemon === 'a' ? plugins : []),
  },
  surfaces: [
    { id: 'board', manifest: { ui: { screens: [{ id: 'main' }], panels: [] } } },
    { id: 'notes', manifest: { ui: { screens: [], panels: [{ id: 'side' }] } } },
  ],
  uiHidden: () => false,
  blockedLine: () => undefined,
  daemons: { groups: () => [{ machine: 'all', daemons }], snapshot: () => ({ daemons, selected: null }) },
  subscribe: () => () => undefined,
  version: () => 0,
};
const model = { runtime } as unknown as ShellModel;

const Box = ({ label }: { readonly label: string }) => (
  <div
    className="h-full min-h-[120px] rounded-control border border-border-soft bg-surface-2 p-3 text-meta"
    data-leaf=""
  >
    {label}
  </div>
);

createRoot(document.getElementById('root') as HTMLElement).render(
  <ShellContext.Provider value={model}>
    <div className="mx-auto flex min-h-screen max-w-[900px] flex-col gap-4 p-3" data-case={scene}>
      {scene.startsWith('settings') ? <HomeMachineSettings /> : null}
      {scene === 'overlays' ? (
        <>
          <p data-page="">The page under the overlays.</p>
          <OverlayLayer draw={overlayBox => <Box label={`${overlayBox.plugin}.${overlayBox.decl.id}`} />} />
        </>
      ) : null}
      {scene === 'layout' || scene === 'fallback' ? (
        <PluginLayoutHost
          daemon="a"
          draw={node => <Box label={`${node.plugin}.${node.view}`} />}
          route={{ kind: 'screen', daemon: 'a', screen: 'main', params: {} } as never}
        >
          <p data-normal="">The normal page.</p>
        </PluginLayoutHost>
      ) : null}
    </div>
  </ShellContext.Provider>,
);
