/** THROWAWAY (website pictures): the REAL Settings > Plugins view over made-up rows. ?view=list|confirm|restart */
import { createRoot } from 'react-dom/client';
import { PluginsSettingsView } from '../../../../app/plugins/plugins-settings.tsx';
import { buildRows, type PluginRow } from '../../../../app/plugins/lib/rows.ts';
import { FRESH, type SwitchState } from '../../../../app/plugins/lib/switch.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'list';
const token = (name: string) => ({ name });
const plugin = (id: string, title: string, extra: { core?: boolean; needs?: string[]; provides?: string[] } = {}) => ({
  id, title, core: extra.core ?? false,
  manifest: { id, provides: Object.fromEntries((extra.provides ?? []).map(name => [name, token(name)])), needs: Object.fromEntries((extra.needs ?? []).map(name => [name, token(name)])) },
});
const rows: readonly PluginRow[] = buildRows(
  [
    plugin('voice', 'Voice', { provides: ['speech'] }),
    plugin('speaker', 'Speaker', { needs: ['speech'] }),
    plugin('warden', 'Warden'),
    plugin('board', 'Board'),
    plugin('agenda', 'Agenda'),
    plugin('browsers', 'Browsers'),
    plugin('terminals', 'Terminals'),
    plugin('loops', 'Loops'),
    plugin('kernel', 'Kernel', { core: true }),
    plugin('gate', 'Gate', { core: true }),
  ],
  new Map([['voice', true], ['speaker', true], ['warden', true], ['board', true], ['agenda', true], ['browsers', true], ['terminals', true], ['loops', false], ['kernel', true], ['gate', true]]),
);
const waiting: SwitchState = { waiting: { loops: 'on', terminals: 'off' }, phase: 'idle' };
const noop = () => undefined;
function Scene() {
  const common = { rows, state: FRESH, onSwitch: noop, onConfirm: noop, onConfirmHeld: noop, onCancel: noop, onRestart: noop, onDismiss: noop };
  if (view === 'restart') return <PluginsSettingsView {...common} state={waiting} />;
  if (view === 'confirm')
    return <PluginsSettingsView {...common} confirm={{ plugin: 'voice', to: 'off', sentence: 'Voice is needed by Speaker; turning it off stops them too', ids: ['speaker'] }} />;
  return <PluginsSettingsView {...common} />;
}
const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
createRoot(root).render(<div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4" data-scene-ready=""><Scene /></div>);
