/** THROWAWAY (never merged): real pieces of the app for the website, segment 2 (sub-ferrets), over MADE-UP data. ?piece=prompt|choice|move|warden|system|budgets&theme=studio-light|studio-dark */
import { PackSettingsSurface } from '../../../../app/features/pack/pack-settings.tsx';
import { RoutingPromptCard } from '../../../../app/features/pack/routing-prompt-card.tsx';
import type { MachinePack } from '../../../../app/features/pack/use-machine-pack.ts';
import { DEFAULT_PACK_CONFIG, type PackView } from '../../../../contract/index.ts';
import { ChatShell } from '../../../unit/support/chat-shell.tsx';
import { IDLE_ROUTING_API, OWNER_VIEW } from '../../../unit/support/pack.ts';
import { noteClientDaemon } from '@ferretry/app/testing/settings-shell';
import { revealFold } from '@ferretry/app/ui';
import { createRoot } from 'react-dom/client';
import { MoveToAnotherLogin } from '../../../../../warden/app/features/warden/form/login-runs-out.tsx';
import { WardenOverview } from '../../../../../warden/app/features/warden/warden-overview.tsx';
import { daemonConnection as wardenConnection } from '../../../../../warden/app/lib/machine.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../../../../warden/app/wire.ts';
import { ferretView } from '../../../../../warden/tests/support/app/ferrets.ts';
import { pickerAccount } from '../../../../../warden/tests/support/app/pickers.ts';
import { Screens } from '../../../../../warden/tests/support/app/screens.tsx';
import {
  agendaItem,
  wardenAction,
  wardenAgenda,
  wardenConfig,
  wardenFlag,
  wardenInvestigation,
  wardenStatus,
} from '../../../../../warden/tests/support/app/warden.ts';
import { SystemPage } from '../../../../../usage/app/features/system/system-page.tsx';
import { BudgetsSettings } from '../../../../../usage/app/features/settings/budgets-settings.tsx';
import { insightsTimeZonePreference } from '../../../../../usage/app/lib/insights-time-zone.ts';
import { fakeClient } from '../../../../../usage/tests/unit/app/support/client.ts';
import { daemonConnection } from '../../../../../usage/tests/unit/app/support/shell.ts';
import { strainedView } from '../../../../../usage/tests/unit/app/support/system-view.ts';
import { LoginBudgetSchema } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const piece = params.get('piece') ?? 'prompt';

