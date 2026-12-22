/** The bounded PromQL-like insights query: parsed into data, written back in one canonical spelling (grammar: docs/insights-query.md). */
import {
  ANALYTICS_RATIO_METRICS,
  type AnalyticsAggregation,
  AnalyticsAggregationSchema,
  type AnalyticsLabel,
  AnalyticsLabelSchema,
  type AnalyticsMatcher,
  type AnalyticsMetric,
  AnalyticsMetricSchema,
  type AnalyticsRange,
  type ParsedAnalyticsQuery,
} from './analytics.ts';
import { InstantSchema } from './common.ts';

export const DEFAULT_ANALYTICS_QUERY = 'sum by (day)';
export const DEFAULT_SESSION_ANALYTICS_QUERY = 'sum by (model)';
export const MAX_ANALYTICS_QUERY_CHARS = 2_048;
export const MAX_ANALYTICS_GROUP_LABELS = 4;
/** The wire code the daemon refuses an over-limit query with; the page reads it to explain the fix. */
export const ANALYTICS_TOO_MANY_GROUPS_CODE = 'too_many_groups';

const RANGE_UNIT_SECONDS = { s: 1, m: 60, h: 3_600, d: 86_400, w: 604_800 } as const;
type RangeUnit = keyof typeof RANGE_UNIT_SECONDS;
/** About ten years: past it a window's start leaves the instants an ISO timestamp can spell. */
const MAX_RANGE_SECONDS = 3_660 * RANGE_UNIT_SECONDS.d;
/** Written largest first. Weeks are accepted and never emitted, so `[14d]` stays `[14d]`. */
const CANONICAL_RANGE_UNITS: readonly RangeUnit[] = ['d', 'h', 'm', 's'];

const DAY_MS = 86_400_000;
/** 9999-12-31T23:59:59.999Z, the last instant a four-digit-year ISO timestamp spells. */
const MAX_INSTANT_MS = 253_402_300_799_999;

// Derived from the schemas, never respelled: a label added there must parse here too.
const AGGREGATIONS: readonly AnalyticsAggregation[] = AnalyticsAggregationSchema.options;
const LABELS: readonly AnalyticsLabel[] = AnalyticsLabelSchema.options;
const METRICS: readonly AnalyticsMetric[] = AnalyticsMetricSchema.options;
const aggregations = new Set<string>(AGGREGATIONS);
const labels = new Set<string>(LABELS);
const metrics = new Set<string>(METRICS);

export class AnalyticsQueryError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'AnalyticsQueryError';
  }
}

/** Its own type so the daemon gives it a code and the page says "add a matcher"; still the CALLER's question to rewrite. */
export class AnalyticsGroupLimitError extends AnalyticsQueryError {
  public readonly limit: number;

  public constructor(limit: number) {
    super(`analytics query produces more than ${limit} groups; add a matcher`);
    this.name = 'AnalyticsGroupLimitError';
    this.limit = limit;
  }
}

const fail = (message: string): never => {
  throw new AnalyticsQueryError(message);
};

interface QueryParts {
  readonly aggregation?: AnalyticsAggregation;
  readonly metric?: AnalyticsMetric;
  readonly groupBy: readonly AnalyticsLabel[];
  readonly matchers: readonly AnalyticsMatcher[];
  readonly range?: AnalyticsRange;
}

const MATCHER_HEAD = /^\s*[A-Za-z_][A-Za-z0-9_]*\s*(?:==|=~|=)\s*$/;

/** A quote opens a value only straight after `label op`, so a `,` or `}` inside a quoted value never splits or closes the selector. */
function scanMatchers(source: string, from: number, closing: boolean): { parts: string[]; end: number } {
  const parts: string[] = [];
  let start = from;
  let quote: '"' | "'" | undefined;
  let escaped = false;
  for (let index = from; index < source.length; index += 1) {
    const char = source[index]!;
    if (escaped) escaped = false;
    else if (char === '\\' && quote !== undefined) escaped = true;
    else if (char === '"' || char === "'") {
      if (quote === char) quote = undefined;
      else if (quote === undefined && MATCHER_HEAD.test(source.slice(start, index))) quote = char;
    } else if (quote === undefined && char === ',') {
      parts.push(source.slice(start, index));
      start = index + 1;
    } else if (quote === undefined && closing && char === '}') {
      parts.push(source.slice(start, index));
      return { parts, end: index };
    }
  }
  if (closing)
    fail(quote === undefined ? 'unterminated filter selector: expected }' : 'unterminated quoted filter value');
  parts.push(source.slice(start));
  return { parts, end: source.length };
}

