/** THROWAWAY (never merged): the Plugins page as a person sees it, every state at once, over made-up data. ?theme=<family>-<mode>&view=ok|waiting|notice */
import type { PluginFacts } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { buildRows } from '../../../../app/plugins/lib/rows.ts';
import { FRESH, type SwitchState } from '../../../../app/plugins/lib/switch.ts';
import { PluginsSettingsView } from '../../../../app/plugins/plugins-settings.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'ok';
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
const rows = buildRows(
  [
    plugin('agenda', 'Agenda'),
    plugin('board', 'Board'),
    plugin('voice', 'Voice', { provides: ['speech'] }),
    plugin('speaker', 'Speaker', { needs: ['speech'] }),
    plugin('vault', 'Vault'),
    plugin('tidy', 'Tidy'),
    plugin('acme-helper', 'Acme helper'),
    plugin('warden', 'Warden'),
    plugin('kernel', 'Kernel', { core: true }),
    plugin('access', 'Access', { core: true }),
  ],
  new Map([
    ['agenda', true],
    ['board', true],
    ['voice', true],
    ['speaker', true],
    ['vault', true],
    ['tidy', true],
    ['acme-helper', true],
    ['warden', false],
    ['kernel', true],
    ['access', true],
  ]),
);
const facts = new Map<string, PluginFacts>([
  ['tidy', { id: 'tidy', version: '1.0.0', added: false, state: 'stopped', reason: 'it could not open its folder', sourceWords: 'Its screens run from this app.', source: 'app', hooksUnshown: [] }],
  ['speaker', { id: 'speaker', version: '1.0.0', added: false, state: 'running', screenProblem: 'update the app', sourceWords: 'Its screens run from the daemon.', source: 'daemon', hooksUnshown: [] }],
]);
const noop = () => undefined;
const waiting: SwitchState = { waiting: { board: 'off', warden: 'on' }, phase: 'idle' };
createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4" data-scene-ready="">
    <PluginsSettingsView
      rows={rows}
      state={view === 'waiting' ? waiting : FRESH}
      facts={facts}
      onConfirmHeld={noop}
      onSwitch={noop}
      onConfirm={noop}
      onCancel={noop}
      onRestart={noop}
      onDismiss={noop}
      {...(view === 'notice'
        ? {
            notice: (
              <p className="m-0 kt-panel p-panel text-ui">
                This machine&apos;s plugin list was not trusted. One plugin (Acme helper) is parked.
              </p>
            ),
          }
        : {})}
    />
  </div>,
);
