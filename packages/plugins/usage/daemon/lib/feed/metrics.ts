import type { UsageAccountView } from '../../../contract/index.ts';

/** One feed row: `ok` says the last read of this login succeeded. */
export type FeedRow = UsageAccountView & { readonly ok?: boolean };

const PREFIX = 'ferretry';

// The surface a host's metrics agent scrapes: a contract with something outside this repository.
const escapeLabel = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
const labelsOf = (row: FeedRow): string =>
  `agent="${escapeLabel(row.agent)}",provider="${escapeLabel(row.provider ?? '')}"`;
const flag = (value: boolean | undefined): number | undefined => (value === undefined ? undefined : Number(value));
/** Windowed readings only mean something when the read succeeded; a failed one publishes nothing, not an invented zero. */
const whenRead = (row: FeedRow, value: number | undefined): number | undefined => (row.ok === true ? value : undefined);
/** Reset instants are epoch milliseconds on the wire and epoch seconds in Prometheus. */
const seconds = (value: number | undefined): number | undefined =>
  value === undefined ? undefined : Math.round(value / 1_000);

const family = (name: string, help: string, samples: readonly string[]): readonly string[] => [
  `# HELP ${PREFIX}_${name} ${help}`,
  `# TYPE ${PREFIX}_${name} gauge`,
  ...samples,
];

const PER_ROW: readonly (readonly [string, string, (row: FeedRow) => number | undefined])[] = [
  [
    'account_usage_based',
    'Whether the account is a usage-windowed subscription (1) or not (0).',
    row => flag(row.usageBased),
  ],
  [
    'account_usage_ok',
    'Whether the last usage probe for this account succeeded (1) or failed (0).',
    row => flag(row.ok),
  ],
  [
    'account_auth_ok',
    'Whether the account holds valid credentials (1) or not (0). Absent when undeterminable.',
    row => flag(row.authOk),
  ],
  ['account_at_limit', 'Whether the account is exhausted in either window (1) or not (0).', row => flag(row.atLimit)],
  [
    'account_available',
    'Whether the account is currently usable (1) or not (0).',
    row => (row.availability === undefined ? undefined : Number(row.availability === 'available')),
  ],
  [
    'account_usage_5h_percent',
    'Utilization of the five-hour window (0-100).',
    row => whenRead(row, row.fiveHourPercent),
  ],
  [
    'account_usage_weekly_percent',
    'Utilization of the weekly window (0-100).',
    row => whenRead(row, row.weeklyPercent),
  ],
  [
    'account_usage_5h_reset_seconds',
    'Unix time at which the five-hour window resets.',
    row => seconds(whenRead(row, row.fiveHourResetAt)),
  ],
  [
    'account_usage_weekly_reset_seconds',
    'Unix time at which the weekly window resets.',
    row => seconds(whenRead(row, row.weeklyResetAt)),
  ],
  [
    'account_retry_at_seconds',
    'Unix time after which an unavailable account may be retried.',
    row => seconds(whenRead(row, row.retryAt)),
  ],
];

/**
 * The whole `/metrics` document. With no snapshot yet the families still appear, empty, with an age of -1: a scraper that
 * sees a metric vanish reports a gap, a documented -1 is something it can alert on. Prometheus rejects a whole scrape that
 * repeats a series, so a second row with the same labels is dropped.
 */
export function renderMetrics(
  snapshot: { readonly at: number; readonly rows: readonly FeedRow[] } | undefined,
  nowMs: number,
): string {
  const seen = new Set<string>();
  const rows = (snapshot?.rows ?? []).filter(row => {
    const labels = labelsOf(row);
    if (seen.has(labels)) return false;
    seen.add(labels);
    return true;
  });
  const lines = [
    ...family('usage_feed_ready', 'Whether the usage feed has ever completed a collection (1) or not (0).', [
      `${PREFIX}_usage_feed_ready ${snapshot === undefined ? 0 : 1}`,
    ]),
    ...family('usage_snapshot_age_seconds', 'Seconds since the usage feed last completed a collection (-1 = never).', [
      `${PREFIX}_usage_snapshot_age_seconds ${snapshot === undefined ? -1 : Math.max(0, Math.round((nowMs - snapshot.at) / 1_000))}`,
    ]),
    ...family('accounts_total', 'Accounts in the most recent usage snapshot.', [
      `${PREFIX}_accounts_total ${rows.length}`,
    ]),
    ...PER_ROW.flatMap(([name, help, value]) =>
      family(
        name,
        help,
        rows.flatMap(row => {
          const sample = value(row);
          return sample === undefined ? [] : [`${PREFIX}_${name}{${labelsOf(row)}} ${sample}`];
        }),
      ),
    ),
  ];
  return `${lines.join('\n')}\n`;
}
