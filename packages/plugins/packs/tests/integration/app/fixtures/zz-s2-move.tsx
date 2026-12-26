/** THROWAWAY (never merged): real app piece for the website, segment 2, over MADE-UP data. */
import { createRoot } from 'react-dom/client';
import { MoveToAnotherLogin } from '../../../../../warden/app/features/warden/form/login-runs-out.tsx';
import { DEFAULT_WARDEN_CONFIG } from '../../../../../warden/app/wire.ts';
import { pickerAccount } from '../../../../../warden/tests/support/app/pickers.ts';
import {
  agendaItem,
  wardenAction,
  wardenAgenda,
  wardenConfig,
  wardenFlag,
  wardenInvestigation,
  wardenStatus,
} from '../../../../../warden/tests/support/app/warden.ts';
const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get("theme") ?? "studio-light";
const piece = params.get("piece") ?? "";
function Box({ name, children }: { readonly name: string; readonly children: React.ReactNode }) {
  return (
    <div data-shot={name} style={{ background: "var(--bg)", color: "var(--fg)", boxSizing: "border-box", width: "min(100%, 724px)", padding: "12px" }}>
      {children}
    </div>
const accounts = [
  pickerAccount({ wrapper: 'claude-kai', displayName: 'Kai’s Claude' }),
  pickerAccount({ wrapper: 'claude-nova', displayName: 'Nova’s Claude' }),
  pickerAccount({ wrapper: 'codex-mika', displayName: 'Mika’s Codex' }),
];
const moveConfig = wardenConfig({
  autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true, when: ['rate_limited'], targets: ['claude-nova', 'claude-kai'] },
  accounts: [{ agent: 'claude-kai' }, { agent: 'claude-nova' }],
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <Box name="login-switch-move">
    <MoveToAnotherLogin value={moveConfig} errors={{} as never} runtimes={accounts} onChange={() => undefined} />
  </Box>,
);
