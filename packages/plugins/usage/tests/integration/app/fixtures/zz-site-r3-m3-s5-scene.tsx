/** THROWAWAY (website pictures): segment 5, round 3. The REAL Time and Insights pages over made-up data that adds up (the round-2 story). Nothing is anyone's real work. */
import { createRoot } from 'react-dom/client';
import { AnalyticsOverviewPage } from '../../../../app/features/analytics/analytics-overview-page.tsx';
import { TimePanel } from '../../../../app/features/time/time-panel.tsx';
import type { UsageClient } from '../../../../app/shell.ts';
import { TimeAnalysisSchema, type TimeSpan } from '../../../../contract/index.ts';
import { rawResponse, rawRow } from '../../../unit/app/support/analytics-rows.ts';
import { commandCost, commandRow } from '../../../unit/app/support/command-cost.ts';
import { daemonConnection } from '../../../unit/app/support/shell.ts';
import { FERRET, timeAnalysis } from '../../../unit/app/support/time-analysis.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const page = params.get('page') ?? 'time';
// ?run=four: only the spans of Turn 1 to 4, a run of 2:05 PM to 2:25 PM (the round-3 short picture); without it the whole run is drawn.
const four = params.get('run') === 'four';

// ---- one ferret's afternoon: a flaky test, a wait for the person, two CI watches. Every minute is one span; the totals are its exact sum.
// The spans add up to exactly 65 minutes: 2:05 PM to 3:10 PM on the timeline, the 1 h 5 min of the sentence.
const START = Date.UTC(2026, 9, 29, 14, 5, 0);
const min = (minutes: number): number => Math.round(minutes * 60_000);
type Part = Omit<TimeSpan, 'from' | 'to'> & { readonly minutes: number };
const M = (turn: number, minutes: number): Part => ({ kind: 'model', waiting: false, turn, minutes });
const C = (turn: number, tool: string, target: string, minutes: number, offset?: number): Part => ({
  kind: 'command', waiting: false, tool, target, turn, minutes, ...(offset === undefined ? {} : { offset }),
});
const B = (turn: number, target: string, command: string, minutes: number, offset?: number, failed = false): Part => ({
  kind: 'build', waiting: false, tool: 'Bash', target, command, turn, minutes,
  ...(offset === undefined ? {} : { offset }), ...(failed ? { failed: true } : {}),
});
const CI = (turn: number, minutes: number): Part => ({ kind: 'ci', waiting: true, tool: 'Bash', target: 'gh', command: 'ci', turn, minutes });
const YOU: Part = { kind: 'you', waiting: true, minutes: 12.1 };
const PARTS: readonly Part[] = [
  M(1, 3.2), C(1, 'Read', 'usage.ts', 0.4, 4_000), C(1, 'Grep', 'rg', 0.3), M(1, 2.6),
  C(2, 'Read', 'quota.ts', 0.5, 11_000), C(2, 'Edit', 'quota.ts', 0.3, 14_000), B(2, 'bun', 'test', 3.4, 18_000),
  M(3, 2.1), C(3, 'Edit', 'quota.ts', 0.4, 26_000), B(3, 'bun', 'test', 3.1, 29_000, true),
  M(4, 4.5), YOU,
  M(5, 1.3), C(5, 'Edit', 'quota.ts', 0.5, 61_000), B(5, 'bun', 'test', 2.8, 64_000), B(5, 'tsc', 'typecheck', 1.4),
  M(6, 2.2), C(6, 'Bash', 'git', 0.3, 80_000), CI(6, 9),
  M(7, 1.6), C(7, 'Read', 'review.md', 0.4, 120_000), C(7, 'Edit', 'quota.ts', 0.5, 124_000), B(7, 'bun', 'test', 2.6, 127_000), C(7, 'Bash', 'git', 0.4, 131_000), CI(7, 8),
  M(8, 1.1),
];
let at = 0;
const main: readonly TimeSpan[] = (four ? PARTS.filter(part => part.turn !== undefined && part.turn <= 4) : PARTS).map(({ minutes, ...part }) => {
  const span: TimeSpan = { ...part, from: at, to: at + min(minutes) };
  at = span.to;
  return span;
});
const wallMs = at;
const cells = new Map<string, { kind: TimeSpan['kind']; waiting: boolean; ms: number; count: number; command?: string; tool?: string; target?: string }>();
for (const span of main) {
  const key = [span.kind, span.waiting, span.command, span.tool, span.target].join('|');
  const cell = cells.get(key) ?? { kind: span.kind, waiting: span.waiting, ms: 0, count: 0, ...(span.command === undefined ? {} : { command: span.command }), ...(span.tool === undefined ? {} : { tool: span.tool }), ...(span.target === undefined ? {} : { target: span.target }) };
  cells.set(key, { ...cell, ms: cell.ms + span.to - span.from, count: cell.count + 1 });
}
const byKind = new Map<string, { kind: TimeSpan['kind']; waiting: boolean; ms: number }>();
for (const span of main) {
  const key = `${span.kind}:${String(span.waiting)}`;
  const row = byKind.get(key) ?? { kind: span.kind, waiting: span.waiting, ms: 0 };
  row.ms += span.to - span.from;
  byKind.set(key, row);
}
const base = timeAnalysis();
const analysis = TimeAnalysisSchema.parse({
  ...base,
  startedAt: new Date(START).toISOString(),
  computedAt: new Date(START + wallMs + 60_000).toISOString(),
  wallMs,
  window: { from: 0, to: wallMs },
  totals: [...byKind.values()].sort((a, b) => b.ms - a.ms),
  breakdown: [...cells.values()].sort((a, b) => b.ms - a.ms),
  main,
  beside: [],
  besideTotal: 0,
  // the same spans say what waited longest, as the daemon's own answer does
  longestWaits: main.filter(span => span.waiting).sort((a, b) => b.to - b.from - (a.to - a.from)).slice(0, 10),
  turns: base.turns.map(turn => ({ ...turn, model: 'claude-opus-5-6' })),
});
const client = {
  call: async (route: string) => {
    if (route.endsWith('/time')) return analysis;
    throw new Error(`no scripted answer for ${route}`);
  },
} as unknown as UsageClient;

