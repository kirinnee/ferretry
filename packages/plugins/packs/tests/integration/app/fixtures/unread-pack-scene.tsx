/** Throwaway scene: Settings > Pack mode with Jev deciding, so the Jev cap shows (invented values). ?theme=studio-light|studio-dark */
import { createRoot } from 'react-dom/client';
import { DEFAULT_PACK_CONFIG, type PackView } from '../../../../contract/index.ts';
import type { MachinePack } from '../../../../app/features/pack/use-machine-pack.ts';
import { PackSettingsSurface } from '../../../../app/features/pack/pack-settings.tsx';
import type { PacksClient } from '../../../../app/lib/client.ts';
import { IDLE_ROUTING_API, PACK_VIEW } from '../../../unit/support/pack.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view: PackView = { ...PACK_VIEW, config: { ...DEFAULT_PACK_CONFIG, enabled: true, decision: 'jev', jev: { usdPerDay: 1.5 } } };
const state: MachinePack = { read: { kind: 'ready', view }, saveConfig: async () => ({ kind: 'applied' }), ...IDLE_ROUTING_API };
const client = { call: async () => ({}), daemon: 'laptop' } as unknown as PacksClient;
const grow = document.createElement('style');
grow.textContent = 'html, body, #root { height: auto !important; overflow: visible !important; min-height: 0 !important; }';
document.head.append(grow);
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <main data-scene-ready="" style={{ padding: 16, maxWidth: 724 }}>
      <PackSettingsSurface client={client} configFiles={{} as never} state={state} />
    </main>,
  );
