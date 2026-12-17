/**
 * The browser entry for Settings › Plugins over FAKE data (no daemon): the real view and the stylesheet that ships.
 *
 *   ?theme=<family>-<mode>
 *   ?view=list | restart | restarting | applied | confirm | held | problem
 */
import { createRoot } from 'react-dom/client';
import { PluginsSettingsView } from '../../../../app/plugins/plugins-settings.tsx';
import type { PluginRow } from '../../../../app/plugins/lib/rows.ts';
import { FRESH, type SwitchState } from '../../../../app/plugins/lib/switch.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'list';

const row = (
  id: string,
  title: string,
  purpose: string,
  on: boolean,
  neededBy: string[] = [],
  core = false,
): PluginRow => ({
  id,
  title,
  purpose,
  core,
  on,
  neededBy,
});

const rows: readonly PluginRow[] = [
  row('streaming', 'Live replies', 'Replies appear as they are written.', true),
  row('voice', 'Voice', 'Talk instead of type.', true, ['Speaker lock', 'Speaker']),
  row('speaker', 'Speaker', 'Knows whose voice is speaking.', true),
  row('warden', 'Warden', 'Watches ferrets for trouble and fixes it.', false),
  row('updates', 'Updates', 'Keeps this machine current, and restarts it.', true),
  row('kernel', 'Kernel', 'Starts everything and keeps the settings files.', true, [], true),
  row('gate', 'Gate', 'Checks every call before it runs.', true, [], true),
];

const waiting: SwitchState = { waiting: { streaming: 'off', warden: 'on' }, held: [], phase: 'idle' };
const noop = () => undefined;

function Scene() {
  const common = {
    rows,
    state: FRESH,
    onSwitch: noop,
    onConfirm: noop,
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
      return <PluginsSettingsView {...common} state={{ waiting: {}, held: [], phase: 'applied' }} />;
    case 'confirm':
      return (
        <PluginsSettingsView
          {...common}
          confirm={{
            plugin: 'voice',
            to: 'off',
            sentence: 'Voice is needed by Speaker lock and Speaker; turning it off stops them too',
            ids: ['speaker'],
          }}
        />
      );
    case 'held':
      return (
        <PluginsSettingsView
          {...common}
          state={{ waiting: {}, held: [{ plugin: 'warden', to: 'on', changes: ['turns warden on'] }], phase: 'idle' }}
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
