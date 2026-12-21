/**
 * The browser entry for the ferret's Info › Usage card over INVENTED data and the REAL panel:
 *
 *   ?scene=pack | pending | unpriced | unavailable     what the fake daemon answers for GET /v1/usage/cost
 *   &theme=<family>-<mode>
 *
 * `pack`: a lead with two helpers, some calls unpriced (the `*` floor). `pending`: its transcript is not read yet.
 * `unpriced`: calls ran and none had a price (no figure, never $0). `unavailable`: the daemon cannot answer the route. The rest of the card (context, turns, tokens, quota) is the same in all.
 */
import { createRoot } from 'react-dom/client';
import type { LiveCost } from '../../../../contract/index.ts';
import { DaemonUsageStore, daemonUsagePort } from '../../../../app/lib/usage-store.ts';
import { FerretUsageInfoPanel } from '../../../../app/shell/info-usage.tsx';
import { DaemonCallError, type UsageClient } from '../../../../app/shell.ts';
import { rawResponse, rawRow } from '../../../unit/app/support/analytics-rows.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'pack';
const NOW = 1_700_000_000_000;

const figure = (usdMicros: number, unpricedCalls = 0) => ({ usdMicros, calls: 12, unpricedCalls });
const windows = (hour: number, day: number, week: number, unpriced = 0) => ({
  '1h': figure(hour, unpriced),
  '24h': figure(day, unpriced),
  '7d': figure(week, unpriced),
});
const session = (
  id: string,
  name: string,
  patch: Partial<LiveCost['sessions'][number]> = {},
): LiveCost['sessions'][number] => ({
  id: id as never,
  name,
  lead: 'f1' as never,
  login: 'Marin',
  state: 'working',
  status: 'read',
  windows: windows(1_240_000, 18_450_000, 96_300_000),
  total: { usdMicros: 143_020_000, calls: 9, unpricedCalls: 0 },
  ...patch,
});

const cost = (sessions: LiveCost['sessions'], total: LiveCost['windows'], why?: string): LiveCost => ({
  v: 1,
  computedAt: '2026-12-21T10:00:00.000Z',
  estimate: true,
  note: 'An API-equivalent estimate: each call’s tokens at list prices, not a bill. A call with no price is counted apart and its cost is left out.',
  windows: total,
  sessions,
  leads: [],
  logins: [],
  models: [],
  coverage: {
    sessions: sessions.length,
    read: sessions.filter(s => s.status === 'read').length,
    pending: sessions.filter(s => s.status === 'pending').length,
    unreadable: 0,
    omitted: 0,
    notAsked: 0,
    ...(why === undefined ? {} : { why }),
  },
});

const answerFor = (kind: string): LiveCost => {
  if (kind === 'unpriced') {
    const none = { usdMicros: 0, calls: 7, unpricedCalls: 7 };
    const all = { '1h': none, '24h': none, '7d': none };
    return cost([session('f1', 'wren', { windows: all, total: none })], all);
  }
  if (kind === 'pending')
    return cost(
      [
        session('f1', 'wren', {
          status: 'pending',
          note: 'Not read yet: its transcript is queued for the background reader.',
          windows: windows(0, 0, 0),
          total: null,
        }),
      ],
      windows(0, 0, 0),
      '1 of 1 sessions are not read yet or cannot be read; their cost is not in these totals.',
    );
  return cost(
    [
      session('f1', 'wren', { windows: windows(1_240_000, 18_450_000, 96_300_000, 3) }),
      session('f2', 'finch', { windows: windows(310_000, 2_100_000, 9_800_000) }),
      session('f3', 'oak', { windows: windows(0, 640_000, 1_900_000) }),
    ],
    windows(1_550_000, 21_190_000, 108_000_000, 3),
  );
};

const feed = {
  at: '2026-08-01T09:00:00.000Z',
  stale: false,
  accounts: [
    {
      agent: 'Marin',
      fiveHourPercent: 42,
      weeklyPercent: 10,
      fiveHourResetAt: NOW + 47 * 60_000,
      atLimit: false,
      authOk: true,
    },
  ],
};

const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/usage/cost') {
      if (scene === 'unavailable') throw new DaemonCallError(503, 'plugin_unavailable', 'no usage reader');
      return answerFor(scene);
    }
    if (route === 'GET /v1/usage/insights')
      return rawResponse([
        rawRow({
          id: 'f1',
          agent: 'Marin',
          contextEndPercent: 62,
          turns: 41,
          inputTokens: 1_240_000,
          outputTokens: 86_000,
          cachedInputTokens: 9_800_000,
          equivalentApiCostUsdMicros: 43_510_000,
        }),
      ]);
    if (route === 'GET /v1/usage') return feed;
    throw new DaemonCallError(404, 'not_found', `no scripted answer for ${route}`);
  },
} as unknown as UsageClient;

const store = new DaemonUsageStore(daemonUsagePort(client), { pollMs: 60_000, isHidden: () => true });
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <main style={{ width: 'min(100%, 360px)', margin: '0 auto', background: 'var(--bg)' }}>
      <FerretUsageInfoPanel client={client} store={store} subject="f1" now={() => NOW} />
    </main>,
  );
