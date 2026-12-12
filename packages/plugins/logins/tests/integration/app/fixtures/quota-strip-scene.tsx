/**
 * The logins strip under the composer (`QuotaReadout`) over the owner's own seven logins (batch 5, shot-8), in a box as wide as the
 * composer's status line: `?w=<px>`; `?theme=<family>-<mode>`. No daemon: the strip is handed the list it would have read.
 */
import { createRoot } from 'react-dom/client';
import { LoginStrip } from '../../../../app/features/quota-readout.tsx';
import { login } from '../../../unit/cli/fakes.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const width = Number(params.get('w') ?? '344');

const status = (word: string) => ({
  word,
  label: word,
  reason: 'access_current',
  explanation: 'x',
  lastCheckInconclusive: false,
});
const env = (id: string, preset: string, usage: Record<string, unknown>) =>
  login({
    id,
    store: 'environment',
    email: undefined,
    environment: { preset: { label: preset } },
    usage,
    status: status('ready'),
  });
const none = { fiveHour: {}, weekly: {} };
const NOW = Date.parse('2026-12-11T20:00:00.000Z');

const logins = [
  env('deepseek', 'DeepSeek', {
    fiveHour: {},
    weekly: {},
    provider: {
      source: 'x',
      via: 'endpoint',
      windows: [],
      balance: { amount: 102.87, currency: 'USD' },
      unverified: false,
      at: '2026-12-11T20:00:00.000Z',
    },
  }),
  login({ id: 'gmail', email: 'kirinnee97@gmail.com', usage: none }),
  env('minimax', 'MiniMax (Token Plan)', { fiveHour: { usedPercent: 2 }, weekly: { usedPercent: 0 } }),
  env('openrouter', 'OpenRouter', none),
  login({ id: 'terminal-claude', store: 'host', email: undefined, usage: none }),
  env('glm', 'GLM / Z.ai', { fiveHour: { usedPercent: 1 }, weekly: {} }),
  login({
    id: 'codex-kirin',
    harness: 'codex',
    harnesses: ['codex'],
    label: 'kirin',
    email: undefined,
    status: status('needs_sign_in'),
  }),
  login({ id: 'terminal-codex', harness: 'codex', harnesses: ['codex'], store: 'host', email: undefined, usage: none }),
];

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div style={{ padding: 16, paddingTop: 360, fontSize: 12, color: 'var(--faint)' }}>
      <div data-strip-box="" style={{ width }}>
        <LoginStrip logins={logins} now={NOW} />
      </div>
    </div>,
  );
