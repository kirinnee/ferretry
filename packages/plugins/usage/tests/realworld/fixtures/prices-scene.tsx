/**
 * The browser entry for the price words over INVENTED data: the Info panel of a ferret on a plan login, on a key, with no known login and
 * on a model with no list price; the Insights Overview with sessions that have none; and the result table with its reasons opened.
 *
 *   ?theme=<palette>-<mode>   or ?look=<style>-<palette>-<mode>
 *   &view=info | overview | table
 */
import { createRoot } from 'react-dom/client';
import type { UsageFeedView } from '../../../contract/index.ts';
import { AnalyticsOverviewPage } from '../../../app/features/analytics/analytics-overview-page.tsx';
import { AnalyticsResultTable } from '../../../app/features/analytics/analytics-result-table.tsx';
import { DaemonUsageStore, daemonUsagePort } from '../../../app/lib/usage-store.ts';
import { FerretUsageInfoPanel } from '../../../app/shell/info-usage.tsx';
import { rawResponse, rawRow } from '../../unit/app/support/analytics-rows.ts';
import { daemonConnection } from '../../unit/app/support/shell.ts';
import { fakeClient } from '../../unit/app/support/client.ts';

const params = new URLSearchParams(window.location.search);
const root = document.documentElement;
const look = params.get('look');
if (look !== null) {
  const [style, palette, mode] = look.split('-');
  root.dataset.style = style ?? 'paint';
  root.dataset.palette = palette ?? 'watercolour';
  root.dataset.mode = mode ?? 'light';
  root.dataset.theme = `${palette ?? 'watercolour'}-${mode ?? 'light'}`;
} else root.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'info';

const NOW = 1_700_000_000_000;
const feed = (billing: 'plan' | 'key' | undefined): UsageFeedView => ({
  at: '2026-12-26T09:00:00.000Z',
  stale: false,
  accounts: [
    {
      agent: 'Marin',
      fiveHourPercent: 42,
      weeklyPercent: 10,
      fiveHourResetAt: NOW + 47 * 60_000,
      atLimit: false,
      authOk: true,
      ...(billing === undefined ? {} : { billing }),
    },
  ],
});

function Info({ title, billing, row }: { title: string; billing: 'plan' | 'key' | undefined; row: Parameters<typeof rawRow>[0] }) {
  const client = fakeClient({
    'GET /v1/usage/insights': () => rawResponse([rawRow(row)]),
    'GET /v1/usage': feed(billing),
    'GET /v1/ferrets/:ferretId/live': { turns: 12, contextPercent: 40, contextWindow: 200_000, contextTokens: 80_000 },
  });
  const store = new DaemonUsageStore(daemonUsagePort(client), { pollMs: 60_000, isHidden: () => true });
  return (
    <section style={{ flex: '1 1 340px', maxWidth: 420 }}>
      <h2 style={{ fontSize: 14, margin: '0 0 6px' }}>{title}</h2>
      <FerretUsageInfoPanel client={client} store={store} now={() => NOW} subject="f1" />
    </section>
  );
}

const measure = (value: number | null, known = 1, total = 1, knownSum?: number) => ({
  value,
  known,
  total,
  ...(knownSum === undefined ? {} : { knownSum }),
});
const group = (model: string, sessions: number, cost: ReturnType<typeof measure>, gaps?: Record<string, number>) => ({
  labels: { model },
  sessions,
  rates: { stall: 0, failure: 0, completion: 100 },
  tokens: measure(1_000_000),
  inputTokens: measure(600_000),
  outputTokens: measure(400_000),
  cachedInputTokens: measure(0),
  cacheWriteInputTokens: measure(0),
  equivalentApiCostUsdMicros: cost,
  equivalentApiCostCurrentUsdMicros: cost,
  ...(gaps === undefined ? {} : { costGaps: gaps }),
});

const rows = [
  rawRow({ id: 'a', day: '2026-12-21', label: 'Write the docs', equivalentApiCostUsdMicros: 4_100_000, pricingModel: 'claude-opus-5-5' }),
  rawRow({ id: 'b', day: '2026-12-21', label: 'Try the new model', equivalentApiCostUsdMicros: null, costGap: 'unknown_pricing_model', pricingModel: 'grok-9', tokens: 900_000 }),
  rawRow({ id: 'c', day: '2026-12-22', label: 'Local run', equivalentApiCostUsdMicros: null, costGap: 'unknown_pricing_model', pricingModel: 'gpt-oss:20b', tokens: 300_000 }),
];
const machine = {
  connection: daemonConnection({ daemonId: 'daemon-a', baseUrl: 'https://a.example.test', deviceId: 't' }),
  name: 'studio-mac',
};
const monthOf = (query: string | undefined): string => /day="([^"*]*)/u.exec(query ?? '')?.[1] ?? '';

const mount = document.getElementById('root');
if (mount !== null)
  createRoot(mount).render(
    <main style={{ maxWidth: 1_056, margin: '0 auto', padding: '12px 16px 32px', background: 'var(--bg)', color: 'var(--fg)' }}>
      {view === 'info' ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
          <Info title="A plan login" billing="plan" row={{ id: 'f1', equivalentApiCostUsdMicros: 4_100_000, harness: 'claude' }} />
          <Info title="A key paid by use" billing="key" row={{ id: 'f1', equivalentApiCostUsdMicros: 4_100_000, harness: 'claude' }} />
          <Info title="A login not known" billing={undefined} row={{ id: 'f1', equivalentApiCostUsdMicros: 4_100_000, harness: 'claude' }} />
          <Info title="A model with no list price" billing="key" row={{ id: 'f1', equivalentApiCostUsdMicros: null, costGap: 'unknown_pricing_model', pricingModel: 'grok-9', harness: 'opencode' }} />
          <Info title="Kiro in a pane" billing="key" row={{ id: 'f1', equivalentApiCostUsdMicros: null, costGap: 'no_usage_evidence', pricingModel: 'auto', harness: 'kiro' }} />
        </div>
      ) : view === 'overview' ? (
        <AnalyticsOverviewPage
          machines={[machine]}
          now={() => new Date('2026-12-22T12:00:00Z')}
          requestAnalytics={async (_daemon, query) =>
            rawResponse(rows.filter(row => row.day?.startsWith(monthOf(query)) ?? false), query, false)
          }
          requestCost={async () => ({ sessions: [], coverage: { omitted: 0 } }) as never}
        />
      ) : (
        <AnalyticsResultTable
          today="2026-12-27"
          response={
            {
              kind: 'aggregate',
              aggregation: 'sum',
              query: 'sum by (model)',
              results: [
                group('claude-opus-5-5', 3, measure(4_100_000, 3, 3)),
                group('grok-9', 2, measure(null, 0, 2), { unknown_pricing_model: 2 }),
                group('gemini-4-argon', 1, measure(null, 0, 1), { unknown_pricing_model: 1 }),
              ],
            } as never
          }
        />
      )}
    </main>,
  );
