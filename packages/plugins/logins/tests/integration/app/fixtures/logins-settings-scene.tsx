/**
 * The Logins settings tab over fake data, in a real browser fixture (r10 S13). One scene, chosen by `?view=`:
 *
 *   list    three logins (a Claude one, a switched-off one, a Codex one) and an environment login
 *   empty   a machine with no logins
 *   page    one signed-in login's own page
 *   env     an environment login's own page (its variables, its Test)
 *   needs   a login that needs signing in
 *   needs-codex  a Codex login that needs signing in; its sign-in answers with the link flow (C59 O8-1 review: the 604px panel)
 *   add     the add-a-login panel: the sign-in form and the provider tiles
 *
 *   ?tools=none  the machine has no harness CLI (L195)
 *   ?theme=<family>-<mode>   ?panel=<px>  the width of the Settings panel the tab sits in (default: fills the window)
 */
import { createRoot } from 'react-dom/client';
import { noteClientDaemon } from '@ferretry/app/testing/settings-shell';
import { SignInsTab } from '../../../../app/features/sign-ins-tab.tsx';
import { login, loginList } from '../../../unit/cli/fakes.ts';
import { scripted } from '../../../unit/app/support/client.ts';
import { codexFlow } from '../../../unit/app/support/harness-login.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'list';
const panel = Number(params.get('panel') ?? 0);
/** `?tools=none`: this machine has no harness CLI, so a login that nothing uses says what to install (L195). */
const noCli = params.get('tools') === 'none';

const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };

const needsSignIn = {
  word: 'needs_sign_in',
  label: 'Needs sign-in',
  reason: 'not_signed_in',
  explanation: 'Sign in once and every runtime that uses it can launch.',
  lastCheckInconclusive: false,
};

