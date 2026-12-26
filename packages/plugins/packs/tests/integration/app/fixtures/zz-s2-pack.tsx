/** THROWAWAY (never merged): real app piece for the website, segment 2, over MADE-UP data. */
import { PackSettingsSurface } from '../../../../app/features/pack/pack-settings.tsx';
import { RoutingPromptCard } from '../../../../app/features/pack/routing-prompt-card.tsx';
import type { MachinePack } from '../../../../app/features/pack/use-machine-pack.ts';
import { DEFAULT_PACK_CONFIG, type PackView } from '../../../../contract/index.ts';
import { ScreenHrefProvider } from '@ferretry/app';
import { IDLE_ROUTING_API, OWNER_VIEW } from '../../../unit/support/pack.ts';
import { noteClientDaemon } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get("theme") ?? "studio-light";
const piece = params.get("piece") ?? "";
function Box({ name, children }: { readonly name: string; readonly children: React.ReactNode }) {
  return (
    <div data-shot={name} style={{ background: "var(--bg)", color: "var(--fg)", boxSizing: "border-box", width: "min(100%, 724px)", padding: "12px" }}>
      {children}
    </div>
  );
}

// ---- (a) Pack: which model each job runs on
const PROMPT =
  'Planning, review and hard code → claude-opus-5-5 at max. Everyday work → claude-sonnet-5. Chores → claude-haiku-4-5. A second opinion → gpt-6-astra. Cheap bulk work → glm-5.3.';
const PACK_VIEW_SITE: PackView = {
  ...OWNER_VIEW,
  config: { ...DEFAULT_PACK_CONFIG, enabled: true },
  routing: { text: PROMPT, source: 'file' },
};
const packState: MachinePack = {
  read: { kind: 'ready', view: PACK_VIEW_SITE },
  saveConfig: async () => ({ kind: 'applied' }),
  ...IDLE_ROUTING_API,
};
const packClient = { daemon: 'laptop', call: async () => undefined };
noteClientDaemon(packClient, 'laptop');
const node =
  piece === 'choice' ? (
    <Box name="pack-model-choice">
      <ScreenHrefProvider href={() => undefined}>
        <PackSettingsSurface client={packClient as never} configFiles={{} as never} state={packState} />
      </ScreenHrefProvider>
    </Box>
  ) : (
    <Box name="pack-model-prompt">
      <ScreenHrefProvider href={() => undefined}>
        <RoutingPromptCard daemon="laptop" view={PACK_VIEW_SITE} state={packState} />
      </ScreenHrefProvider>
    </Box>
  );
createRoot(document.getElementById('root') as HTMLElement).render(node);