// ---- two weeks of made-up sessions: four models on offer today, three sign-ins, every figure invented.
const SIGN_IN: Readonly<Record<string, string>> = {
  'claude-opus-5-6': 'claude-pro',
  'claude-sonnet-5-5': 'claude-pro',
  'claude-haiku-5-5': 'claude-max',
  'gpt-6.2-sol': 'codex-plus',
};
// a cheap model reads more, a dear one reads less: every model has its own size of session
const SIZE: Readonly<Record<string, number>> = { 'claude-opus-5-6': 0.6, 'claude-sonnet-5-5': 1.0, 'claude-haiku-5-5': 2.2, 'gpt-6.2-sol': 1.2 };
/** Whole cents per session, in the order a model's sessions come (seven each): the sums are 4600, 2400, 1500 and 500 cents. */
const CENTS: Readonly<Record<string, readonly number[]>> = {
  'claude-opus-5-6': [612, 588, 745, 690, 605, 720, 640],
  'gpt-6.2-sol': [318, 402, 355, 296, 348, 371, 310],
  'claude-sonnet-5-5': [198, 232, 205, 250, 187, 226, 202],
  'claude-haiku-5-5': [61, 78, 55, 92, 64, 87, 63],
};
/** This model's next session's cost, in micros (a whole number of cents). */
const SEEN: Record<string, number> = {};
const cost = (model: string): number => {
  const n = SEEN[model] ?? 0;
  SEEN[model] = n + 1;
  return ((CENTS[model] as readonly number[])[n] as number) * 10_000;
};
const TITLES = ['Flaky quota test', 'Readme rewrite', 'Invoice export', 'Search debounce', 'Release notes', 'Lint cleanup', 'Pricing table', 'Dark mode fix', 'Login redirect', 'Migration check'];
const session = (index: number) => {
  const model = Object.keys(SIGN_IN)[(index * 3) % 4] as string;
  const day = 16 + Math.floor(index / 2);
  // all the input a session read; nine tokens in ten came from the cache (the way the daemon counts: fresh input and cached input are two fields)
  const whole = Math.round((700_000 + (index % 7) * 210_000) * (SIZE[model] as number));
  const cached = Math.round(whole * 0.9);
  const input = whole - cached;
  const output = 18_000 + (index % 5) * 9_000;
  return rawRow({
    id: `s-${String(index)}`,
    agent: SIGN_IN[model],
    model,
    pricingModel: model,
    harness: model.startsWith('gpt') ? 'codex' : 'claude',
    label: TITLES[index % TITLES.length] as string,
    cwd: '/Users/kai/code/ledger',
    day: `2026-10-${String(day)}`,
    week: '2026-W43',
    createdAt: `2026-10-${String(day)}T${index % 2 === 0 ? '09' : '14'}:20:00.000Z`,
    // no pattern from day to day: an even spread over six tenths to one and a half of the model's typical session
    equivalentApiCostUsdMicros: cost(model),
    tokens: input + output,
    inputTokens: input,
    outputTokens: output,
    cachedInputTokens: cached,
    turns: 18 + (index % 6) * 7,
    durationMs: (35 + (index % 5) * 20) * 60_000,
    activeDurationMs: (9 + (index % 4) * 4) * 60_000,
    timeToFirstOutputMs: 2_100 + (index % 3) * 800,
    contextEndPercent: 38 + (index % 7) * 8,
  });
};
const sessions = Array.from({ length: 28 }, (_, index) => session(index));
const commands = commandCost(
  [
    commandRow('test', { outputTokens: { tokens: 214_000, estimated: true }, runs: 41, failed: 3, totalMs: 72 * 60_000, slowestMs: 270_000, usdFirst: 900_000, usdCarried: 2_300_000 }),
    commandRow('build', { outputTokens: { tokens: 96_000, estimated: true }, runs: 12, totalMs: 9 * 60_000, slowestMs: 80_000, usdFirst: 500_000, usdCarried: 1_100_000 }),
    commandRow('git', { outputTokens: { tokens: 31_400, estimated: true }, runs: 88, totalMs: 3 * 60_000, slowestMs: 9_000, usdFirst: 300_000, usdCarried: 900_000 }),
  ],
  { other: 3_100_000 },
);
const machine = {
  connection: daemonConnection({ daemonId: 'daemon-site', baseUrl: 'https://site.example.test', deviceId: 't' }),
  name: 'studio-mac',
};
const view =
  page === 'insights' ? (
    <AnalyticsOverviewPage
      machines={[machine]}
      now={() => new Date('2026-10-29T18:00:00Z')}
      requestAnalytics={async (_daemon, query) => rawResponse(sessions, query)}
      requestCommands={async (_daemon, from, to) => ({ v: 1, from, to, cost: commands, sessions: { counted: 28, notCounted: 0 } })}
    />
  ) : (
    <TimePanel client={client} pollMs={600_000} subject={FERRET} />
  );

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <main
      data-clip=""
      style={{
        maxWidth: 1_056,
        margin: '0 auto',
        background: 'var(--bg)',
        color: 'var(--fg)',
        ...(page === 'insights' ? { padding: `12px ${params.get('pad') ?? '16'}px 28px`, boxSizing: 'content-box' } : {}),
      }}
    >
      {view}
    </main>,
  );
