/**
 * The browser entry for Settings › Plugins over FAKE data (no daemon): the real view and the stylesheet that ships.
 *
 *   ?theme=<family>-<mode>
 *   ?view=list | restart | restarting | applied | confirm | held | problem
 */
import { createRoot } from 'react-dom/client';
import { PluginsSettingsView } from '../../../../app/plugins/plugins-settings.tsx';
import { buildRows, type PluginRow } from '../../../../app/plugins/lib/rows.ts';
import { FRESH, type SwitchState } from '../../../../app/plugins/lib/switch.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'list';

const token = (name: string) => ({ name });
const plugin = (id: string, title: string, extra: { core?: boolean; needs?: string[]; provides?: string[] } = {}) => ({
  id,
  title,
  core: extra.core ?? false,
  manifest: {
    id,
    provides: Object.fromEntries((extra.provides ?? []).map(name => [name, token(name)])),
    needs: Object.fromEntries((extra.needs ?? []).map(name => [name, token(name)])),
  },
});

// The rows are built the way the screen builds them (who needs whom from the manifests), so every name on the page,
// in the list and in the confirm step, is the same title.
const rows: readonly PluginRow[] = buildRows(
  [
    plugin('streaming', 'Live replies'),
    plugin('voice', 'Voice', { provides: ['speech'] }),
    plugin('speaker', 'Speaker', { needs: ['speech'] }),
    plugin('warden', 'Warden'),
    plugin('updates', 'Updates'),
    plugin('kernel', 'Kernel', { core: true }),
    plugin('gate', 'Gate', { core: true }),
    ...(view === 'signs'
      ? [
          plugin('git-accounts', 'Git accounts'),
          plugin('codex', 'Install Codex'),
          plugin('claude-code', 'Claude Code'),
          plugin('long', 'A made-up plugin whose name is very long and keeps on going past the edge of a phone'),
        ]
      : []),
  ],
  new Map([
    ['streaming', true],
    ['voice', true],
    ['speaker', true],
    ['warden', false],
    ['updates', true],
    ['kernel', true],
    ['gate', true],
    ['git-accounts', true],
    ['codex', true],
    ['claude-code', false],
    ['long', true],
  ]),
);

const waiting: SwitchState = { waiting: { streaming: 'off', warden: 'on' }, phase: 'idle' };
const noop = () => undefined;

function Scene() {
  const common = {
    rows,
    state: FRESH,
    onSwitch: noop,
    onConfirm: noop,
    onConfirmHeld: noop,
    onCancel: noop,
    onRestart: noop,
    onDismiss: noop,
  };
  switch (view) {
    case 'restart':
      return <PluginsSettingsView {...common} state={waiting} />;
    case 'restarting':
      return <PluginsSettingsView {...common} state={{ ...waiting, phase: 'restarting' }} />;
    case 'applied':
      return <PluginsSettingsView {...common} state={{ waiting: {}, phase: 'applied' }} />;
    case 'confirm':
      return (
        <PluginsSettingsView
          {...common}
          confirm={{
            plugin: 'voice',
            to: 'off',
            sentence: 'Voice is needed by Speaker; turning it off stops them too',
            ids: ['speaker'],
          }}
        />
      );
    case 'held':
      return (
        <PluginsSettingsView
          {...common}
          state={{
            waiting: {},
            held: {
              etag: 'e1',
              changes: ['turns work on (Board, Agenda and Topics start)', 'turns voice on'],
              madeBy:
                "Made by your own save, together with an earlier change whose maker is not known (a hand edit, or a write outside Ferretry's agent door). Waiting before your save: “turns voice on”.",
            },
            phase: 'idle',
          }}
        />
      );
    case 'problem':
      return (
        <PluginsSettingsView
          {...common}
          problem="Kernel is a core piece; core pieces cannot be turned on or off"
          restartProblem="Restart it on the machine: fy daemon restart"
          state={waiting}
        />
      );
    default:
      return <PluginsSettingsView {...common} />;
  }
}

const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
createRoot(root).render(
  <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4" data-scene-ready="">
    <Scene />
  </div>,
);
