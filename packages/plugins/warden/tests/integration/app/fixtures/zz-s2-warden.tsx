/** THROWAWAY (never merged): real app piece for the website, segment 2, over MADE-UP data. */
import { createRoot } from 'react-dom/client';
import { WardenOverview } from '../../../../app/features/warden/warden-overview.tsx';
import { daemonConnection as wardenConnection } from '../../../../app/lib/machine.ts';
import { ferretView } from '../../../support/app/ferrets.ts';
import { Screens } from '../../../support/app/screens.tsx';
import {
  agendaItem,
  wardenAction,
  wardenAgenda,
  wardenConfig,
  wardenFlag,
  wardenInvestigation,
  wardenStatus,
} from '../../../support/app/warden.ts';
const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get("theme") ?? "studio-light";
const piece = params.get("piece") ?? "";
function Box({ name, children }: { readonly name: string; readonly children: React.ReactNode }) {
  return (
    <div data-shot={name} style={{ background: "var(--bg)", color: "var(--fg)", boxSizing: "border-box", width: "min(100%, 724px)", padding: "16px 20px" }}>
      {children}
    </div>
  );
}

// ---- (c)/(d) Warden
const NOW = Date.parse('2026-12-26T20:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const counts = (auto = 0, jev = 0, llm = 0, owner?: number) => ({ auto, jev, llm, ...(owner === undefined ? {} : { owner }) });
const day = (date: string, overrides: Record<string, unknown> = {}) => ({
  day: date, flags: 0, jevDecisions: 0, investigations: 0, jevUsd: 0, investigationUsd: 0,
  moved: counts(), cleared: counts(), stopped: counts(), asked: counts(), ...overrides,
});
const history = [
  day('2026-12-20', { flags: 4, moved: counts(1, 0, 0), cleared: counts(0, 3, 0) }),
  day('2026-12-21', { flags: 2, cleared: counts(0, 2, 0) }),
  day('2026-12-22', { flags: 6, moved: counts(2, 1, 0), cleared: counts(0, 4, 1) }),
  day('2026-12-23', { flags: 1, cleared: counts(0, 1, 0) }),
  day('2026-12-24', { flags: 3, moved: counts(1, 1, 0), cleared: counts(0, 2, 0) }),
  day('2026-12-25', { flags: 5, moved: counts(1, 2, 0), cleared: counts(0, 3, 1), stopped: counts(0, 0, 1) }),
  day('2026-12-26', { flags: 4, jevDecisions: 3, investigations: 1, moved: counts(2, 0, 0), cleared: counts(0, 3, 0), asked: counts(0, 1, 0, 1) }),
];
const known = [
  ferretView('sess-kai', { config: { name: 'Kai' } }),
  ferretView('sess-mika', { config: { name: 'Mika' } }),
  ferretView('sess-nova', { config: { name: 'Nova' } }),
  ferretView('sess-rex', { config: { name: 'Rex' } }),
];
const wardenProps = () => ({
  connection: wardenConnection({ daemonId: 'laptop' }),
  status: {
    status: 'ready' as const,
    view: wardenStatus({
      lastSweepAt: ago(1),
      history,
      spend: { day: '2026-12-26', jevUsd: 0.12, jevCapUsd: 0.25, investigationUsd: 0.4, investigationCapUsd: 2, pendingInvestigations: 0, capsHit: [], investigationsLastHour: 0, maxInvestigationsPerHour: 3 },
      savings: { day: '2026-12-26', flags: 4, jevDecisions: 3, jevSkips: 1, investigations: 1 },
      flags: [wardenFlag({ kind: 'agent_frozen', ferret: 'sess-rex', detail: 'no output for 25 minutes' })],
      investigations: [wardenInvestigation({ target: 'sess-rex', state: 'running' })],
      actions: [
        wardenAction({ ferret: 'sess-kai', action: 'restart', at: ago(14), by: 'warden', detail: 'Restarted it; its terminal had closed.' }),
        wardenAction({ ferret: 'sess-mika', action: 'failover', at: ago(52), by: 'warden', detail: 'Moved to a login with quota left; same chat, same task.' }),
        wardenAction({ ferret: 'sess-nova', action: 'approve_command', at: ago(95), by: 'jev', detail: 'Pressed Yes on a safe question: run the unit tests?' }),
        wardenAction({ ferret: 'sess-rex', action: 'nudge', at: ago(130), by: 'warden', detail: 'Asked it to report what it is waiting for.' }),
      ],
    }),
  },
  attention: {
    status: 'ready' as const,
    view: wardenAgenda({ generatedAt: ago(1), lastSweepAt: ago(1), items: [agendaItem({ ferret: 'sess-nova', subject: 'Which relay should the tests use?', waitingSince: ago(40) })] }),
  },
  ferrets: known,
  now: NOW,
  settingsHref: '/d/laptop/settings#warden',
  onNavigate: () => undefined,
  onSweep: () => undefined,
  onOpenReport: () => undefined,
});
createRoot(document.getElementById('root') as HTMLElement).render(
  <Box name="warden-overview">
    <Screens>
      <WardenOverview {...(wardenProps() as never)} />
    </Screens>
  </Box>,
);
