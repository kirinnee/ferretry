/**
 * THROWAWAY (never merged), for the website: REAL Warden pieces over MADE-UP data.
 *   ?piece=overview         the real Warden page body, RULES ONLY (both layers off), cut after the counter block
 *   ?piece=login           the real "When a login runs out" card, three logins ticked
 *   ?theme=studio-light|studio-dark   ?hide=1  hides the small third line of each counter tile (a second variant)
 */
import { createRoot } from 'react-dom/client';
import { MoveToAnotherLogin } from '../../../../app/features/warden/form/login-runs-out.tsx';
import { WardenOverview } from '../../../../app/features/warden/warden-overview.tsx';
import { daemonConnection as wardenConnection } from '../../../../app/lib/machine.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../../../app/wire.ts';
import { ferretView } from '../../../support/app/ferrets.ts';
import { pickerAccount } from '../../../support/app/pickers.ts';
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
const piece = params.get('piece') ?? 'overview';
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
const history = [
  day('2026-10-27', { flags: 2, moved: counts(1) }),
  day('2026-10-28', { flags: 3, moved: counts(1), asked: counts(0, 1) }),
  day('2026-10-29', { flags: 4, moved: counts(2), asked: counts(0, 1) }),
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

// ---- "When a login runs out": three logins, ticked in this order
const accounts = [
  pickerAccount({ wrapper: 'claude-kai', displayName: 'Kai’s Claude' }),
  pickerAccount({ wrapper: 'claude-nova', displayName: 'Nova’s Claude' }),
  pickerAccount({ wrapper: 'codex-mika', displayName: 'Mika’s Codex' }),
];
const moveConfig = wardenConfig({
  autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true, when: ['rate_limited'], targets: ['claude-kai', 'claude-nova', 'codex-mika'] },
  accounts: [{ agent: 'claude-kai' }, { agent: 'claude-nova' }, { agent: 'codex-mika' }],
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <div data-shot="" style={{ background: 'var(--bg)', boxSizing: 'border-box', color: 'var(--fg)', width: '390px', padding: '16px 20px' }}>
    {piece === 'login' ? (
      <MoveToAnotherLogin errors={{} as never} onChange={() => undefined} runtimes={accounts} value={moveConfig} />
    ) : (
      <Screens>
        <WardenOverview {...(overviewProps() as never)} />
      </Screens>
    )}
  </div>,
);
