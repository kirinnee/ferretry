/**
 * The browser entry for THE MOVE PAGE OVER THE REAL LIST OF LOGINS: the real Move page of Ferrets with the real Runtimes panel in its
 * `ferrets.move-account` slot (`createMoveAccountPanel`), over fake data with made-up names. The ferret runs on `claude-studio`; the
 * list holds the other Claude logins that show every case a card has (most left, a long name, nearly spent, one to sign in again).
 *
 *   ?theme=<family>-<mode>    ?name=<ferret name>
 *   ?ready=none    no other login is ready: one needs a sign-in, one has no reading, one is spent
 */
import { useCallback, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChosenFerretAccount } from '@ferretry/core-ferrets/contract';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { FerretsClient } from '../../../../../../core/ferrets/app/lib/client.ts';
import type { AccountSlotField } from '../../../../../../core/ferrets/app/features/move/account-slot.tsx';
import { MovePage } from '../../../../../../core/ferrets/app/features/move/move-page.tsx';
import type { LiveRuntimesClient } from '../../../../app/lib/client.ts';
import { createMoveAccountPanel } from '../../../../app/views/account-picker-panels.tsx';
import { loginList, loginView, runtimeCatalog, runtimeView } from '../../../unit/app/support/picker.ts';
import { scripted } from '../../../unit/app/support/client.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const NAME = params.get('name') ?? 'Willow';
const NONE_READY = params.get('ready') === 'none';

const HOUR = 3_600_000;
const NOW = Date.now();

const LOGINS = [
  loginView('login-claude-studio', 'ready', { email: 'studio@example.test' }),
  loginView('login-claude-night', NONE_READY ? 'needs_sign_in' : 'ready', {
    email: 'a-very-long-account-name.for-the-night-reviews@studio.example.test',
  }),
  loginView('login-claude-again', 'needs_sign_in', { email: 'again@example.test' }),
  loginView('login-claude-low', 'ready', { email: 'low@example.test' }),
];
const sets = (id: string, label: string) => ({
  models: {
    catalog: {
      id: 'made-up',
      label: 'Made up',
      origin: 'built-in' as const,
      customIds: false,
      docs: 'docs/model-catalog.md',
    },
    default: id,
    choices: [
      { id, label, available: true, efforts: [] },
      { id: 'sonnet-5-5', label: 'Sonnet 5.5', available: true, efforts: [] },
      { id: 'haiku-5-5', label: 'Haiku 5.5', available: true, efforts: [] },
    ],
  },
});
const RUNTIMES = [
  runtimeView({ wrapper: 'claude-studio', ...sets('opus-5-6', 'Opus 5.6') }),
  runtimeView({
    wrapper: 'claude-night',
    label: 'Night shift reviews for the whole studio and long jobs',
    ...sets('opus-5-6', 'Opus 5.6'),
  }),
  runtimeView({ wrapper: 'claude-again', ...sets('sonnet-5-5', 'Sonnet 5.5') }),
  runtimeView({ wrapper: 'claude-low', label: 'Studio quick fixes', ...sets('haiku-5-5', 'Haiku 5.5') }),
];
const FEED = {
  at: new Date(NOW).toISOString(),
  stale: false,
  accounts: [
    { agent: 'login-claude-studio', fiveHourPercent: 13, fiveHourResetAt: NOW + 3 * 24 * HOUR },
    { agent: 'login-claude-night', fiveHourPercent: 40, fiveHourResetAt: NOW + 2 * HOUR },
    { agent: 'login-claude-again', fiveHourPercent: 20, fiveHourResetAt: NOW + 4 * HOUR },
    ...(NONE_READY
      ? [{ agent: 'login-claude-low', atLimit: true, fiveHourPercent: 100, fiveHourResetAt: NOW + HOUR }]
      : [{ agent: 'login-claude-low', fiveHourPercent: 93, fiveHourResetAt: NOW + HOUR }]),
  ],
};

const SUMMARY = {
  id: 'willow-1',
  name: NAME,
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  runtime: 'claude-studio',
  model: 'opus-5-6',
  folder: '/work/example',
  state: 'working',
  createdAt: '2026-11-01T08:00:00.000Z',
  stateAt: '2026-11-01T09:30:00.000Z',
};
const ferrets = {
  call: async <Answer,>(route: string): Promise<Answer> => {
    if (route === 'GET /v1/ferrets/:ferretId') return SUMMARY as Answer;
    throw new Error(`no route ${route}`);
  },
} as FerretsClient;

const runtimes = {
  ...scripted(
    { 'GET /v1/runtimes': runtimeCatalog(...RUNTIMES), 'GET /v1/logins': loginList(...LOGINS), 'GET /v1/usage': FEED },
    [],
  ),
  subscribe: () => () => undefined,
} as unknown as LiveRuntimesClient;

function Scene() {
  const [Panel] = useState(() => createMoveAccountPanel(runtimes));
  const Slot = Panel as unknown as (props: PanelProps & Record<string, unknown>) => React.ReactNode;
  const slot = useCallback(
    // The shell's own slot element and panel box: the page reads them to know the slot holds a working picker.
    (field: AccountSlotField) => (
      <div className="fy-slot" data-slot="ferrets.move-account">
        <div className="fy-panel">
          <Slot
            fallbackId={field.fallbackId}
            fallbackPlaceholder={field.fallbackPlaceholder}
            harness={field.harness}
            labelId={field.labelId}
            noAccounts={field.noAccounts}
            onChosen={field.onChosen as (chosen: ChosenFerretAccount | null) => void}
            onValueChange={field.onValueChange}
            subject="willow-1"
            value={field.value}
          />
        </div>
      </div>
    ),
    [Slot],
  );
  const page = useMemo(
    () => <MovePage client={ferrets} ferret="willow-1" onClose={() => undefined} slot={slot} />,
    [slot],
  );
  return (
    <div data-scene-ready="" style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      {page}
    </div>
  );
}

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<Scene />);
