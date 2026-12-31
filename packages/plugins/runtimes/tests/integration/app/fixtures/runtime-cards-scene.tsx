/**
 * The browser entry for "the runtime cards of New ferret", over fake data (made-up names) and the REAL panel: eight runtimes that show every
 * case a card has (most left, a long name, a long model, nothing read, a login to sign in again, one that renews itself, nearly spent, and
 * one that cannot start), inside a box of the width the query says (`?box=360`) so that the box, not the window, can be tried.
 *
 *   ?box=<px|full>   the width of the box that holds the cards
 *   &theme=<family>-<mode>
 */
import { useCallback, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChosenFerretAccount } from '@ferretry/core-ferrets/contract';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { LiveRuntimesClient } from '../../../../app/lib/client.ts';
import { createNewFerretAccountPanel } from '../../../../app/views/account-picker-panels.tsx';
import { loginList, loginView, runtimeCatalog, runtimeView } from '../../../unit/app/support/picker.ts';
import { scripted } from '../../../unit/app/support/client.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const box = params.get('box') ?? 'full';

const HOUR = 3_600_000;
const NOW = Date.now();

const LOGINS = [
  loginView('login-claude-studio', 'ready', { email: 'studio@example.test' }),
  loginView('login-claude-night', 'ready', {
    email: 'a-very-long-account-name.for-the-night-reviews@studio.example.test',
  }),
  loginView('login-codex-flash', 'ready', { email: 'flash@example.test' }),
  loginView('login-codex-spare', 'ready', { email: 'spare@example.test' }),
  loginView('login-claude-again', 'needs_sign_in', { email: 'again@example.test' }),
  loginView('login-claude-renews', 'refresh_due', { email: 'renews@example.test' }),
  loginView('login-claude-low', 'ready', { email: 'low@example.test' }),
  loginView('login-codex-out', 'ready', { email: 'out@example.test' }),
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
    choices: [{ id, label, available: true, efforts: [] }],
  },
});
const RUNTIMES = [
  runtimeView({ wrapper: 'claude-studio', ...sets('opus-5-6', 'Opus 5.6') }),
  runtimeView({
    wrapper: 'claude-night',
    label: 'The night shift review runtime of the whole studio, for long jobs',
    ...sets('opus-5-6', 'Opus 5.6'),
  }),
  runtimeView({ wrapper: 'codex-flash', ...sets('minimax-m3-1-flash-preview', 'MiniMax M3.1 Flash (preview)') }),
  runtimeView({ wrapper: 'codex-spare', ...sets('gpt-6-1', 'GPT 6.1') }),
  runtimeView({ wrapper: 'claude-again', ...sets('sonnet-5-5', 'Sonnet 5.5') }),
  runtimeView({ wrapper: 'claude-renews', ...sets('sonnet-5-5', 'Sonnet 5.5') }),
  runtimeView({ wrapper: 'claude-low', label: 'Studio quick fixes', ...sets('haiku-5-5', 'Haiku 5.5') }),
  runtimeView({ wrapper: 'codex-out', ...sets('gpt-6-1', 'GPT 6.1') }),
];

const FEED = {
  at: new Date(NOW).toISOString(),
  stale: false,
  accounts: [
    { agent: 'login-claude-studio', fiveHourPercent: 13, fiveHourResetAt: NOW + 3 * 24 * HOUR },
    { agent: 'login-claude-night', fiveHourPercent: 40, fiveHourResetAt: NOW + 2 * HOUR },
    { agent: 'login-codex-flash', fiveHourPercent: 55, fiveHourResetAt: NOW + 5 * HOUR },
    { agent: 'login-claude-again', fiveHourPercent: 20, fiveHourResetAt: NOW + 4 * HOUR },
    { agent: 'login-claude-renews', fiveHourPercent: 31, fiveHourResetAt: NOW + 4 * HOUR },
    { agent: 'login-claude-low', fiveHourPercent: 93, fiveHourResetAt: NOW + HOUR },
    { agent: 'login-codex-out', atLimit: true, retryAt: NOW + 6 * HOUR, fiveHourPercent: 100 },
  ],
};

function Cards() {
  const client = {
    ...scripted(
      {
        'GET /v1/runtimes': runtimeCatalog(...RUNTIMES),
        'GET /v1/logins': loginList(...LOGINS),
        'GET /v1/usage': FEED,
      },
      [],
    ),
    subscribe: () => () => undefined,
  } as unknown as LiveRuntimesClient;
  const [Panel] = useState(() => createNewFerretAccountPanel(client));
  const [value, setValue] = useState('');
  const onChosen = useCallback((_next: ChosenFerretAccount | null) => undefined, []);
  const Slot = Panel as unknown as (props: PanelProps & Record<string, unknown>) => React.ReactNode;
  return (
    <main style={{ boxSizing: 'border-box', padding: 16, width: box === 'full' ? '100%' : `${box}px` }}>
      <h1 style={{ fontSize: 20, margin: '0 0 8px' }}>New ferret</h1>
      <span id="runtime-label" style={{ display: 'block', fontWeight: 600, marginBottom: 8 }}>
        Runtime
      </span>
      <Slot
        fallbackId="runtime-field"
        fallbackPlaceholder="runtime"
        labelId="runtime-label"
        noAccounts={<p>No runtimes</p>}
        onChosen={onChosen}
        onValueChange={setValue}
        subject="new"
        value={value}
      />
    </main>
  );
}

const root = document.getElementById('root');
if (root === null) throw new Error('missing #root');
createRoot(root).render(<Cards />);
