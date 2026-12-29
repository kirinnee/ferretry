/**
 * THE WORDS OF THE INSIGHTS OVERVIEW and the ONE CLOSED LINE of each of its sections ("By model: claude-opus 62%, 4 models"), so the
 * page is still useful with every section shut. Pure and total: a share of nothing is "Nothing in this period", never 0%, and a
 * figure the sessions did not carry says so.
 */
import {
  formatMetric,
  metricReading,
  type OverviewMetric,
  figureSign,
  type OverviewRow,
  type OverviewSplit,
  type OverviewTopSession,
  type OverviewTotals,
  overviewGroups,
  rankTopSessions,
  TOP_SESSION_ORDERS,
  type TopSessionOrder,
  topSessionValue,
} from './analytics-overview.ts';

export const METRIC_LABELS: Readonly<Record<OverviewMetric, string>> = {
  cost: 'Cost',
  tokens: 'Tokens',
  turns: 'Turns',
  active: 'Active time',
};

export const METRIC_TITLES: Readonly<Record<OverviewMetric, string>> = {
  cost: 'Equivalent API cost',
  tokens: 'Tokens',
  turns: 'Turns',
  active: 'Active time',
};

/** What a session with no figure for the metric is called. */
export const UNKNOWN_WORDS: Readonly<Record<OverviewMetric, string>> = {
  cost: 'without a list price',
  tokens: 'not counted',
  turns: 'not counted',
  active: 'not timed',
};

export const SPLIT_TITLES: Readonly<Record<OverviewSplit, string>> = {
  model: 'By model',
  runtime: 'By runtime',
  machine: 'By machine',
  project: 'By project',
  purpose: 'By purpose',
};

const SPLIT_NOUN: Readonly<Record<OverviewSplit, readonly [string, string]>> = {
  model: ['model', 'models'],
  runtime: ['runtime', 'runtimes'],
  machine: ['machine', 'machines'],
  project: ['project', 'projects'],
  purpose: ['purpose', 'purposes'],
};

/** The closed line of "Over time": the whole period's figure of the chosen measure, and what is unknown in it. */
export function overTimeSummary(totals: OverviewTotals, metric: OverviewMetric, days: number): string {
  const reading = metricReading(totals, metric);
  // Every session lacks the figure: there is no total, and $0.00 would say the opposite of what is known.
  if (totals.sessions > 0 && reading.unknown >= totals.sessions)
    return `${METRIC_TITLES[metric]} not known: all ${String(totals.sessions)} ${totals.sessions === 1 ? 'session is' : 'sessions are'} ${UNKNOWN_WORDS[metric]}`;
  const unknown = reading.unknown > 0 ? `, ${String(reading.unknown)} ${UNKNOWN_WORDS[metric]}` : '';
  return `${METRIC_TITLES[metric]} ${figureSign(totals, metric)}${formatMetric(metric, reading.value)} in ${String(days)} days${unknown}`;
}

/** The closed line of a split: the largest part and its share, and how many parts there are. */
export function splitSummary(rows: readonly OverviewRow[], split: OverviewSplit, metric: OverviewMetric): string {
  const groups = overviewGroups(rows, split, metric).map(group => ({
    key: group.key,
    value: metricReading(group.totals, metric).value,
    unknown: metricReading(group.totals, metric).unknown,
    sessions: group.totals.sessions,
  }));
  const total = groups.reduce((sum, group) => sum + group.value, 0);
  const top = groups[0];
  if (top === undefined) return 'Nothing in this period.';
  if (!(total > 0)) {
    // There are sessions, just none with a figure: say that, not that the period is empty.
    const sessions = groups.reduce((sum, group) => sum + group.sessions, 0);
    const lacking = groups.reduce((sum, group) => sum + group.unknown, 0);
    const count = `${String(sessions)} ${sessions === 1 ? 'session' : 'sessions'}`;
    return lacking >= sessions
      ? `${count}, all ${UNKNOWN_WORDS[metric]}`
      : `${count}, no ${METRIC_LABELS[metric].toLowerCase()}`;
  }
  const [one, many] = SPLIT_NOUN[split];
  return `${top.key} ${String(Math.round((top.value / total) * 100))}% of ${METRIC_LABELS[metric].toLowerCase()} · ${String(groups.length)} ${groups.length === 1 ? one : many}`;
}

/** The closed line of "Commands": it takes a read of its own, so a closed section has nothing to say but how to get it. */
export const COMMANDS_CLOSED_LINE = 'Open it to read what running things cost.';

/** The closed line of "Side by side". */
export const SIDE_BY_SIDE_CLOSED_LINE = 'The splits above, drawn next to each other.';

/** The closed line of "Top sessions": how many, and the first by tokens. */
export function topSessionsSummary(sessions: readonly OverviewTopSession[]): string {
  if (sessions.length === 0) return 'No sessions in this period.';
  const order: TopSessionOrder = TOP_SESSION_ORDERS[0];
  const first = rankTopSessions(sessions, order)[0];
  const value = first === undefined ? null : topSessionValue(first, order);
  // A top session is a whole tree (the lead and its sub-ferrets), not one session of the figure strip above.
  const count = `${String(sessions.length)} ${sessions.length === 1 ? 'session' : 'sessions'} with their sub-ferrets`;
  return first === undefined || value === null ? count : `${count}, the most tokens: ${first.label ?? first.id}`;
}
