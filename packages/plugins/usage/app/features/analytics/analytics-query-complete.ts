/** Grammar-aware completion for the analytics query language: pure, over the protocol's own vocabulary so a newer daemon cannot make the page suggest a query its client rejects. */
import { AnalyticsAggregationSchema, AnalyticsLabelSchema, AnalyticsMetricSchema } from '../../../contract/index.ts';

type AnalyticsCompletionKind = 'aggregation' | 'keyword' | 'label' | 'metric' | 'operator' | 'range' | 'value';

export interface AnalyticsCompletion {
  readonly id: string;
  readonly kind: AnalyticsCompletionKind;
  readonly label: string;
  readonly detail?: string;
  readonly replacement: string;
  readonly group: string;
  readonly rankPriority: number;
}

export interface AnalyticsCompletionSources {
  readonly valuesFor?: (label: string) => readonly string[] | undefined;
  readonly treeIds?: readonly { readonly id: string; readonly detail?: string }[];
}

export interface AnalyticsCompletionResult {
  readonly context:
    | 'aggregation'
    | 'clause'
    | 'grouping-label'
    | 'matcher-label'
    | 'matcher-value'
    | 'metric'
    | 'range';
  readonly token: string;
  readonly replaceRange: { readonly start: number; readonly end: number };
  readonly candidates: readonly AnalyticsCompletion[];
  readonly pendingValueLabel?: string;
  readonly notice?: string;
}

const aggregations = AnalyticsAggregationSchema.options;
const labels = AnalyticsLabelSchema.options;
const metrics = AnalyticsMetricSchema.options;

/** One-click range choices and completions; the unit test parses every one with the protocol grammar. */
export const ANALYTICS_RANGE_PRESETS: readonly string[] = ['24h', '7d', '14d', '30d', '90d'];

/** Labels with a short list of values worth offering; the rest are unbounded. */
const VALUE_LABELS = new Set(
  'agent model context_window harness mode status label token_data day week runtime machine project'.split(' '),
);
const MAX_GROUPING_LABELS = 4;
const TOKEN_CHARACTER = /[A-Za-z0-9_.:@+*?/-]/;
const PRIORITY: Record<AnalyticsCompletionKind, number> = {
  aggregation: 100,
  keyword: 80,
  metric: 70,
  range: 65,
  label: 60,
  operator: 40,
  value: 20,
};

const labelDetail: Partial<Record<(typeof labels)[number], string>> = {
  id: 'exact session id',
  agent: 'agent name',
  model: 'reported model',
  context_window: 'context window in tokens',
  harness: 'claude or codex',
  mode: 'auto, interactive, …',
  status: 'completed, failed, running, …',
  label: 'batch label',
  cwd: 'working directory',
  repo: 'working directory alias',
  parent: 'immediate parent session',
  tree: 'whole lineage subtree',
  day: 'UTC day bucket',
  week: 'UTC week bucket',
  token_data: 'whether token counters are complete',
  runtime: 'the runtime the session ran on',
  project: 'repository of the working directory',
  session: 'exact session id',
  machine: 'the machine that ran it',
};

const metricDetail: Record<(typeof metrics)[number], string> = {
  tokens: 'all tokens',
  tokens_input: 'uncached input tokens (cache counted apart)',
  tokens_output: 'output tokens, reasoning included',
  tokens_cache_read: 'cached input read',
  tokens_cache_write: 'cached input written',
  tokens_reasoning: 'reasoning tokens',
  cost_usd: 'equivalent API cost in USD',
  cost_now_usd: "the same tokens at today's rates, in USD",
  turns: 'prompts answered',
  sessions: 'number of sessions',
  duration_active_seconds: 'time spent working a turn',
  duration_wall_seconds: 'session start to finish',
  duration_active_seconds_per_turn: 'active time per turn (sum or avg)',
};

const aggregationDetail: Record<(typeof aggregations)[number], string> = {
  sum: 'total across the group',
  avg: 'mean per session',
  min: 'smallest in the group',
  max: 'largest in the group',
  count: 'sessions only, no measures',
};

export const quoteAnalyticsValue = (value: string): string =>
  /^[A-Za-z0-9_./:@+*?-]+$/.test(value) ? value : JSON.stringify(value);

