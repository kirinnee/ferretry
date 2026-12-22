import type { SqliteHandle } from '@ferretry/kernel/contract';
import { normalizeAnalyticsTokens } from '../../contract/index.ts';
import type { AnalyticsRawSession } from '../../contract/index.ts';
import type { InsightsTable, StoredRow } from '../lib/insights/index.ts';

const SCHEMA_VERSION = 5;
/** Rows an older build wrote carry this until their transcript is read again (see `carryVersion4`). */
const CARRIED = 'carried-from-4:';

/** The table, in the order it was first built: an index with any other shape is dropped and read again. */
const COLUMNS = {
  id: 'TEXT PRIMARY KEY',
  agent: 'TEXT',
  model: 'TEXT',
  context_window: 'INTEGER',
  harness: 'TEXT',
  mode: 'TEXT',
  status: 'TEXT',
  label: 'TEXT',
  cwd: 'TEXT',
  parent: 'TEXT',
  tree: 'TEXT',
  day: 'TEXT',
  week: 'TEXT',
  created_at: 'TEXT',
  finished_at: 'TEXT NOT NULL',
  pricing_model: 'TEXT',
  equivalent_api_cost_usd_micros: 'INTEGER',
  tokens: 'INTEGER',
  input_tokens: 'INTEGER',
  output_tokens: 'INTEGER',
  cached_input_tokens: 'INTEGER',
  cache_write_input_tokens: 'INTEGER',
  cache_write_5m_input_tokens: 'INTEGER',
  cache_write_1h_input_tokens: 'INTEGER',
  reasoning_tokens: 'INTEGER',
  turns: 'INTEGER',
  duration_ms: 'INTEGER',
  active_duration_ms: 'INTEGER',
  time_to_first_output_ms: 'INTEGER',
  context_end_percent: 'REAL',
  stalled: 'INTEGER NOT NULL CHECK (stalled IN (0, 1))',
  failed: 'INTEGER NOT NULL CHECK (failed IN (0, 1))',
  completed: 'INTEGER NOT NULL CHECK (completed IN (0, 1))',
  usage_refusal: 'TEXT',
  pricing_kind: 'TEXT',
  pricing_reason: 'TEXT',
  pricing_identity_raw: 'TEXT',
  pricing_identity_model_id: 'TEXT',
  pricing_identity_variant: 'TEXT',
  pricing_identity_context_window: 'INTEGER',
  pricing_identity_revision: 'TEXT',
  pricing_key: 'TEXT',
  pricing_provider: 'TEXT',
  pricing_currency: 'TEXT',
  pricing_rate_unit: 'TEXT',
  pricing_source_kind: 'TEXT',
  pricing_source_provider: 'TEXT',
  pricing_source_url: 'TEXT',
  pricing_last_synced_at: 'TEXT',
  pricing_verified_at: 'TEXT',
  pricing_valid_from: 'TEXT',
  pricing_valid_through: 'TEXT',
  rate_input: 'INTEGER',
  rate_cached_read: 'INTEGER',
  rate_cache_write: 'INTEGER',
  rate_cache_write_5m: 'INTEGER',
  rate_cache_write_1h: 'INTEGER',
  rate_reasoning: 'INTEGER',
  rate_output: 'INTEGER',
  signature: 'TEXT NOT NULL',
  ingested_at: 'TEXT NOT NULL',
  // Last: an index written before it existed gains it at the end.
  purpose: 'TEXT',
} as const;
type Cell = string | number | null;

const NAMES = Object.keys(COLUMNS);
const UPSERT = `INSERT INTO analytics_sessions (${NAMES.join(', ')}) VALUES (${NAMES.map(() => '?').join(', ')})
  ON CONFLICT(id) DO UPDATE SET ${NAMES.map(name => `${name} = excluded.${name}`).join(', ')}`;