function parseValue(source: string): string {
  const value = source.trim();
  if (value === '') fail('filter values may not be empty');
  const first = value[0];
  if (first !== '"' && first !== "'") return value;
  if (value.length < 2 || value.at(-1) !== first) fail('unterminated quoted filter value');
  // Double-quoted values are JSON strings, so CR, BS, FF, NUL, \uXXXX and surrogate pairs round-trip against JSON.stringify.
  if (first === '"') {
    try {
      return JSON.parse(value) as string;
    } catch {
      return fail('malformed double-quoted filter value');
    }
  }
  let result = '';
  for (let index = 1; index < value.length - 1; index += 1) {
    const char = value[index]!;
    if (char !== '\\') {
      result += char;
      continue;
    }
    index += 1;
    const escaped = value[index]!;
    result += SINGLE_QUOTE_ESCAPES[escaped] ?? escaped;
  }
  return result;
}

const SINGLE_QUOTE_ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t' };

const unknownLabel = (label: string): never =>
  fail(`unknown analytics label ${JSON.stringify(label)} (choose ${LABELS.join(', ')})`);

function parseMatchers(parts: readonly string[]): AnalyticsMatcher[] {
  return parts.flatMap(raw => {
    const part = raw.trim();
    if (part === '') return [];
    const match = part.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*(==|=~|=)\s*(.+)$/s);
    if (match === null) return fail(`could not parse filter matcher ${JSON.stringify(part)}`);
    const label = match[1]!;
    if (!labels.has(label)) unknownLabel(label);
    const syntaxOp = match[2] as '==' | '=' | '=~';
    const op = syntaxOp === '=~' ? '=~' : '=';
    const value = parseValue(match[3]!);
    const wildcard = syntaxOp !== '==' && (op === '=~' || /[*?]/.test(value));
    if (label === 'tree' && wildcard) fail('tree filters take one exact session id: use {tree=<session-id>}');
    return [{ label: label as AnalyticsLabel, op, value, wildcard }];
  });
}

function parseGroupBy(source: string): AnalyticsLabel[] {
  const groupBy: AnalyticsLabel[] = [];
  for (const raw of source.split(',')) {
    const label = raw.trim();
    if (label === '') continue;
    if (!labels.has(label)) unknownLabel(label);
    if (groupBy.includes(label as AnalyticsLabel)) fail(`duplicate grouping label ${JSON.stringify(label)}`);
    groupBy.push(label as AnalyticsLabel);
  }
  if (groupBy.length === 0) fail('by (...) needs at least one label');
  if (groupBy.length > MAX_ANALYTICS_GROUP_LABELS)
    fail(`at most ${MAX_ANALYTICS_GROUP_LABELS} grouping labels are allowed`);
  return groupBy;
}

/** One end of an absolute range, in epoch ms, and whether it was written as a date (a UTC day; `end` makes it inclusive). */
function rangeBound(source: string, end: boolean): { readonly at: number; readonly date: boolean } {
  const text = source.trim();
  const date = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (date !== null) {
    const start = Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
    // Date.UTC rolls 2026-02-30 over into March; a date that does not name itself is not a date.
    if (new Date(start).toISOString().slice(0, 10) !== text)
      fail(`range date ${JSON.stringify(text)} is not a calendar date`);
    return { at: end ? start + DAY_MS : start, date: true };
  }
  if (!InstantSchema.safeParse(text).success)
    fail(`range bound ${JSON.stringify(text)} must be a date (2026-10-01) or an ISO instant with a timezone`);
  return { at: Date.parse(text), date: false };
}

function parseRange(source: string): AnalyticsRange {
  const text = source.trim();
  const relative = text.match(/^(\d{1,9})([A-Za-z]+)$/);
  if (relative !== null) {
    const unit = relative[2]! as RangeUnit;
    if (!Object.hasOwn(RANGE_UNIT_SECONDS, unit))
      fail(`unknown range unit ${JSON.stringify(relative[2])} (choose ${Object.keys(RANGE_UNIT_SECONDS).join(', ')})`);
    const seconds = Number(relative[1]) * RANGE_UNIT_SECONDS[unit];
    if (seconds === 0) fail('a range must be longer than zero');
    if (seconds > MAX_RANGE_SECONDS) fail(`a range may be at most ${MAX_RANGE_SECONDS / 86_400}d`);
    return { kind: 'relative', seconds };
  }
  const bounds = text.split('..');
  if (bounds.length !== 2) fail('a range must look like [7d] or [2026-10-01..2026-10-20]');
  const from = rangeBound(bounds[0]!, false);
  const to = rangeBound(bounds[1]!, true);
  if (from.at < 0 || to.at > MAX_INSTANT_MS) fail('range bounds must fall in 1970..9999');
  // One date bound and one instant bound are ordered on the reader's clock, which only the daemon knows.
  if (from.date === to.date && !(from.at < to.at)) fail('a range must end after it starts');
  return {
    kind: 'absolute',
    from: new Date(from.at).toISOString(),
    to: new Date(to.at).toISOString(),
    dates: { from: from.date, to: to.date },
  };
}