const completion = (
  kind: AnalyticsCompletionKind,
  label: string,
  replacement: string,
  group: string,
  detail?: string,
): AnalyticsCompletion => ({
  id: `${kind}:${label}`,
  kind,
  label,
  replacement,
  group,
  detail,
  rankPriority: PRIORITY[kind],
});

/** The score is how many typed characters appear in order. */
const fuzzyScore = (value: string, query: string): number => {
  let offset = 0;
  for (const character of query.toLowerCase()) {
    offset = value.toLowerCase().indexOf(character, offset);
    if (offset < 0) return 0;
    offset += 1;
  }
  return query.length;
};

export const rankAnalyticsCompletions = (
  candidates: readonly AnalyticsCompletion[],
  query: string,
  limit = 12,
): AnalyticsCompletion[] =>
  candidates
    .map((candidate, index) => ({
      candidate,
      index,
      score: query ? Math.max(fuzzyScore(candidate.label, query) * 3, fuzzyScore(candidate.detail ?? '', query)) : 1,
    }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.candidate.rankPriority - a.candidate.rankPriority || b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map(item => item.candidate);

/** Where the open bracket, brace, paren and last comma sit before the caret; a quoted literal hides its contents. */
const scanBefore = (before: string) => {
  const open = { '[': -1, '{': -1, '(': -1 };
  let lastComma = -1;
  let quote: string | undefined;
  for (let index = 0; index < before.length; index += 1) {
    const character = before[index] as string;
    if (quote) {
      if (character === '\\') index += 1;
      else if (character === quote) quote = undefined;
    } else if (character === '"' || character === "'") quote = character;
    else if (character in open) {
      open[character as keyof typeof open] = index;
      if (character !== '[') lastComma = -1;
    } else if (character === ']') open['['] = -1;
    else if (character === '}') open['{'] = -1;
    else if (character === ')') open['('] = -1;
    else if (character === ',') lastComma = index;
  }
  return { bracket: open['['], brace: open['{'], paren: open['('], lastComma, quoted: quote !== undefined };
};

const labelCandidates = (group: string, suffix: (label: string) => string, excluded = new Set<string>()) =>
  labels
    .filter(label => !excluded.has(label))
    .map(label => completion('label', label, suffix(label), group, labelDetail[label]));

const valueCandidates = (label: string, sources: AnalyticsCompletionSources) => {
  if (label === 'tree') {
    const ids = sources.treeIds ?? [];
    return ids.length
      ? {
          candidates: ids.map(entry =>
            completion('value', entry.id, quoteAnalyticsValue(entry.id), 'Sessions', entry.detail),
          ),
        }
      : { candidates: [], notice: 'tree filters take one exact session id.' };
  }
  if (!VALUE_LABELS.has(label))
    return { candidates: [], notice: `${label} values are unbounded; type an exact value or a glob.` };
  const values = sources.valuesFor?.(label);
  return values === undefined
    ? { candidates: [], pendingValueLabel: label }
    : { candidates: values.map(value => completion('value', value, quoteAnalyticsValue(value), 'Values')) };
};

export function analyticsCompletions(
  text: string,
  caret: number,
  sources: AnalyticsCompletionSources = {},
): AnalyticsCompletionResult {
  const position = Math.max(0, Math.min(text.length, Math.trunc(caret)));
  const before = text.slice(0, position);
  const scan = scanBefore(before);
  /** The token under the caret, reaching back no further than `floor`, and what to offer for it. */
  const at = (
    context: AnalyticsCompletionResult['context'],
    floor: number,
    offer: (token: string) => Partial<AnalyticsCompletionResult>,
  ): AnalyticsCompletionResult => {
    let start = position;
    let end = position;
    while (start > floor && TOKEN_CHARACTER.test(text[start - 1] as string)) start -= 1;
    while (end < text.length && TOKEN_CHARACTER.test(text[end] as string)) end += 1;
    const token = text.slice(start, position);
    return { context, token, replaceRange: { start, end }, candidates: [], ...offer(token) };
  };

  if (scan.quoted)
    return {
      context: 'matcher-value',
      token: '',
      replaceRange: { start: position, end: position },
      candidates: [],
      notice: 'Close the quote to continue.',
    };

  if (scan.bracket >= 0 && scan.brace < 0)
    return at('range', scan.bracket + 1, token => ({
      candidates: rankAnalyticsCompletions(
        ANALYTICS_RANGE_PRESETS.map(preset =>
          completion('range', preset, `${preset}]`, 'Ranges', `the last ${preset}`),
        ),
        token,
      ),
      notice: 'or an absolute range, 2026-10-01..2026-10-20',
    }));

  if (scan.brace >= 0) {
    const segmentStart = Math.max(scan.brace, scan.lastComma) + 1;
    const matcher = before.slice(segmentStart).match(/^(\s*)([A-Za-z_][A-Za-z0-9_]*)(\s*)(=~|=)(\s*)/);
    if (matcher)
      return at('matcher-value', segmentStart + matcher[0].length, token => {
        if (matcher[2] === 'tree' && matcher[4] === '=~')
          return { notice: 'tree filters take one exact session id — use tree= instead of tree=~.' };
        const values = valueCandidates(matcher[2] as string, sources);
        return { ...values, candidates: rankAnalyticsCompletions(values.candidates, token) };
      });
    return at('matcher-label', segmentStart, token => {
      const operators = (labels as readonly string[]).includes(token)
        ? [
            completion('operator', `${token}=`, `${token}=`, 'Operators', 'exact match'),
            ...(token === 'tree'
              ? []
              : [completion('operator', `${token}=~`, `${token}=~`, 'Operators', 'case-insensitive glob')]),
          ]
        : [];
      return {
        candidates: rankAnalyticsCompletions([...labelCandidates('Labels', label => `${label}=`), ...operators], token),
      };
    });
  }

  const beforeParen = before.slice(0, scan.paren);
  if (scan.paren >= 0 && /\b(?:sum|avg|min|max|count)\s*$/i.test(beforeParen))
    return at('metric', scan.paren + 1, token => ({
      candidates: rankAnalyticsCompletions(
        metrics.map(name => completion('metric', name, `${name})`, 'Metrics', metricDetail[name])),
        token,
        metrics.length,
      ),
    }));

  if (scan.paren >= 0 && /\bby\s*$/i.test(beforeParen))
    return at('grouping-label', Math.max(scan.paren, scan.lastComma) + 1, token => {
      const listed = before
        .slice(scan.paren + 1)
        .split(',')
        .map(part => part.trim())
        .filter(Boolean);
      const used = new Set(token ? listed.slice(0, -1) : listed);
      if (used.size >= MAX_GROUPING_LABELS)
        return { notice: `at most ${MAX_GROUPING_LABELS} grouping labels are allowed` };
      return {
        candidates: rankAnalyticsCompletions(
          labelCandidates('Group by', label => label, used),
          token,
        ),
      };
    });

  return at('aggregation', 0, token => {
    const head = before.slice(0, before.length - token.length).match(/^\s*([A-Za-z]+)\b/);
    if (!head || !(aggregations as readonly string[]).includes(head[1]?.toLowerCase() as string))
      return {
        candidates: rankAnalyticsCompletions(
          [
            ...aggregations.map(name =>
              completion('aggregation', name, `${name} `, 'Aggregations', aggregationDetail[name]),
            ),
            completion('keyword', '{', '{', 'Filters', 'raw rows for a filter'),
            ...labelCandidates('Filters', label => `{${label}=`),
          ],
          token,
        ),
      };
    return {
      context: 'clause',
      candidates: rankAnalyticsCompletions(
        [
          ...(/^\s*[A-Za-z]+\s*\(/.test(before)
            ? []
            : [completion('keyword', '(', '(', 'Metric', 'pick the quantity to aggregate')]),
          ...(/\bby\s*\(/i.test(before)
            ? []
            : [completion('keyword', 'by', 'by (', 'Grouping', 'group the result by labels')]),
          ...(before.includes('[')
            ? []
            : [completion('keyword', '[', '[', 'Range', 'only recent sessions, e.g. [7d]')]),
          completion('keyword', '{', '{', 'Filters', 'restrict the matched sessions'),
          ...labelCandidates('Filters', label => `{${label}=`),
        ],
        token,
      ),
    };
  });
}