const glm = login({
  id: 'glm-env',
  store: 'environment',
  email: undefined,
  // `env-auto`: the key's only runtime is the one Runtimes made from it (no runtime file), as a new key login shows.
  usedBy: view === 'env-auto' ? ['glm-env'] : ['main'],
  ...(view === 'env-auto' ? { usedByDerived: ['glm-env'] } : {}),
  environment: {
    preset: { id: 'zai-glm', label: 'GLM / Z.ai', docs: 'https://docs.z.ai/devpack/tool/claude' },
    variables: [
      { name: 'ANTHROPIC_BASE_URL', kind: 'plain', value: 'https://api.z.ai/api/anthropic' },
      { name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', secrets: ['ZAI_API_KEY'], set: true },
    ],
    quotaSource: 'zai-coding-plan',
    missingSecrets: [],
    test: { available: true, spends: 'nothing', note: 'Reads your quota. Spends nothing.' },
  },
});

const agoIso = (hours: number): string => new Date(Date.parse('2026-11-01T10:00:00.000Z') - hours * 3_600_000).toISOString();
const restingStatus = { word: 'refresh_due', label: 'Resting', reason: 'access_expired_refreshable', explanation: 'The access token has expired. It renews itself the next time it is used.', lastCheckInconclusive: false };
const resting = [
  login({ id: 'claude-rest-a', email: 'ada@example.test', label: 'five hours refilled', status: restingStatus, usage: { at: agoIso(9), fiveHour: { usedPercent: 18, resetsAt: agoIso(5) }, weekly: { usedPercent: 99, resetsAt: agoIso(-60) } } }),
  login({ id: 'claude-rest-b', email: 'bea@example.test', label: 'both refilled', status: restingStatus, usage: { at: agoIso(200), fiveHour: { usedPercent: 18, resetsAt: agoIso(196) }, weekly: { usedPercent: 99, resetsAt: agoIso(40) } } }),
  login({ id: 'claude-rest-c', email: 'cy@example.test', label: 'never read', status: restingStatus, usage: { fiveHour: {}, weekly: {} } }),
];
const logins = [
  ...(view === 'resting' ? resting : []),
  login({ id: 'claude-personal', email: 'ada@example.test', label: 'personal', usedBy: ['main', 'review'] }),
  login({
    id: 'claude-work',
    email: 'ada@work.example.test',
    label: 'work',
    disabled: { source: 'login', reason: 'monthly spend limit reached', until: '2026-11-05T00:00:00.000Z' },
  }),
  glm,
  login({
    id: 'codex-main',
    harness: 'codex',
    harnesses: ['codex'],
    email: 'ada@example.test',
    usedBy: [],
    usage: { fiveHour: {}, weekly: {} },
  }),
  login({
    id: 'claude-slot',
    email: undefined,
    usedBy: [],
    status: needsSignIn,
    ...(noCli ? { cliMissing: true as const } : {}),
  }),
  // Only on its own view, so no other view's list or count changes.
  ...(view === 'needs-codex'
    ? [
        login({
          id: 'codex-slot',
          harness: 'codex',
          harnesses: ['codex'],
          email: undefined,
          usedBy: [],
          status: needsSignIn,
          ...(noCli ? { cliMissing: true as const } : {}),
        }),
      ]
    : []),
];

const presetOf = (id: string, label: string, group: string, harness = 'claude-code') => ({
  id,
  label,
  harness,
  group,
  summary: `${label} through its own endpoint.`,
  docs: 'https://docs.example.test',
  origin: 'built-in',
  variables: [
    {
      name: 'KEY',
      kind: 'secret',
      secret: `${id.toUpperCase().replace(/-/gu, '_')}_KEY`,
      required: true,
      allowEmpty: false,
      harnesses: [harness],
    },
  ],
  models: [],
  test: { available: true, spends: 'nothing', note: 'Free.' },
  quota: { source: 'none', note: 'n/a' },
  unverified: [],
  verified: '2026-10-16',
  offered: { available: true },
  halves: [{ harness, offered: { available: true }, models: [] }],
});

const presets = [
  presetOf('zai-glm', 'GLM / Z.ai', 'popular'),
  presetOf('openrouter', 'OpenRouter', 'popular'),
  presetOf('deepseek', 'DeepSeek', 'popular'),
  presetOf('kimi', 'Kimi', 'popular'),
  presetOf('minimax', 'MiniMax', 'popular'),
  presetOf('ollama', 'Ollama', 'self-hosted', 'codex'),
  presetOf('custom-gateway', 'Custom gateway', 'self-hosted'),
];

const shown = view === 'empty' ? [] : logins;
const target = {
  page: 'claude-personal',
  env: 'glm-env',
  'env-auto': 'glm-env',
  needs: 'claude-slot',
  'needs-codex': 'codex-slot',
}[view as 'page' | 'env' | 'env-auto' | 'needs' | 'needs-codex'];
window.history.replaceState({}, '', `${window.location.pathname}${window.location.search}`);
if (target !== undefined) window.location.hash = `#machines/box/sign-ins/${target}`;

const client = scripted({
  'GET /v1/logins': loginList(...shown),
  'GET /v1/grants': OPEN,
  // The Codex link sign-in the fixture "starts": waiting for the address the browser ends on.
  'POST /v1/logins/sign-in': () => codexFlow('awaiting-callback'),
  'GET /v1/logins/sign-in/:flowId': () => codexFlow('awaiting-callback'),
  'GET /v1/logins/presets': { presets },
  'POST /v1/logins/changes': (call: { body: unknown }) => ({
    id: 'chg1',
    change: call.body,
    summary: 'Remove login claude-personal',
    consequences: ['Its saved sign-in stays on this machine. To delete it, sign the login out before removing it.'],
    expiresAt: '2026-11-01T10:15:00.000Z',
    state: 'pending',
  }),
});

// The shell tells a half which machine its client is for; the runtime's name links to that machine's Runtimes page.
noteClientDaemon(client, 'box');

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="kt-chat-surface" style={{ position: 'fixed', inset: 0, overflow: 'auto', padding: 16 }}>
      <div style={{ maxWidth: 1_100, width: panel > 0 ? panel : undefined }}>
        <SignInsTab client={client} now={() => Date.parse('2026-11-01T10:00:00.000Z')} />
      </div>
    </div>,
  );
