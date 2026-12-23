/**
 * The browser entry for the folding pages over INVENTED data and the REAL pages:
 *
 *   ?page=time | calls | pack | context | insights      which page
 *   ?page=all                                            all five under each other (Time three times: Timeline, Calls, Pack),
 *                                                        each in a `[data-scene-page]` section: ONE page load for the gate
 *   &style=<id>&palette=<id>&mode=light|dark              the three theme axes (or &theme=<family>-<mode>)
 *
 * Nothing here is the owner's: every figure is made up by the unit-test fixtures.
 */
import { createRoot } from 'react-dom/client';
import { ContextPanel } from '../../../../app/features/context/context-panel.tsx';
import { AnalyticsOverviewPage } from '../../../../app/features/analytics/analytics-overview-page.tsx';
import { TimePanel } from '../../../../app/features/time/time-panel.tsx';
import type { UsageClient } from '../../../../app/shell.ts';
import { daemonConnection } from '../../../unit/app/support/shell.ts';
import { rawResponse, rawRow } from '../../../unit/app/support/analytics-rows.ts';
import { commandCost, SEVEN_KINDS } from '../../../unit/app/support/command-cost.ts';
import { contextAnalysis, IDS } from '../../../unit/app/support/context-analysis.ts';
import { FERRET, timeAnalysis } from '../../../unit/app/support/time-analysis.ts';
import { timeCalls } from '../../../unit/app/support/time-calls.ts';
import { timePack } from '../../../unit/app/support/time-pack.ts';

const params = new URLSearchParams(window.location.search);
const html = document.documentElement;
if (params.has('style')) {
  html.setAttribute('data-style', params.get('style') ?? 'studio');
  html.setAttribute('data-palette', params.get('palette') ?? 'studio');
  html.setAttribute('data-mode', params.get('mode') === 'dark' ? 'dark' : 'light');
} else html.dataset.theme = params.get('theme') ?? 'studio-light';
const page = params.get('page') ?? 'time';
const NOW = Date.UTC(2026, 11, 20, 9, 0, 0) + 192 * 60_000;

// A ferret that sat idle for a day and a half, then had nothing recorded for an hour: both are in the totals AND in the timeline,
// so the left-out line and the dimmed bars are on the page and the picture adds up.
const sleepy = timeAnalysis({}, [
  { kind: 'idle', waiting: true, minutes: 36 * 60 },
  { kind: 'none', waiting: true, minutes: 60 },
]);

const client = {
  call: async (route: string, init?: { query?: Record<string, string> }) => {
    if (route.endsWith('/time/calls')) return timeCalls();
    if (route.endsWith('/time/pack')) return timePack();
    if (route.endsWith('/time')) return init?.query?.from === undefined ? { ...sleepy, helpers: 5 } : sleepy;
    if (route.endsWith('/context')) return contextAnalysis(init?.query?.scope === 'self' ? 'self' : 'pack');
    throw new Error(`no scripted answer for ${route}`);
  },
} as unknown as UsageClient;

const insightsRows = Array.from({ length: 14 }, (_, index) =>
  rawRow({
    id: `s-${String(index)}`,
    day: `2026-12-${String(9 + index).padStart(2, '0')}`,
    model: index % 3 === 0 ? 'claude-haiku-5-5' : 'claude-opus-5-5',
    equivalentApiCostUsdMicros: 600_000 + index * 250_000,
    tokens: 800_000 + index * 90_000,
    label: `Session ${String(index)}`,
  }),
);
const machine = {
  connection: daemonConnection({ daemonId: 'daemon-a', baseUrl: 'https://a.example.test', deviceId: 't' }),
  name: 'studio-mac',
};

const insights = (
  <AnalyticsOverviewPage
    machines={[machine]}
    now={() => new Date('2026-12-22T12:00:00Z')}
    requestAnalytics={async (_daemon, query) => rawResponse(insightsRows, query)}
    requestCommands={async (_daemon, from, to) => ({
      v: 1,
      from,
      to,
      cost: commandCost(SEVEN_KINDS, { other: 5_000_000 }),
      sessions: { counted: 12, notCounted: 2 },
    })}
    requestCost={async () =>
      ({
        sessions: [
          { state: 'working', status: 'read', total: { usdMicros: 8_000_000, calls: 40, unpricedCalls: 0 } },
          { state: 'idle', status: 'read', total: { usdMicros: 4_400_000, calls: 20, unpricedCalls: 0 } },
          { state: 'stopped', status: 'read', total: { usdMicros: 1_000_000, calls: 5, unpricedCalls: 0 } },
        ],
        coverage: { omitted: 0 },
      }) as never
    }
  />
);
// The Insights frame's own gutter (16 px on a phone, 20 px from `sm`) and top space: the page itself has none, its frame does.
const GUTTER = { padding: '12px clamp(16px, 2vw, 20px) 32px' };
const context = <ContextPanel client={client} now={() => NOW} subject={IDS.mara} />;
const time = <TimePanel client={client} pollMs={600_000} subject={FERRET} />;

const view =
  page === 'all' ? (
    <>
      {(['time', 'calls', 'pack'] as const).map(each => (
        <section data-scene-page={each} key={each}>
          {time}
        </section>
      ))}
      <section data-scene-page="context">{context}</section>
      <section data-scene-page="insights" style={GUTTER}>
        {insights}
      </section>
    </>
  ) : page === 'insights' ? (
    insights
  ) : page === 'context' ? (
    context
  ) : (
    time
  );

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <main
      style={{
        maxWidth: 1_056,
        margin: '0 auto',
        background: 'var(--bg)',
        color: 'var(--fg)',
        ...(page === 'insights' ? GUTTER : {}),
      }}
    >
      {view}
    </main>,
  );