const quoteValue = (value: string): string => (/^[A-Za-z0-9_./:@+*?-]+$/.test(value) ? value : JSON.stringify(value));

/** A bound written as it was read: a date only where it was one, else the exact instant. */
function formatBound(instant: string, end: boolean, date: boolean): string {
  const at = Date.parse(instant);
  if (!date || at % DAY_MS !== 0) return new Date(at).toISOString();
  return new Date(end ? at - DAY_MS : at).toISOString().slice(0, 10);
}

function formatRange(range: AnalyticsRange): string {
  if (range.kind === 'absolute')
    return `[${formatBound(range.from, false, range.dates?.from === true)}..${formatBound(range.to, true, range.dates?.to === true)}]`;
  // `s` divides every whole number of seconds, so the find cannot miss.
  const unit = CANONICAL_RANGE_UNITS.find(candidate => range.seconds % RANGE_UNIT_SECONDS[candidate] === 0) ?? 's';
  return `[${range.seconds / RANGE_UNIT_SECONDS[unit]}${unit}]`;
}

/** Written from parts WITHOUT checking them, so private: `formatAnalyticsQuery` re-parses what this writes. */
function emit(parts: QueryParts): string {
  let head = parts.metric ?? '';
  if (parts.aggregation !== undefined)
    head = parts.metric === undefined ? parts.aggregation : `${parts.aggregation}(${parts.metric})`;
  const grouping = parts.groupBy.length === 0 ? '' : ` by (${parts.groupBy.join(', ')})`;
  const filters = parts.matchers.map(matcher => {
    const operator = matcher.op === '=' && !matcher.wildcard && /[*?]/.test(matcher.value) ? '==' : matcher.op;
    return `${matcher.label}${operator}${quoteValue(matcher.value)}`;
  });
  const selector = filters.length === 0 ? '' : ` {${filters.join(', ')}}`;
  const range = parts.range === undefined ? '' : ` ${formatRange(parts.range)}`;
  // Every session, raw, is `{}`: an empty string is the DEFAULT query.
  return `${head}${grouping}${selector}${range}`.trim() || '{}';
}

/** For editors (metric picker, range chips) that change a parsed query: the result is re-parsed, so parts the grammar refuses raise here. */
export function formatAnalyticsQuery(parts: QueryParts): string {
  return parseAnalyticsQuery(emit(parts)).canonical;
}

/** Force a query onto one exact session and expose the enforced scope canonically. */
export function scopeAnalyticsQuery(input: string | undefined, sessionId: string): string {
  // Trim only gates an all-whitespace id; the exact bytes must survive into the mandatory matcher.
  if (sessionId.trim() === '') fail('session analytics scope needs an exact session id');
  const parsed = parseAnalyticsQuery((input ?? '').trim() || DEFAULT_SESSION_ANALYTICS_QUERY);
  return emit({
    ...parsed,
    matchers: [
      ...parsed.matchers.filter(matcher => matcher.label !== 'id'),
      { label: 'id', op: '=', value: sessionId, wildcard: false },
    ],
  });
}

/** A left-to-right reader over one query string. */
class Cursor {
  public index = 0;

  public readonly source: string;

  // A plain field, not a parameter property: vite.config.ts loads this through Node's strip-only TypeScript.
  public constructor(source: string) {
    this.source = source;
  }

  private skipSpace(): void {
    while (this.index < this.source.length && /\s/.test(this.source[this.index]!)) this.index += 1;
  }

  private wordAt(): string | undefined {
    this.skipSpace();
    return this.source.slice(this.index).match(/^[A-Za-z_][A-Za-z0-9_]*/)?.[0];
  }

  public peek(): string | undefined {
    this.skipSpace();
    return this.source[this.index];
  }

  /** The identifier at the cursor, consumed. */
  public word(): string | undefined {
    const word = this.wordAt();
    if (word !== undefined) this.index += word.length;
    return word;
  }

  /** Whether the identifier at the cursor is `word` (any case), not consumed. */
  public at(word: string): boolean {
    return this.wordAt()?.toLowerCase() === word;
  }

  public rest(): string {
    return this.source.slice(this.index).trim();
  }
}

interface Body {
  matchers?: AnalyticsMatcher[];
  range?: AnalyticsRange;
}

/** `by (label, …)` at the cursor, consumed. */
function readGroupBy(cursor: Cursor): AnalyticsLabel[] {
  cursor.word();
  cursor.peek();
  const grouping = cursor.source.slice(cursor.index).match(/^\(\s*([^)]*)\s*\)/);
  if (grouping === null) return fail('grouping must look like by (model, status)');
  cursor.index += grouping[0].length;
  return parseGroupBy(grouping[1]!);
}