/** `cacheWrite5mInputTokens` is the column `cache_write_5m_input_tokens`. */
const columnOf = (field: string): string => field.replaceAll(/[A-Z]|\d+/gu, part => `_${part.toLowerCase()}`);
const RAW_FIELDS = {
  text: ['id', 'agent', 'model', 'harness', 'mode', 'status', 'label', 'cwd', 'parent', 'tree', 'purpose'],
  dates: ['day', 'week', 'createdAt', 'pricingModel'],
  numbers: [
    'contextWindow',
    'equivalentApiCostUsdMicros',
    'tokens',
    'inputTokens',
    'outputTokens',
    'cachedInputTokens',
    'cacheWriteInputTokens',
    'cacheWrite5mInputTokens',
    'cacheWrite1hInputTokens',
    'reasoningTokens',
    'turns',
    'durationMs',
    'activeDurationMs',
    'timeToFirstOutputMs',
    'contextEndPercent',
  ],
  flags: ['stalled', 'failed', 'completed'],
} as const satisfies Record<string, readonly (keyof AnalyticsRawSession)[]>;
const PLAIN = [...RAW_FIELDS.text, ...RAW_FIELDS.dates, ...RAW_FIELDS.numbers];

function rawOf(row: Readonly<Record<string, Cell>>): AnalyticsRawSession {
  const gap = row['usage_refusal'] ?? (row['pricing_kind'] === 'unpriced' ? row['pricing_reason'] : null) ?? 'unknown';
  return {
    ...Object.fromEntries(PLAIN.map(field => [field, row[columnOf(field)]])),
    ...Object.fromEntries(RAW_FIELDS.flags.map(field => [field, row[field] !== 0])),
    machine: null,
    costGap: row['equivalent_api_cost_usd_micros'] === null ? gap : null,
  } as AnalyticsRawSession;
}

const cellsOf = ({ raw, finishedAt, usageRefusal, pricing, signature, ingestedAt }: StoredRow) => ({
  ...Object.fromEntries(PLAIN.map(field => [columnOf(field), raw[field] ?? null])),
  ...Object.fromEntries(RAW_FIELDS.flags.map(field => [field, Number(raw[field])])),
  ...pricing,
  finished_at: finishedAt,
  usage_refusal: usageRefusal,
  signature,
  ingested_at: ingestedAt,
});

/** The kernel owns `user_version`, so the index keeps its own; a file older than that habit still says it there. */
function versionOf(database: SqliteHandle): number {
  if (database.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'analytics_metadata'").length === 0)
    return database.query<{ user_version: number }>('PRAGMA user_version')[0]?.user_version ?? 0;
  const [found] = database.query<{ schema_version: number }>('SELECT schema_version FROM analytics_metadata');
  return found?.schema_version ?? 0;
}

function setVersion(database: SqliteHandle): void {
  database.run(
    'CREATE TABLE IF NOT EXISTS analytics_metadata (id INTEGER PRIMARY KEY CHECK (id = 1), schema_version INTEGER NOT NULL)',
  );
  database.run(
    'INSERT INTO analytics_metadata VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET schema_version = excluded.schema_version',
    [SCHEMA_VERSION],
  );
}

const tablesOf = (database: SqliteHandle): readonly string[] =>
  database
    .query<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'analytics_metadata'",
    )
    .map(table => table.name);

/** Whether the file holds exactly this table, perhaps from before `purpose`, which is then added. */
function hasOurShape(database: SqliteHandle): boolean {
  if (tablesOf(database).join() !== 'analytics_sessions') return false;
  const found = database
    .query<{ name: string }>('PRAGMA table_info(analytics_sessions)')
    .map(column => column.name)
    .join();
  if (found === NAMES.join()) return true;
  if (found !== NAMES.slice(0, -1).join()) return false;
  database.run('ALTER TABLE analytics_sessions ADD COLUMN purpose TEXT');
  return true;
}

/**
 * Version 4 counted `inputTokens` differently per harness. Its rows are kept, corrected where the harness says how it
 * counted: the transcript behind one may be gone, and then this row is the only record of what the session cost.
 */
