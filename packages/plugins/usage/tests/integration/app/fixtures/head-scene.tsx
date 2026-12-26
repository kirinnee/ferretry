/** THROWAWAY (never merged): the real GlobalAnalyticsPage over invented data, for pictures of the Insights head. */
import { createRoot } from 'react-dom/client';
import { LoginListSchema } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { GlobalAnalyticsPage } from '../../../../app/features/analytics/global-analytics-page.tsx';
import type { UsageClient } from '../../../../app/shell.ts';
import { daemonConnection } from '../../../unit/app/support/shell.ts';
import { rawResponse, rawRow } from '../../../unit/app/support/analytics-rows.ts';
import { commandCost, SEVEN_KINDS } from '../../../unit/app/support/command-cost.ts';

const params = new URLSearchParams(window.location.search);
const html = document.documentElement;
html.dataset.theme = params.get('theme') ?? 'studio-light';
const NOW = new Date('2026-12-22T12:00:00Z');
const rows = Array.from({ length: 14 }, (_, index) =>
  rawRow({
    id: `s-${String(index)}`,
    day: `2026-12-${String(9 + index).padStart(2, '0')}`,
    model: index % 3 === 0 ? 'claude-haiku-5-5' : 'claude-opus-5-5',
    equivalentApiCostUsdMicros: 600_000 + index * 250_000,
    tokens: 800_000 + index * 90_000,
    label: `Session ${String(index)}`,
  }),
);
const connection = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'https://a.example.test', deviceId: 't' });
const logins = LoginListSchema.parse({
  format: 1,
  machine: 'x',
  logins: [
    sampleLogin('ember', {
      store: 'ferretry',
      label: 'ember',
      usage: { fiveHour: {}, weekly: { usedPercent: 40, resetsAt: new Date(NOW.getTime() + 2 * 86_400_000).toISOString() } },
    } as never),
  ],
});
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <main style={{ maxWidth: 1_056, margin: '0 auto', background: 'var(--bg)', color: 'var(--fg)', minHeight: 900, display: 'flex', flexDirection: 'column' }}>
      <GlobalAnalyticsPage
        client={{ call: async () => ({}) } as unknown as UsageClient}
        connection={connection}
        now={() => NOW}
        onNavigate={() => undefined}
        requestAnalytics={async (_daemon, query) => rawResponse(rows, query)}
        requestCommands={async (_daemon, from, to) => ({ v: 1, from, to, cost: commandCost(SEVEN_KINDS, { other: 5_000_000 }), sessions: { counted: 12, notCounted: 2 } })}
        requestCost={async () => ({ sessions: [], coverage: { omitted: 0 } }) as never}
        requestLogins={async () => logins}
      />
    </main>,
  );