/** An optional `{…}` selector and an optional `[…]` range at the cursor, into `body`. */
function readBody(cursor: Cursor, body: Body): void {
  if (cursor.peek() === '{') {
    if (body.matchers !== undefined) fail('filters may be given once');
    const { parts, end } = scanMatchers(cursor.source, cursor.index + 1, true);
    body.matchers = parseMatchers(parts);
    cursor.index = end + 1;
  }
  if (cursor.peek() === '[') {
    if (body.range !== undefined) fail('a range may be given once');
    const end = cursor.source.indexOf(']', cursor.index);
    if (end === -1) fail('unterminated range: expected ]');
    body.range = parseRange(cursor.source.slice(cursor.index + 1, end));
    cursor.index = end + 1;
  }
}

function readMetric(cursor: Cursor): AnalyticsMetric {
  const name = cursor.word();
  if (name === undefined || !metrics.has(name))
    fail(`unknown analytics metric ${JSON.stringify(name ?? cursor.rest())} (choose ${METRICS.join(', ')})`);
  return name as AnalyticsMetric;
}

/** query = [ head ] [ selector ] [ range ]; head = agg [ "(" metric ")" ] [ by ] | agg [ by ] "(" metric [ selector ] [ range ] ")" [ by ] | metric (raw rows, sorted by it) */
export function parseAnalyticsQuery(input?: string): ParsedAnalyticsQuery {
  const source = (input ?? '').trim() || DEFAULT_ANALYTICS_QUERY;
  if (source.length > MAX_ANALYTICS_QUERY_CHARS)
    fail(`analytics query exceeds ${MAX_ANALYTICS_QUERY_CHARS} characters`);

  const cursor = new Cursor(source);
  let aggregation: AnalyticsAggregation | undefined;
  let metric: AnalyticsMetric | undefined;
  let groupBy: AnalyticsLabel[] = [];
  const body: Body = {};

  const head = cursor.peek() === '{' || cursor.peek() === '[' ? undefined : cursor.word();
  if (head !== undefined && aggregations.has(head.toLowerCase())) {
    aggregation = head.toLowerCase() as AnalyticsAggregation;
    if (cursor.at('by')) groupBy = readGroupBy(cursor);
    if (cursor.peek() === '(') {
      cursor.index += 1;
      metric = readMetric(cursor);
      readBody(cursor, body);
      if (cursor.peek() !== ')') fail(`expected ) after ${aggregation}(${metric}`);
      cursor.index += 1;
    }
    if (cursor.at('by')) {
      if (groupBy.length > 0) fail('by (...) may be given once');
      groupBy = readGroupBy(cursor);
    }
    if (metric !== undefined && ANALYTICS_RATIO_METRICS.has(metric) && aggregation !== 'sum' && aggregation !== 'avg')
      fail(`${metric} is a ratio of sums: use sum(${metric}) or avg(${metric})`);
    if (aggregation === 'count' && metric !== undefined && metric !== 'sessions')
      fail('count counts sessions: write count or count(sessions)');
  } else if (head !== undefined && head.toLowerCase() === 'by') {
    fail('by (...) requires an aggregation');
  } else if (head !== undefined && metrics.has(head)) {
    metric = head as AnalyticsMetric;
    if (cursor.at('by')) fail('by (...) requires an aggregation');
  } else if (head !== undefined) {
    fail(
      `unknown analytics aggregation or metric ${JSON.stringify(head)} (choose ${AGGREGATIONS.join(', ')}, or a metric: ${METRICS.join(', ')})`,
    );
  }

  readBody(cursor, body);
  if (cursor.rest() !== '') fail(`unexpected analytics query suffix ${JSON.stringify(cursor.rest())}`);

  const parts: ParsedAnalyticsQuery = {
    source,
    canonical: '',
    ...(aggregation === undefined ? {} : { aggregation }),
    ...(metric === undefined ? {} : { metric }),
    groupBy,
    matchers: body.matchers ?? [],
    ...(body.range === undefined ? {} : { range: body.range }),
  };
  const canonical = emit(parts);
  // Escaping can lengthen a value six-fold, and every accepted query's canonical form must parse back.
  if (canonical.length > MAX_ANALYTICS_QUERY_CHARS)
    fail(`analytics query exceeds ${MAX_ANALYTICS_QUERY_CHARS} characters once written canonically`);
  return { ...parts, canonical };
}

/** Convert glob syntax to an escaped SQL LIKE pattern for the adapter. */
export function matcherLikePattern(value: string): string {
  let result = '';
  for (const char of value) {
    if (char === '*') result += '%';
    else if (char === '?') result += '_';
    else if (char === '%' || char === '_' || char === '\\') result += `\\${char}`;
    else result += char;
  }
  return result;
}
