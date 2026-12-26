/**
 * The browser entry for "every runtime has ONE name" over fake data and the REAL components, with invented people:
 *
 *   ?scene=list    Settings › Runtimes: the real Runtimes tab (two Claude logins that read alike, the first signed out, a Codex login, a key)
 *   ?scene=start   New ferret's runtime tiles: the real `new-ferret-account` panel over the same machine
 *   &theme=<family>-<mode>
 */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { RuntimesTab } from '../../../../app/features/fleet/runtimes/runtimes-tab.tsx';
import type { LiveRuntimesClient } from '../../../../app/lib/client.ts';
import { createNewFerretAccountPanel } from '../../../../app/views/account-picker-panels.tsx';
import { machine, READS, runtime, scripted } from '../../../unit/app/features/fleet/account-support.ts';
import type { Call } from '../../../unit/app/support/client.ts';
import { loginList, loginView, runtimeCatalog, runtimeView } from '../../../unit/app/support/picker.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'list';
const calls: Call[] = [];

const LOGINS = [
  loginView('login-claude-first', 'needs_sign_in', { email: 'first@studio.example' }),
  loginView('login-claude-second', 'ready', { email: 'second@studio.example' }),
  loginView('login-codex-one', 'ready', { harness: 'codex', harnesses: ['codex'], email: 'one@studio.example' }),
  loginView('glm', 'ready', {
    store: 'environment',
    environment: {
      preset: { id: 'zai', label: 'GLM / Z.ai', docs: 'https://example.test' },
      variables: [],
      quotaSource: 'none',
      missingSecrets: [],
      test: { available: false, reason: 'No test here.' },
    },
  } as never),
];

const SIGNED_OUT = { available: false, reason: 'Sign in first.' } as const;
const ROWS = [
  runtime({
    name: 'claude-first',
    credential: { id: 'login-claude-first', store: 'host', status: 'needs_sign_in' },
    launch: SIGNED_OUT,
  }),
  runtime({ name: 'claude-second', credential: { id: 'login-claude-second', store: 'host', status: 'ready' } }),
  runtime({
    name: 'codex-one',
    harness: 'codex',
    credential: { id: 'login-codex-one', store: 'host', status: 'ready' },
  }),
  runtime({ name: 'glm', credential: { id: 'glm', store: 'environment', status: 'ready' } }),
];

function List() {
  const shown = machine({ defaultRuntime: 'claude-second' });
  const client = scripted(
    {
      ...READS(),
      'GET /v1/runtimes': { format: 'present', runtimes: ROWS },
      'GET /v1/logins': loginList(...LOGINS),
      'GET /v1/runtimes/machine': shown,
    },
    calls,
  );
  return (
    <main style={{ margin: '0 auto', maxWidth: 720, padding: '12px 16px' }}>
      <RuntimesTab
        checking={false}
        client={client}
        machine={shown}
        machineName="studio-mac"
        onRefresh={() => undefined}
        onRetry={() => undefined}
        online
      />
    </main>
  );
}

function Start() {
  const client = {
    ...scripted(
      {
        'GET /v1/runtimes': runtimeCatalog(
          runtimeView({
            wrapper: 'claude-first',
            credential: { id: 'login-claude-first', store: 'host', status: 'needs_sign_in' },
            launch: SIGNED_OUT,
          }),
          runtimeView({
            wrapper: 'claude-second',
            credential: { id: 'login-claude-second', store: 'host', status: 'ready' },
          }),
          runtimeView({ wrapper: 'codex-one', credential: { id: 'login-codex-one', store: 'host', status: 'ready' } }),
        ),
        'GET /v1/logins': loginList(...LOGINS),
      },
      calls,
    ),
    subscribe: () => () => undefined,
  } as unknown as LiveRuntimesClient;
  const [Panel] = useState(() => createNewFerretAccountPanel(client));
  const [value, setValue] = useState('');
  const Slot = Panel as unknown as (props: PanelProps & Record<string, unknown>) => React.ReactNode;
  return (
    <form style={{ display: 'grid', gap: 12, margin: '0 auto', maxWidth: 560, padding: '16px' }}>
      <h1 style={{ fontSize: 20, margin: 0 }}>New ferret</h1>
      <label htmlFor="runtime-field" id="runtime-label" style={{ fontWeight: 600 }}>
        Runtime
      </label>
      <Slot
        fallbackId="runtime-field"
        fallbackPlaceholder="runtime"
        labelId="runtime-label"
        noAccounts={<p>No runtimes</p>}
        onChosen={() => undefined}
        onValueChange={setValue}
        subject="new"
        value={value}
      />
    </form>
  );
}

const root = document.getElementById('root');
if (root === null) throw new Error('missing #root');
createRoot(root).render(scene === 'list' ? <List /> : <Start />);
