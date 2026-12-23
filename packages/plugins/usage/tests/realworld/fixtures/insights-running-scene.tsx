/**
 * The browser entry for the Insights Overview with ferrets RUNNING, over INVENTED data (made-up names and figures, never a real
 * machine's), mounted as the page mounts it.
 *
 *   ?theme=<palette>-<mode>            or ?look=<style>-<palette>-<mode> (the Paint style with Watercolour colours: paint-watercolour-light)
 *   &scene=system                   the last hour on System, two readings missing (the dotted "not read" bar)
 *   &scene=live | none | old           running ferrets in the numbers | none running | a daemon that does not know the question
 */
import { createRoot } from 'react-dom/client';
import type { AnalyticsRawSession, AnalyticsResponse, LiveCost } from '../../../contract/index.ts';
import { withRunningFallback } from '../../../app/features/analytics/analytics-running-ask.ts';
import { LastHour } from '../../../app/features/system/last-hour.tsx';
import { AnalyticsOverviewPage } from '../../../app/features/analytics/analytics-overview-page.tsx';
import { DaemonCallError } from '../../../app/shell.ts';
import { daemonConnection } from '../../unit/app/support/shell.ts';
import { rawResponse, rawRow } from '../../unit/app/support/analytics-rows.ts';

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
const scene = params.get('scene') ?? 'live';

const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const;
const day = (offset: number): string => `2026-12-${String(9 + offset).padStart(2, '0')}`;

/** Ended ferrets: fourteen days, three or four a day, the cost rising to the right. */
const ended: AnalyticsRawSession[] = Array.from({ length: 14 }, (_, index) =>
  Array.from({ length: 3 + (index % 2) }, (_, n) =>
    rawRow({
      id: `e-${String(index)}-${String(n)}`,
      day: day(index),
      model: MODELS[(index + n) % 3] ?? 'claude-opus-5-5',
      equivalentApiCostUsdMicros: 900_000 + index * 280_000 + n * 150_000,
      tokens: 700_000 + index * 60_000 + n * 40_000,
      inputTokens: 300_000 + index * 20_000,
      outputTokens: 80_000 + index * 5_000,
      cachedInputTokens: 300_000 + index * 30_000,
      cacheWriteInputTokens: 20_000 + n * 5_000,
      label: `Session ${String(index)}-${String(n)}`,
      ...(n === 0 && (index === 4 || index === 5) ? { countedOldWay: true } : {}),
      ...(n === 1 && index === 6 ? { keepsOldPrice: true } : {}),
      ...(n === 2 && index === 7 ? { atLeast: true } : {}),
      activeDurationMs: (10 + index + n) * 60_000,
    }),
  ),
).flat();

const running = (
  id: string,
  dayOffset: number,
  cost: number,
  extra: Partial<AnalyticsRawSession> = {},
): AnalyticsRawSession =>
  rawRow({
    id,
    day: day(dayOffset),
    state: 'running',
    status: 'running',
    completed: false,
    model: 'claude-opus-5-5',
    equivalentApiCostUsdMicros: cost,
    tokens: Math.round(cost * 0.8),
    inputTokens: Math.round(cost * 0.3),
    outputTokens: Math.round(cost * 0.1),
    cachedInputTokens: Math.round(cost * 0.38),
    cacheWriteInputTokens: Math.round(cost * 0.02),
    turns: 9,
    activeDurationMs: null,
    label: `Running ${id}`,
    ...extra,
  });

const stillRunning: AnalyticsRawSession[] = [
  running('r1', 13, 3_400_000),
  running('r2', 13, 2_100_000),
  running('r3', 12, 1_300_000),
  // read in part: its figures are unknown, never a floor passed off as a total
  running('r4', 13, 0, {
    equivalentApiCostUsdMicros: null,
    tokens: null,
    inputTokens: null,
    outputTokens: null,
    cachedInputTokens: null,
    cacheWriteInputTokens: null,
    turns: null,
  }),
  // ended a moment ago, not in the index yet: a row stands for it, its figures unknown
  running('r5', 13, 0, {
    state: 'ended',
    status: 'completed',
    completed: true,
    equivalentApiCostUsdMicros: null,
    tokens: null,
    inputTokens: null,
    outputTokens: null,
    cachedInputTokens: null,
    cacheWriteInputTokens: null,
    turns: null,
  }),
];

const NONE_RUNNING = { running: 0, counted: 0, partlyRead: 0, notCounted: 0, ending: 0 } as const;
const READ = { running: 6, counted: 3, partlyRead: 1, notCounted: 2, ending: 1 } as const;

const monthOf = (query: string | undefined): string => /day="([^"*]*)/u.exec(query ?? '')?.[1] ?? '';

const answer = (query: string | undefined, running: boolean): AnalyticsResponse => {
  const live = running && scene === 'live';
  const rows = [...ended, ...(live ? stillRunning : [])].filter(row => row.day?.startsWith(monthOf(query)) ?? false);
  const response = rawResponse(rows, query, false, live ? READ : running ? NONE_RUNNING : undefined);
  // two ended sessions are still counted the old way (the index counts them again in the background)
  return scene === 'live'
    ? { ...response, scope: { ...response.scope, countedOldWay: 2, keepsOldPrice: 1, atLeast: 1 } }
    : response;
};

const cost = (): LiveCost =>
  ({
    sessions:
      scene === 'none'
        ? []
        : [
            { state: 'working', status: 'read', total: { usdMicros: 3_400_000, calls: 40, unpricedCalls: 0 } },
            { state: 'working', status: 'read', total: { usdMicros: 2_100_000, calls: 30, unpricedCalls: 0 } },
            { state: 'idle', status: 'read', total: { usdMicros: 1_300_000, calls: 20, unpricedCalls: 0 } },
            { state: 'working', status: 'partial', total: null },
          ],
    coverage: { omitted: 0 },
  }) as never;

const machine = {
  connection: daemonConnection({ daemonId: 'daemon-a', baseUrl: 'https://a.example.test', deviceId: 't' }),
  name: 'studio-mac',
};

const element = (
  <AnalyticsOverviewPage
    machines={[machine]}
    now={() => new Date('2026-12-22T12:00:00Z')}
    requestAnalytics={withRunningFallback(async (_daemon, query, ask) => {
      if (ask?.running === true && scene === 'old')
        throw new DaemonCallError(400, 'unknown_parameter', 'unknown insights parameter running');
      return answer(query, ask?.running === true && scene !== 'old');
    })}
    requestCost={async () => cost()}
  />
);

/** The System page's last hour: 120 readings 30 s apart, three of them missing (a reading that was not there is dotted, never 0). */
const history = Array.from({ length: 120 }, (_, index) => {
  const missing = index === 40 || index === 41 || index === 90;
  return {
    at: new Date(Date.parse('2026-12-22T11:00:00Z') + index * 30_000).toISOString(),
    load: missing ? null : 0.3 + 0.25 * Math.sin(index / 9),
    memoryFree: missing ? null : 0.55 + 0.1 * Math.cos(index / 13),
    diskFree: missing ? null : 0.72,
  };
});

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
      {scene === 'system' ? <LastHour rows={history as never} zone="UTC" /> : element}
    </main>,
  );
