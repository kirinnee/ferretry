/**
 * THROWAWAY (never merged), for the website: the REAL Warden page body over MADE-UP data, RULES ONLY (both layers off), cut after the
 * counter block. Today's numbers add up: Flagged 4 = Moved 2 + Asked you 1 + Cleared 1 (Stopped 0).
 *   ?theme=studio-light|studio-dark   ?hide=1  hides the small third line of each counter tile (a second variant)
 */
import { createRoot } from 'react-dom/client';
import { WardenOverview } from '../../../../app/features/warden/warden-overview.tsx';
import { daemonConnection as wardenConnection } from '../../../../app/lib/machine.ts';
import { ferretView } from '../../../support/app/ferrets.ts';
import { Screens } from '../../../support/app/screens.tsx';
import { agendaItem, wardenAgenda, wardenConfig, wardenStatus } from '../../../support/app/warden.ts';

const params = new URLSearchParams(window.location.search);
{
  const name = params.get('theme') ?? 'studio-light';
  const root = document.documentElement;
  root.dataset.theme = name;
  root.dataset.style = 'studio';
  root.dataset.palette = 'studio';
  root.dataset.mode = name.endsWith('dark') ? 'dark' : 'light';
}
if (params.get('hide') === '1') {
  // The third line of each counter tile, hidden whole (nothing is rewritten): under Flagged it reads "Jev decided 0 · LLM
  // investigated 0" even with both layers off (warden-stats-model.ts `decidedBy`), and under the others it splits who acted ("● Auto 2").
  const style = document.createElement('style');
  style.textContent = 'body.f12 [data-warden-tiles] [data-stat] > :nth-child(3) { display: none !important; }';
  document.head.append(style);
  document.body.className += ' f12';
}

// ---- The Warden, rules only
const NOW = Date.parse('2026-10-29T20:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
/** Who acted: the rules (`auto`) and the owner; Jev and the LLM layer are off, so they are 0. */
const counts = (auto = 0, owner?: number) => ({ auto, jev: 0, llm: 0, ...(owner === undefined ? {} : { owner }) });
const day = (date: string, overrides: Record<string, unknown> = {}) => ({
  day: date,
  flags: 0,
  jevDecisions: 0,
  investigations: 0,
  jevUsd: 0,
  investigationUsd: 0,
  moved: counts(),
  cleared: counts(),
  stopped: counts(),
  asked: counts(),
  ...overrides,
});
// Every day's flags are its outcomes: 27th 2 = moved 1 + cleared 1; 28th 3 = moved 1 + cleared 1 + asked 1; today 4 = moved 2 + cleared 1 + asked 1.
const history = [
  day('2026-10-27', { flags: 2, moved: counts(1), cleared: counts(1) }),
  day('2026-10-28', { flags: 3, moved: counts(1), cleared: counts(1), asked: counts(0, 1) }),
  day('2026-10-29', { flags: 4, moved: counts(2), cleared: counts(1), asked: counts(0, 1) }),
];
const known = [
  ferretView('sess-kai', { config: { name: 'Kai' } }),
  ferretView('sess-mika', { config: { name: 'Mika' } }),
  ferretView('sess-nova', { config: { name: 'Nova' } }),
  ferretView('sess-rex', { config: { name: 'Rex' } }),
];
const config = wardenConfig({ layers: { jev: false, llm: false } });
const overviewProps = () => ({
  connection: wardenConnection({ daemonId: 'laptop' }),
  status: {
    status: 'ready' as const,
    view: wardenStatus({
      config,
      lastSweepAt: ago(1),
      history,
      flags: [],
      investigations: [],
      actions: [],
    }),
  },
  attention: {
    status: 'ready' as const,
    view: wardenAgenda({
      generatedAt: ago(1),
      lastSweepAt: ago(1),
      items: [agendaItem({ ferret: 'sess-nova', subject: 'Which relay should the tests use?', waitingSince: ago(40) })],
    }),
  },
  ferrets: known,
  now: NOW,
  settingsHref: '/d/laptop/settings#warden',
  onNavigate: () => undefined,
  onSweep: () => undefined,
  onOpenReport: () => undefined,
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <div data-shot="" style={{ background: 'var(--bg)', boxSizing: 'border-box', color: 'var(--fg)', width: '390px', padding: '16px 20px' }}>
    <Screens>
      <WardenOverview {...(overviewProps() as never)} />
    </Screens>
  </div>,
);
