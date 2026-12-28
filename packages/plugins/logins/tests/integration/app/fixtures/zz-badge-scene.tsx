/** THROWAWAY (never committed): a Fireworks login's environment section at a phone's width, after a passed Test. */
import { createRoot } from 'react-dom/client';
import { noteClientDaemon } from '@ferretry/app/testing/settings-shell';
import type { LoginEnvironment } from '../../../../contract/index.ts';
import { scripted } from '../../../unit/app/support/client.ts';
import { EnvironmentSection } from '../../../unit/app/support/environment-section.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-dark';
const spent = params.get('spent') === 'one-token' ? 'one-token' : 'nothing';
const key = { kind: 'secret', secrets: ['FIREWORKS_API_KEY'], set: true } as const;
const environment: LoginEnvironment = {
  preset: { id: 'fireworks', label: 'Fireworks', docs: 'https://docs.fireworks.ai/tools-sdks/anthropic-compatibility' },
  variables: [
    { name: 'ANTHROPIC_AUTH_TOKEN', ...key },
    { name: 'ANTHROPIC_BASE_URL', kind: 'plain', value: 'https://api.fireworks.ai/inference' },
    { name: 'FIREWORKS_API_KEY', ...key, harness: 'codex' },
    { name: 'FIREWORKS_API_KEY', ...key, tool: 'opencode' },
  ],
  quotaSource: 'transcript-pricing',
  missingSecrets: [],
  test: { available: true, spends: spent === 'one-token' ? 'one-token' : 'nothing', note: 'Reads the model list.' },
};
const client = scripted({
  'POST /v1/logins/:loginId/test': {
    loginId: 'claude-fireworks',
    ok: true,
    code: 'ok',
    message: 'The provider accepted this login.',
    spent,
    at: '2026-12-28T08:00:00.000Z',
  },
});
noteClientDaemon(client, 'box');
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="kt-chat-surface" style={{ position: 'fixed', inset: 0, overflow: 'auto', padding: 16 }}>
      <EnvironmentSection loginId="claude-fireworks" environment={environment} client={client} online />
    </div>,
  );
