/**
 * The browser entry for the Insights Overview's TOP SESSIONS over INVENTED data, as an old daemon answers it and as this one does:
 * the same sessions, but `tree` is empty on every row before and is the root of the pack after.
 *
 *   ?theme=<palette>-<mode>
 *   &data=before | after      a daemon that never fills `tree` | one that fills it with the root of the pack
 */
import { createRoot } from 'react-dom/client';
import type { AnalyticsRawSession, LiveCost } from '../../../contract/index.ts';
import { AnalyticsOverviewPage } from '../../../app/features/analytics/analytics-overview-page.tsx';
import { rawResponse, rawRow } from '../../unit/app/support/analytics-rows.ts';
import { daemonConnection } from '../../unit/app/support/shell.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const after = (params.get('data') ?? 'after') === 'after';

interface Draw {
  readonly id: string;
  readonly root: string;
  readonly parent: string | null;
  readonly label: string;
  readonly tokens: number;
  readonly cost: number;
}

/** One pack per root; `rel-lead` is running now (no row of its own), `old-lead` ended before the period (no row either). */
const DRAWS: readonly Draw[] = [
  { id: 'ft-lead', root: 'ft-lead', parent: null, label: 'Fix the flaky test', tokens: 900_000, cost: 2_100_000 },
  { id: 'ft-a', root: 'ft-lead', parent: 'ft-lead', label: 'Find the race', tokens: 1_200_000, cost: 2_700_000 },
  { id: 'ft-b', root: 'ft-lead', parent: 'ft-lead', label: 'Write the fix', tokens: 700_000, cost: 1_600_000 },
  { id: 'ft-c', root: 'ft-lead', parent: 'ft-b', label: 'Run the suite', tokens: 400_000, cost: 900_000 },
  { id: 'ds-lead', root: 'ds-lead', parent: null, label: 'Docs sweep', tokens: 500_000, cost: 1_100_000 },
  { id: 'ds-a', root: 'ds-lead', parent: 'ds-lead', label: 'Check the links', tokens: 800_000, cost: 1_800_000 },
  { id: 'rel-a', root: 'rel-lead', parent: 'rel-lead', label: 'Build the cask', tokens: 1_500_000, cost: 3_300_000 },
  { id: 'rel-b', root: 'rel-lead', parent: 'rel-lead', label: 'Test the install', tokens: 1_100_000, cost: 2_400_000 },
  { id: 'old-a', root: 'old-lead', parent: 'old-lead', label: 'Tidy the board', tokens: 600_000, cost: 1_300_000 },
  { id: 'old-b', root: 'old-lead', parent: 'old-lead', label: 'Close the cards', tokens: 300_000, cost: 700_000 },
  { id: 'solo-1', root: 'solo-1', parent: null, label: 'Rename a flag', tokens: 350_000, cost: 800_000 },
  { id: 'solo-2', root: 'solo-2', parent: null, label: 'Answer a question', tokens: 150_000, cost: 400_000 },
];

const rows: AnalyticsRawSession[] = DRAWS.map(draw =>
  rawRow({
    id: draw.id,
    day: '2026-12-21',
    label: draw.label,
    parent: draw.parent,
    tree: after ? draw.root : null,
    tokens: draw.tokens,
    inputTokens: Math.round(draw.tokens * 0.4),
    outputTokens: Math.round(draw.tokens * 0.1),
    cachedInputTokens: Math.round(draw.tokens * 0.5),
    equivalentApiCostUsdMicros: draw.cost,
    activeDurationMs: Math.round(draw.tokens / 20),
  }),
);

/** The running list the page already holds: it names the one lead that is running now. */
const cost = (): LiveCost =>
  ({
    sessions: [
      {
        id: 'rel-lead',
        name: 'Release train',
        lead: 'rel-lead',
        login: null,
        state: 'working',
        status: 'read',
        windows: {},
        total: { usdMicros: 1_000_000, calls: 10, unpricedCalls: 0 },
      },
    ],
    coverage: { omitted: 0 },
  }) as never;

const machine = {
  connection: daemonConnection({ daemonId: 'daemon-a', baseUrl: 'https://a.example.test', deviceId: 't' }),
  name: 'studio-mac',
};

const monthOf = (query: string | undefined): string => /day="([^"*]*)/u.exec(query ?? '')?.[1] ?? '';

const mount = document.getElementById('root');
if (mount !== null)
  createRoot(mount).render(
    <main
      style={{
        maxWidth: 1_056,
        margin: '0 auto',
        padding: '12px clamp(16px, 2vw, 20px) 32px',
        background: 'var(--bg)',
        color: 'var(--fg)',
      }}
    >
      <AnalyticsOverviewPage
        machines={[machine]}
        now={() => new Date('2026-12-22T12:00:00Z')}
        requestAnalytics={async (_daemon, query) =>
          rawResponse(
            rows.filter(row => row.day?.startsWith(monthOf(query)) ?? false),
            query,
            false,
          )
        }
        requestCost={async () => cost()}
      />
    </main>,
  );
