/** A throwaway scene (never committed to a PR): the Limits page over MADE-UP values. ?theme=<palette>-<mode>&device=<zone>&counted=<zone> */
import { LoginBudgetSchema } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { createRoot } from 'react-dom/client';
import { BudgetsSettings } from '../../../../app/features/settings/budgets-settings.tsx';
import { fakeClient } from '../../../unit/app/support/client.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const device = params.get('device') ?? 'America/Los_Angeles';
const counted = params.get('counted') ?? 'UTC';

const DAY = 86_400_000;
const now = Date.now();
const nextMidnightUtc = Math.floor(now / DAY) * DAY + DAY;
const period = (hard: number, spent: number, level: string) => ({
  trigger: hard * 0.8,
  hard,
  spentUsd: spent,
  level,
  startsAt: new Date(nextMidnightUtc - DAY).toISOString(),
  resetsAt: new Date(nextMidnightUtc).toISOString(),
});
const budget = (hard: number, spent: number, level: string) =>
  LoginBudgetSchema.parse({
    timeZone: counted,
    timeZoneSet: false,
    daily: period(hard, spent, level),
    level,
    unpriced: 0,
    measured: true,
  });
const standing = [
  { login: 'login-one', budget: budget(3, 3.4, 'over_hard') },
  { login: 'login-two', budget: budget(5, 1.2, 'ok') },
];
const client = Object.assign(
  fakeClient({
    'GET /v1/logins': {
      format: 1,
      machine: 'studio',
      logins: [sampleLogin('login-one', { label: 'one' }), sampleLogin('login-two', { label: 'two' })],
    },
    'GET /v1/usage/budgets': {
      budgets: standing,
      limits: { 'login-one': { daily: { trigger: 2.4, hard: 3 } }, 'login-two': { daily: { trigger: 4, hard: 5 } } },
      etag: 'etag-1',
    },
    'GET /v1/config/file': { path: 'usage.yaml', exists: true, text: '# usage\n', etag: 'etag-1' },
  }),
  { subscribe: () => () => undefined },
);
const element = document.getElementById('root');
if (element !== null)
  createRoot(element).render(
    <main style={{ maxWidth: 900, margin: '0 auto', padding: 8, background: 'var(--bg)' }}>
      <BudgetsSettings connection={{ daemonId: 'studio' }} client={client as never} deviceTimeZone={device} />
    </main>,
  );
