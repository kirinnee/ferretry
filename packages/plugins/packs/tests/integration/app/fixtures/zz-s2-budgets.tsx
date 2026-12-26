/** THROWAWAY (never merged): real app piece for the website, segment 2, over MADE-UP data. */
import { createRoot } from 'react-dom/client';
import { BudgetsSettings } from '../../../../../usage/app/features/settings/budgets-settings.tsx';
import { fakeClient } from '../../../../../usage/tests/unit/app/support/client.ts';
import { daemonConnection } from '../../../../../usage/tests/unit/app/support/shell.ts';
import { LoginBudgetSchema } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get("theme") ?? "studio-light";
const piece = params.get("piece") ?? "";
function Box({ name, children }: { readonly name: string; readonly children: React.ReactNode }) {
  return (
    <div data-shot={name} style={{ background: "var(--bg)", color: "var(--fg)", boxSizing: "border-box", width: "min(100%, 724px)", padding: "12px" }}>
      {children}
    </div>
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

createRoot(document.getElementById('root') as HTMLElement).render(
  <Box name="limits-budgets">
    <BudgetsSettings client={budgetsClient()} connection={daemonConnection({ daemonId: 'studio' })} deviceTimeZone="America/Los_Angeles" />
  </Box>,
);