function carryVersion4(database: SqliteHandle): void {
  type Counts = Pick<
    Record<keyof typeof COLUMNS, number | null>,
    'tokens' | 'input_tokens' | 'output_tokens' | 'cached_input_tokens' | 'cache_write_input_tokens'
  > & { readonly id: string; readonly harness: string | null };
  const rows = database.query<Counts>(
    `SELECT id, harness, tokens, input_tokens, output_tokens, cached_input_tokens, cache_write_input_tokens
       FROM analytics_sessions`,
  );
  for (const row of rows) {
    const counts = normalizeAnalyticsTokens(
      {
        harness: row.harness,
        tokens: row.tokens,
        inputTokens: row.input_tokens,
        outputTokens: row.output_tokens,
        cachedInputTokens: row.cached_input_tokens,
        cacheWriteInputTokens: row.cache_write_input_tokens,
      },
      4,
    );
    database.run(
      'UPDATE analytics_sessions SET input_tokens = ?, tokens = ?, signature = ? || signature WHERE id = ?',
      [counts.inputTokens, counts.tokens, CARRIED, row.id],
    );
  }
}

function prepare(database: SqliteHandle): void {
  const version = versionOf(database);
  const usable = (version === SCHEMA_VERSION || version === 4) && hasOurShape(database);
  if (!usable) for (const table of tablesOf(database)) database.run(`DROP TABLE "${table.replaceAll('"', '""')}"`);
  if (usable && version === 4) carryVersion4(database);
  database.run(`CREATE TABLE IF NOT EXISTS analytics_sessions (
    ${Object.entries(COLUMNS)
      .map(([name, type]) => `${name} ${type}`)
      .join(',\n    ')},
    CHECK ((usage_refusal IS NULL) OR (tokens IS NULL))
  )`);
  database.run(`CREATE INDEX IF NOT EXISTS analytics_sessions_recency_idx
    ON analytics_sessions(COALESCE(created_at, finished_at) DESC, id ASC)`);
  setVersion(database);
}

/** The insights index on disk: one row per ended session. */
export function insightsTable(database: SqliteHandle): InsightsTable {
  // One transaction, so a daemon that dies half way through finds the old version and corrects each row once.
  database.transaction(() => prepare(database));
  const pricingColumns = NAMES.filter(name => name.startsWith('pricing_') || name.startsWith('rate_')).join(', ');
  return {
    known: () =>
      new Map(
        database
          .query<{ id: string; signature: string; usage_refusal: string | null }>(
            'SELECT id, signature, usage_refusal FROM analytics_sessions',
          )
          .map(row => [
            row.id,
            {
              signature: row.signature,
              hasUsage: row.usage_refusal === null,
              carried: row.signature.startsWith(CARRIED),
            },
          ]),
      ),
    rows: () =>
      database
        .query<Record<string, Cell>>(
          'SELECT * FROM analytics_sessions ORDER BY COALESCE(created_at, finished_at) DESC, id ASC',
        )
        .map(row => ({ raw: rawOf(row), finishedAt: row['finished_at'] as string })),
    status: () => {
      const [found] = database.query<{ sessions: number; priced: number; refused: number; latest: string | null }>(
        `SELECT COUNT(*) AS sessions, COUNT(tokens) AS priced, COUNT(usage_refusal) AS refused,
                MAX(ingested_at) AS latest FROM analytics_sessions`,
      );
      return {
        schemaVersion: SCHEMA_VERSION,
        sessions: found?.sessions ?? 0,
        tokenSessions: found?.priced ?? 0,
        refused: found?.refused ?? 0,
        lastIngestedAt: found?.latest ?? null,
      };
    },
    price: id => {
      const [row] = database.query<Record<string, Cell>>(
        `SELECT equivalent_api_cost_usd_micros AS micros, ${pricingColumns} FROM analytics_sessions WHERE id = ?`,
        [id],
      );
      if (row === undefined || typeof row['micros'] !== 'number') return undefined;
      const { micros, ...pricing } = row;
      return { micros, model: pricing['pricing_model'] as string | null, pricing };
    },
    save: (rows, forget) =>
      database.transaction(() => {
        for (const id of forget) database.run('DELETE FROM analytics_sessions WHERE id = ?', [id]);
        for (const row of rows) {
          const cells: Readonly<Record<string, Cell>> = cellsOf(row);
          database.run(
            UPSERT,
            NAMES.map(name => cells[name] ?? null),
          );
        }
      }),
  };
}
