/** SCRATCH (not committed): the Budgets form over invented data and the REAL editor, for the g-budget pictures. ?scene=failed|heldzone|heldboth|conflict&theme=studio-light */
import { LoginBudgetSchema } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { createRoot } from 'react-dom/client';
import { BudgetsSettings } from '../../../../app/features/settings/budgets-settings.tsx';
import { DaemonCallError, type UsageClient } from '../../../../app/shell.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'nothing';

const period = (trigger: number, hard: number, spent: number, resetsAt: string) => ({
  trigger,
  hard,
  spentUsd: spent,
  level: 'ok',
  startsAt: '2026-12-21T08:00:00.000Z',
  resetsAt,
});
const budget = (daily: [number, number], weekly: [number, number], zoneSet: boolean) =>
  LoginBudgetSchema.parse({
    timeZone: 'America/Los_Angeles',
    timeZoneSet: zoneSet,
    daily: period(daily[0], daily[1], 12.4, '2026-12-22T08:00:00.000Z'),
    weekly: period(weekly[0], weekly[1], 90.5, '2026-12-28T08:00:00.000Z'),
    level: 'ok',
    unpriced: 0,
    measured: true,
  });

let heldNow = false;
let inEffect = { daily: [40, 60] as [number, number], weekly: [200, 300] as [number, number] };
const limitsNow = () => ({
  'claude-personal': { daily: { trigger: inEffect.daily[0], hard: inEffect.daily[1] }, weekly: { trigger: inEffect.weekly[0], hard: inEffect.weekly[1] } },
  'claude-work': { daily: { trigger: 10, hard: 20 }, weekly: { trigger: 80, hard: 120 } },
});
const zoneSet = scene !== 'failed' && scene !== 'heldzone' && scene !== 'heldboth';
let heldZone = false;
const BUDGET_SENTENCE = 'login "claude-personal"’s daily hard limit in dollars goes up from 60 to 90';
let moved = false;
const standing = () => [
  { login: 'claude-personal', budget: budget(inEffect.daily, inEffect.weekly, zoneSet) },
  { login: 'claude-work', budget: budget([10, 20], [80, 120], zoneSet) },
];
const text = () =>
  `# usage\nbudgets:\n  claude-personal:\n    daily:\n      trigger: ${inEffect.daily[0]}\n      hard: ${heldNow ? 90 : inEffect.daily[1]}\n    weekly:\n      trigger: ${inEffect.weekly[0]}\n      hard: ${scene === 'waits' || scene === 'replaced' || scene === 'keep' ? 500 : inEffect.weekly[1]}\n${zoneSet || heldZone ? "timeZone: America/Los_Angeles\n" : ""}`;

const client = {
  call: async (route: string, init?: { body?: Record<string, unknown> }) => {
    if (route === 'GET /v1/logins')
      return {
        format: 1,
        machine: 'studio-mac',
        logins: [sampleLogin('claude-personal', { label: 'personal' }), sampleLogin('claude-work', { label: 'work' })],
      };
    if (route === 'GET /v1/usage/budgets')
      return { budgets: standing(), limits: limitsNow(), ...(zoneSet ? { timeZone: 'America/Los_Angeles' } : {}), etag: moved ? 'e9' : 'e1' };
    if (route === 'GET /v1/config/file')
      return {
        path: 'usage.yaml',
        exists: true,
        text: text(),
        etag: 'e1',
        ...(heldNow || scene === 'keep' ? { state: 'pending' } : {}),
      };
    if (route === 'PATCH /v1/usage/budget') {
      const body = init?.body ?? {};
      if ('timeZone' in body) {
        if (scene === 'heldboth') {
          // The daemon answers EVERY sentence that waits in the file, the budget's and the zone's.
          heldZone = true;
          return { outcome: 'pending', etag: 'e3', budgets: {}, waiting: [BUDGET_SENTENCE, 'budgets now reset in America/Los_Angeles instead of the host\'s time zone'], replaced: [], problem: false };
        }
        throw new DaemonCallError(503, 'unavailable', 'This machine did not answer the time zone call.');
      }
      if (scene === 'conflict' && !moved) {
        // Somebody else lowered the weekly limit while this form was open: the etag it carries is stale.
        moved = true;
        inEffect = { daily: inEffect.daily, weekly: [100, 120] };
        throw new DaemonCallError(409, 'config_conflict', 'usage.yaml changed since it was read');
      }
      const next = body.budget as {
        daily?: { trigger?: number; hard?: number };
        weekly?: { trigger?: number; hard?: number };
      };
      const raised = (next.daily?.hard ?? 0) > inEffect.daily[1];
      if ((scene === 'heldzone' || scene === 'heldboth') && raised) {
        heldNow = true;
        return {
          outcome: 'pending',
          etag: 'e2',
          budgets: {},
          // No zone is in effect (the zone call fails below), so the daemon names none, as here.
          ...(zoneSet ? { timeZone: 'America/Los_Angeles' } : {}),
          waiting: ['login "claude-personal"’s daily hard limit in dollars goes up from 60 to 90'],
          replaced: [],
          problem: false,
        };
      }
      inEffect = {
        daily: [next.daily?.trigger ?? 0, next.daily?.hard ?? 0],
        weekly: [next.weekly?.trigger ?? 0, next.weekly?.hard ?? 0],
      };
      return {
        outcome: 'applied',
        etag: 'e2',
        budgets: {},
        ...(scene === 'failed' ? {} : { timeZone: 'America/Los_Angeles' }),
        waiting: [],
        replaced: [],
        problem: false,
      };
    }
    throw new DaemonCallError(404, 'not_found', route);
  },
} as unknown as UsageClient;

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <main style={{ padding: 16, maxWidth: 760, margin: '0 auto' }}>
      <BudgetsSettings connection={{ daemonId: 'studio' }} client={client} deviceTimeZone="America/Los_Angeles" />
    </main>,
  );
