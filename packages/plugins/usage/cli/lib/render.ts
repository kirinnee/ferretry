/** The stable, colour-free terminal forms of `fy usage` and `fy usage spend`. `--json` callers get the protocol object verbatim instead. */
import {
  ANALYTICS_INCOMPLETE_RANKING,
  type AnalyticsAggregateResult,
  type AnalyticsMeasure,
  type AnalyticsMeasureKey,
  type AnalyticsRawSession,
  type AnalyticsResponse,
  analyticsRankingIncomplete,
  type CostFigure,
  type CostWindows,
  costWords,
  figureKind,
  type LiveCost,
  nothingRead,
  normalizeAnalyticsResponse,
  partlyRead,
  sessionsMissing,
} from '../../contract/index.ts';

/** Stands in for a value the index does not know. Never a zero: zero is a different fact. */
const DASH = '—';

function compactNumber(value: number): string {
  const absolute = Math.abs(value);
  if (absolute < 1_000) return Number.isInteger(value) ? String(value) : value.toFixed(1);
  if (absolute < 1_000_000) return `${(value / 1_000).toFixed(1)}k`;
  if (absolute < 1_000_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
  return `${(value / 1_000_000_000).toFixed(1)}b`;
}

/** Milliseconds as the largest unit that keeps the number small. */
function duration(milliseconds: number): string {
  if (milliseconds < 1_000) return `${Math.round(milliseconds)}ms`;
  const seconds = Math.round(milliseconds / 1_000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
}

const percent = (value: number): string => `${value.toFixed(Math.abs(value) >= 10 ? 1 : 2)}%`;

/** Enough decimals that a cheap run is not rounded to nothing. */
function usdMicros(micros: number): string {
  const dollars = micros / 1_000_000;
  const magnitude = Math.abs(dollars);
  const decimals = magnitude >= 10 ? 2 : magnitude >= 0.1 ? 3 : 4;
  return `$${dollars.toFixed(decimals)}`;
}

/** Any group short of its total is suffixed `[known/total]`, so a partial sum never reads as fact. */
function measure(value: AnalyticsMeasure, format: (number: number) => string): string {
  const coverage = value.known < value.total ? `[${value.known}/${value.total}]` : '';
  return `${value.value === null ? DASH : format(value.value)}${coverage}`;
}

/** A fixed-width table with two-space gaps; the last column is never padded, so no row carries trailing blanks. */
function renderTable(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const widths = header.map((title, column) =>
    rows.reduce((widest, row) => Math.max(widest, row[column]?.length ?? 0), title.length),
  );
  const line = (cells: readonly string[]): string =>
    cells
      .map((cell, column) => (column === cells.length - 1 ? cell : cell.padEnd(widths[column] ?? cell.length)))
      .join('  ');
  return [line(header), line(widths.map(width => '─'.repeat(width))), ...rows.map(line)].join('\n');
}

// ── fy usage ─────────────────────────────────────────────────────────────────────────────────────

/** Names the OPERATOR as the source of the rates; what it must never stop saying is that this is not a bill. */
const EQUIVALENT_API_COST_CAVEAT =
  'Equivalent API cost is what this usage would cost at the rates this daemon’s operator configured — a comparison, not a bill.';
const COVERAGE_LEGEND =
  '[known/total] marks a group the index cannot fully account for; no zero or partial value is substituted.';
const NO_MATCHES = 'No sessions match the query.';

/** The aggregate columns after GROUP and SESSIONS, and the measure each reads. */
const MEASURE_COLUMNS: readonly (readonly [string, AnalyticsMeasureKey, (value: number) => string])[] = [
  ['INPUT', 'inputTokens', compactNumber],
  ['OUTPUT', 'outputTokens', compactNumber],
  ['CACHE READ', 'cachedInputTokens', compactNumber],
  ['CACHE WRITE', 'cacheWriteInputTokens', compactNumber],
  ['TOTAL', 'tokens', compactNumber],
  ['EQUIV API COST', 'equivalentApiCostUsdMicros', usdMicros],
  ['TURNS', 'turns', compactNumber],
  ['DURATION', 'durationMs', duration],
  ['ACTIVE', 'activeDurationMs', duration],
  ['TTFO', 'timeToFirstOutputMs', duration],
  ['CTX END', 'contextEndPercent', percent],
];
const RATE_HEADER = ['STALL', 'FAIL', 'DONE'];
const RAW_HEADER = [
  'ID',
  'STATUS',
  'AGENT',
  'MODEL',
  'HARNESS',
  'LABEL',
  'TOKENS',
  'EQUIV API COST',
  'TURNS',
  'DURATION',
  'ACTIVE',
];

/** An ungrouped query covers everything. */
function groupLabel(labels: Record<string, string | null>): string {
  const entries = Object.entries(labels);
  return entries.length === 0 ? 'all' : entries.map(([label, value]) => `${label}=${value ?? DASH}`).join(', ');
}

/** Most expensive group first, unknown cost last; ties break on sessions then group label, so the table is reproducible. */
function byCostDescending(left: AnalyticsAggregateResult, right: AnalyticsAggregateResult): number {
  const leftCost = left.equivalentApiCostUsdMicros.value;
  const rightCost = right.equivalentApiCostUsdMicros.value;
  if (leftCost === null && rightCost !== null) return 1;
  if (rightCost === null && leftCost !== null) return -1;
  if (leftCost !== null && rightCost !== null && leftCost !== rightCost) return rightCost - leftCost;
  if (left.sessions !== right.sessions) return right.sessions - left.sessions;
  return groupLabel(left.labels).localeCompare(groupLabel(right.labels));
}

const rates = ({ rates: r }: AnalyticsAggregateResult): string[] => [
  percent(r.stall),
  percent(r.failure),
  percent(r.completion),
];
const text = (value: string | null): string => value ?? DASH;
const figure = (value: number | null, format: (number: number) => string): string =>
  value === null ? DASH : format(value);

function rawRow(row: AnalyticsRawSession): string[] {
  return [
    row.id,
    text(row.status),
    text(row.agent),
    text(row.model),
    text(row.harness),
    text(row.label),
    figure(row.tokens, compactNumber),
    figure(row.equivalentApiCostUsdMicros, usdMicros),
    figure(row.turns, compactNumber),
    figure(row.durationMs, duration),
    figure(row.activeDurationMs, duration),
  ];
}

function body(response: AnalyticsResponse): string[] {
  if (response.results.length === 0) return [NO_MATCHES];
  if (response.kind === 'raw') {
    const table = renderTable(RAW_HEADER, response.results.map(rawRow));
    return response.truncated
      ? [table, '', `Showing ${response.limit} of ${response.scope.matched} rows; add a filter.`]
      : [table];
  }
  const head = ['GROUP', 'SESSIONS'];
  const lead = (row: AnalyticsAggregateResult) => [groupLabel(row.labels), String(row.sessions)];
  if (response.aggregation === 'count')
    return [
      renderTable(
        [...head, ...RATE_HEADER],
        response.results.map(row => [...lead(row), ...rates(row)]),
      ),
    ];
  const rows = [...response.results].sort(byCostDescending);
  return [
    renderTable(
      [...head, ...MEASURE_COLUMNS.map(([title]) => title), ...RATE_HEADER],
      rows.map(row => [
        ...lead(row),
        ...MEASURE_COLUMNS.map(([, key, format]) => measure(row[key], format)),
        ...rates(row),
      ]),
    ),
  ];
}

export function renderAnalytics(answer: AnalyticsResponse): string {
  const response = normalizeAnalyticsResponse(answer);
  const { index } = response;
  const pending = index.pendingTranscriptSources ? ` (${index.pendingTranscriptSources} pending)` : '';
  const errors = index.sourceErrors ? `, ${index.sourceErrors} errors` : '';
  const lines = [
    `All sessions: ${response.scope.indexed} indexed, ${response.scope.matched} matched`,
    `Query: ${response.query === '' ? '(none)' : response.query}`,
    '',
    ...body(response),
    '',
    `Token index: ${index.tokenSessions}/${index.sessions} sessions known; ${index.indexedTranscriptSources}/${index.transcriptSources} transcript sources indexed${pending}${errors}.`,
  ];
  if (analyticsRankingIncomplete(response)) lines.push(ANALYTICS_INCOMPLETE_RANKING);
  if (index.refreshing) lines.push('Token backfill is running in the daemon.');
  lines.push(COVERAGE_LEGEND, EQUIVALENT_API_COST_CAVEAT);
  return lines.join('\n');
}

// ── fy usage spend ───────────────────────────────────────────────────────────────────────────────

const WINDOWS = ['1h', '24h', '7d'] as const;

/** One figure by the shared `costWords` rule: `~` an estimate, `*` a floor, `unpriced (n)` calls with no price at all (never $0), `not read yet` / `not counted yet` no call reached. */
export const costCell = (figure: CostFigure, coverage?: LiveCost['coverage'], partial = false): string =>
  costWords(figure, coverage, usdMicros, false, partial);

/** `floor` names windows that lost calls to a session's cell cap: each is a floor, marked like a partial read. */
const cells = (
  windows: CostWindows,
  coverage?: LiveCost['coverage'],
  partial = false,
  floor: readonly (typeof WINDOWS)[number][] = [],
): string[] => WINDOWS.map(key => costCell(windows[key], coverage, partial || floor.includes(key)));

const breakdown = (title: string, rows: LiveCost['leads'], coverage: LiveCost['coverage']): string[] =>
  rows.length === 0
    ? []
    : [
        '',
        renderTable(
          [title, 'SESSIONS', ...WINDOWS],
          rows.map(row => [row.label, String(row.sessions), ...cells(row.windows, coverage, false, row.floor)]),
        ),
      ];

/** The line `fy usage` adds for live sessions, and the sentence that says why when some are only partly read. */
export const liveCostSummary = (cost: LiveCost): string =>
  [
    `Live sessions (API-equivalent estimate): ${WINDOWS.map(key => `${key} ${costCell(cost.windows[key], cost.coverage, cost.floor?.includes(key) === true)}`).join(' · ')} — \`fy usage spend\` for the breakdown`,
    ...((partlyRead(cost.coverage) || (cost.floor?.length ?? 0) > 0) && cost.coverage.why !== undefined
      ? [cost.coverage.why]
      : []),
  ].join('\n');

/** What live sessions cost over the last hour, day and week; every number marked, every gap said. */
export function renderLiveCost(cost: LiveCost): string[] {
  const hasFigures = (session: LiveCost['sessions'][number]) =>
    session.status === 'read' || session.status === 'partial';
  const kinds = new Set(
    [
      cost.windows,
      ...cost.leads.map(row => row.windows),
      ...cost.logins.map(row => row.windows),
      ...cost.models.map(row => row.windows),
      ...cost.sessions.filter(hasFigures).map(session => session.windows),
    ]
      .flatMap(windows => WINDOWS.map(key => windows[key]))
      .map(figureKind),
  );
  const floor =
    kinds.has('floor') ||
    partlyRead(cost.coverage) ||
    (cost.floor?.length ?? 0) > 0 ||
    (!nothingRead(cost.coverage) && sessionsMissing(cost.coverage) > 0);
  const sessions = cost.sessions.map(session => [
    session.name,
    hasFigures(session) ? session.state : session.status,
    ...(hasFigures(session)
      ? cells(session.windows, undefined, session.status === 'partial', session.floor)
      : WINDOWS.map(() => DASH)),
    session.total === null ? DASH : costCell(session.total, undefined, session.status === 'partial'),
  ]);
  return [
    `Live session spend — ${cost.note}`,
    '',
    renderTable(['ALL SESSIONS', ...WINDOWS], [['(all)', ...cells(cost.windows, cost.coverage, false, cost.floor)]]),
    ...breakdown('LEAD (WITH HELPERS)', cost.leads, cost.coverage),
    ...breakdown('SIGN-IN', cost.logins, cost.coverage),
    ...breakdown('MODEL', cost.models, cost.coverage),
    ...(sessions.length === 0 ? [] : ['', renderTable(['SESSION', 'STATE', ...WINDOWS, 'RUN SO FAR'], sessions)]),
    ...cost.sessions
      .filter(session => session.note !== undefined)
      .map(session => `${session.name}: ${session.note ?? ''}`),
    ...(cost.coverage.omitted > 0
      ? [`${String(cost.coverage.omitted)} quieter sessions are not listed; every total above counts them.`]
      : []),
    ...(cost.coverage.why === undefined ? [] : [cost.coverage.why]),
    ...(floor
      ? [
          '* a floor: some calls had no price in the catalog, some sessions are not counted yet or only partly read, or a long session lost its oldest detail. None is ever counted as free.',
        ]
      : []),
    ...(kinds.has('unpriced')
      ? ['unpriced (n): n calls ran and none had a price in the catalog, so there is no figure; it is not $0.']
      : []),
    ...(partlyRead(cost.coverage)
      ? ['not counted yet: a partly read session whose read has not reached a call; it is not $0.']
      : []),
  ];
}