/** The shot box: the real panel's own column (a Settings panel is about 724 px at a laptop window), the app's background. */
function Box({ name, children }: { readonly name: string; readonly children: React.ReactNode }) {
  return (
    <div
      data-shot={name}
      style={{ background: 'var(--bg)', color: 'var(--fg)', boxSizing: 'border-box', width: 'min(100%, 724px)', padding: '12px' }}
    >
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
      flags: [wardenFlag({ kind: 'agent_frozen', ferret: 'sess-rex', detail: 'no output for 25 minutes' })],
      investigations: [wardenInvestigation({ target: 'sess-rex', state: 'running' })],
      actions: [
        wardenAction({ ferret: 'sess-kai', action: 'restart', at: ago(14), by: 'warden', detail: 'Restarted it; its terminal had closed.' }),
        wardenAction({ ferret: 'sess-mika', action: 'move', at: ago(52), by: 'warden', detail: 'Moved to a login with quota left; same chat, same task.' }),
        wardenAction({ ferret: 'sess-nova', action: 'resume', at: ago(95), by: 'jev', detail: 'Answered a safe question so it could carry on.' }),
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
const accounts = [
  pickerAccount({ wrapper: 'claude-kai', displayName: 'Kai’s Claude' }),
  pickerAccount({ wrapper: 'claude-nova', displayName: 'Nova’s Claude' }),
  pickerAccount({ wrapper: 'codex-mika', displayName: 'Mika’s Codex' }),
];
const moveConfig = wardenConfig({
  autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true, when: ['rate_limited'], targets: ['claude-nova', 'claude-kai'] },
  accounts: [{ agent: 'claude-kai' }, { agent: 'claude-nova' }],
});

// ---- (e) limits
const period = (over: Record<string, unknown> = {}) => ({
  trigger: 40, hard: 60, spentUsd: 12.4, level: 'ok',
  startsAt: '2026-12-26T08:00:00.000Z', resetsAt: '2026-12-27T08:00:00.000Z', ...over,
});
const budget = (over: Record<string, unknown> = {}) =>
  LoginBudgetSchema.parse({
    timeZone: 'America/Los_Angeles', timeZoneSet: true, daily: period(),
    weekly: period({ trigger: 200, hard: 300, spentUsd: 150.01, resetsAt: '2026-12-28T08:00:00.000Z' }),
    level: 'ok', unpriced: 0, measured: true, ...over,
  });
const STANDING = [
  { login: 'claude-kai', budget: budget() },
  { login: 'claude-nova', budget: budget({ level: 'over_trigger', daily: period({ level: 'over_trigger', spentUsd: 47.3 }) }) },
  { login: 'codex-mika', budget: budget({ daily: period({ spentUsd: 3.1 }), weekly: period({ trigger: 200, hard: 300, spentUsd: 41.2, resetsAt: '2026-12-28T08:00:00.000Z' }) }) },
];
const budgetsClient = () => {
  const limits = Object.fromEntries(STANDING.map(e => [e.login, { daily: { trigger: e.budget.daily?.trigger, hard: e.budget.daily?.hard }, weekly: { trigger: e.budget.weekly?.trigger, hard: e.budget.weekly?.hard } }]));
  const client = fakeClient({
    'GET /v1/logins': {
      format: 1, machine: 'studio',
      logins: [
        sampleLogin('claude-kai', { label: 'Kai’s Claude' }),
        sampleLogin('claude-nova', { label: 'Nova’s Claude' }),
        sampleLogin('codex-mika', { label: 'Mika’s Codex', harness: 'codex', harnesses: ['codex'] }),
      ],
    },
    'GET /v1/usage/budgets': { budgets: STANDING, limits, timeZone: 'America/Los_Angeles', etag: 'e1' },
    'GET /v1/config/file': { path: 'usage.yaml', exists: true, text: 'timeZone: America/Los_Angeles\n', etag: 'e1' },
  });
  const noop = () => () => undefined;
  return Object.assign(client, { subscribe: noop }) as typeof client;
};

async function render(): Promise<React.ReactNode> {
  switch (piece) {
    case 'prompt':
      return (
        <Box name="pack-model-prompt">
          <ChatShell>
            <RoutingPromptCard daemon="laptop" view={PACK_VIEW_SITE} state={packState} />
          </ChatShell>
        </Box>
      );
    case 'choice':
      return (
        <Box name="pack-model-choice">
          <ChatShell>
            <PackSettingsSurface client={packClient as never} configFiles={{} as never} state={packState} />
          </ChatShell>
        </Box>
      );
    case 'move':
      return (
        <Box name="login-switch-move">
          <MoveToAnotherLogin value={moveConfig} errors={{} as never} runtimes={accounts} onChange={() => undefined} />
        </Box>
      );
    case 'warden':
      return (
        <Box name="warden-overview">
          <Screens>
            <WardenOverview {...(wardenProps() as never)} />
          </Screens>
        </Box>
      );
    case 'system':
      await insightsTimeZonePreference.write('America/Los_Angeles');
      for (const id of ['system-ferrets', 'system-waiting']) revealFold('system', id);
      return (
        <Box name="limits-system">
          <SystemPage
            client={fakeClient({ 'GET /v1/usage/system': () => strainedView() })}
            connection={daemonConnection({ daemonId: 'laptop' })}
            onNavigate={() => undefined}
            pollMs={3_600_000}
          />
        </Box>
      );
    default:
      return (
        <Box name="limits-budgets">
          <BudgetsSettings client={budgetsClient()} connection={daemonConnection({ daemonId: 'studio' })} deviceTimeZone="America/Los_Angeles" />
        </Box>
      );
  }
}

void render().then(node => createRoot(document.getElementById('root') as HTMLElement).render(node));
