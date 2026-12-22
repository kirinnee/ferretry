/**
 * THE ANALYTICS TABLE'S SQL, shared by every connection that writes it.
 *
 * Its own module.
 */
import type { SqliteHandle } from '@ferretry/kernel/contract';
import type { CommandCostEntry } from '../../lib/analytics/command-costs.ts';
import type { AnalyticsStoredSession } from '../../lib/analytics/store.ts';
import type { AnalyticsStoreWrites } from '../../lib/analytics/store-writes.ts';

export const COLUMNS = [
  'id',
  'agent',
  'model',
  'context_window',
  'harness',
  'mode',
  'status',
  'label',
  'cwd',
  'parent',
  'tree',
  'day',
  'week',
  'created_at',
  'finished_at',
  'pricing_model',
  'equivalent_api_cost_usd_micros',
  'tokens',
  'input_tokens',
  'output_tokens',
  'cached_input_tokens',
  'cache_write_input_tokens',
  'cache_write_5m_input_tokens',
  'cache_write_1h_input_tokens',
  'reasoning_tokens',
  'turns',
  'duration_ms',
  'active_duration_ms',
  'time_to_first_output_ms',
  'context_end_percent',
  'stalled',
  'failed',
  'completed',
  'usage_refusal',
  'pricing_kind',
  'pricing_reason',
  'pricing_identity_raw',
  'pricing_identity_model_id',
  'pricing_identity_variant',
  'pricing_identity_context_window',
  'pricing_identity_revision',
  'pricing_key',
  'pricing_provider',
  'pricing_currency',
  'pricing_rate_unit',
  'pricing_source_kind',
  'pricing_source_provider',
  'pricing_source_url',
  'pricing_last_synced_at',
  'pricing_verified_at',
  'pricing_valid_from',
  'pricing_valid_through',
  'rate_input',
  'rate_cached_read',
  'rate_cache_write',
  'rate_cache_write_5m',
  'rate_cache_write_1h',
  'rate_reasoning',
  'rate_output',
  'signature',
  'ingested_at',
  'purpose',
] as const;

function values(session: AnalyticsStoredSession): readonly (string | number | null)[] {
  const { raw, pricing } = session;
  const priced = pricing?.kind === 'priced' ? pricing : null;
  const rates = priced?.rate.ratesUsdMicrosPerMillion;
  const source = priced?.rate.source;
  return [
    raw.id,
    raw.agent,
    raw.model,
    raw.contextWindow,
    raw.harness,
    raw.mode,
    raw.status,
    raw.label,
    raw.cwd,
    raw.parent,
    raw.tree ?? null,
    raw.day,
    raw.week,
    raw.createdAt,
    session.finishedAt,
    raw.pricingModel,
    raw.equivalentApiCostUsdMicros,
    raw.tokens,
    raw.inputTokens,
    raw.outputTokens,
    raw.cachedInputTokens,
    raw.cacheWriteInputTokens,
    raw.cacheWrite5mInputTokens,
    raw.cacheWrite1hInputTokens,
    raw.reasoningTokens ?? null,
    raw.turns,
    raw.durationMs,
    raw.activeDurationMs,
    raw.timeToFirstOutputMs,
    raw.contextEndPercent,
    Number(raw.stalled),
    Number(raw.failed),
    Number(raw.completed),
    session.usageRefusal,
    pricing?.kind ?? null,
    pricing?.kind === 'unpriced' ? pricing.reason : null,
    pricing?.identity?.raw ?? null,
    pricing?.identity?.modelId ?? null,
    pricing?.identity?.variant ?? null,
    pricing?.identity?.contextWindow ?? null,
    pricing?.identity?.revision ?? null,
    priced?.rate.pricingKey ?? null,
    priced?.rate.provider ?? null,
    priced?.rate.currency ?? null,
    priced?.rate.rateUnit ?? null,
    source?.kind ?? null,
    source?.kind === 'provider_sync' ? source.provider : source?.kind === 'model_catalog' ? source.catalog : null,
    source?.kind === 'provider_sync' || source?.kind === 'model_catalog' ? source.sourceUrl : null,
    priced?.rate.lastSyncedAt ?? null,
    priced?.rate.verifiedAt ?? null,
    priced?.rate.validFrom ?? null,
    priced?.rate.validThrough ?? null,
    rates?.input ?? null,
    rates?.cachedRead ?? null,
    rates?.cacheWrite ?? null,
    rates?.cacheWrite5m ?? null,
    rates?.cacheWrite1h ?? null,
    rates?.reasoning ?? null,
    rates?.output ?? null,
    session.signature,
    session.ingestedAt,
    raw.purpose ?? null,
  ];
}

const UPSERT_SQL = `INSERT INTO analytics_sessions (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')})
   ON CONFLICT(id) DO UPDATE SET ${COLUMNS.filter(column => column !== 'id')
     .map(column => `${column} = excluded.${column}`)
     .join(', ')}`;

/**
 * One batch of writes as ONE transaction: a partially written pass would report a fleet nobody ran, and a
 * batch the file half-took could not be applied again. Empties the table when asked, then forgets, then
 * writes — the order {@link AnalyticsStoreWrites} defines.
 */
export function applyAnalyticsWrites(database: SqliteHandle, writes: AnalyticsStoreWrites): void {
  database.transaction(() => {
    if (writes.drop) {
      database.run('DELETE FROM analytics_sessions');
      database.run('DELETE FROM analytics_command_groups');
      database.run('DELETE FROM analytics_command_sessions');
    }
    for (const id of writes.forgets) {
      database.run('DELETE FROM analytics_sessions WHERE id = ?', [id]);
      forgetCommandCosts(database, id);
    }
    for (const row of writes.upserts) {
      // A session that ended AGAIN (a revive, then a stop) has a transcript its stored commands were not read from.
      for (const table of COMMAND_TABLES)
        database.run(
          `DELETE FROM ${table} WHERE session_id = ? AND session_id IN (
             SELECT session_id FROM analytics_command_sessions WHERE session_id = ? AND finished_at <> ?)`,
          [row.raw.id, row.raw.id, row.finishedAt],
        );
      database.run(UPSERT_SQL, values(row));
    }
  });
}

/**
 * The tables that hold what each session's commands cost: ADDITIVE, so the index version did not move and no session was read
 * again for them. Everything in them belongs to a session of `analytics_sessions` and goes with it. The groups come first, because
 * deleting by the session row would leave the groups with nothing to find them by.
 */
export const COMMAND_TABLES = ['analytics_command_groups', 'analytics_command_sessions'] as const;

function forgetCommandCosts(database: SqliteHandle, session: string): void {
  for (const table of COMMAND_TABLES) database.run(`DELETE FROM ${table} WHERE session_id = ?`, [session]);
}

const SESSION_SQL = `INSERT INTO analytics_command_sessions
  (session_id, finished_at, state, read_at, input_usd_micros, other_input_usd_micros, partial_why, rules_version,
   priced_with, unpriced)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const GROUP_SQL = `INSERT INTO analytics_command_groups
  (session_id, grp, runs, failed, total_ms, slowest_ms, end_unknown, output_tokens, usd_first, usd_carried, unpriced_requests, why)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** One batch of read sessions as ONE transaction; each named session's earlier answer is replaced whole. */
export function applyCommandCostWrites(database: SqliteHandle, entries: readonly CommandCostEntry[]): void {
  database.transaction(() => {
    for (const entry of entries) {
      // Kept only for the session AS IT IS: a read that began before the session ended again, or before it was forgotten,
      // lands here after the row moved on, and its answer belongs to a transcript that is no longer the session's.
      const current = database.query<{ id: string }>(
        'SELECT id FROM analytics_sessions WHERE id = ? AND finished_at = ? LIMIT 1',
        [entry.session, entry.finishedAt],
      );
      if (current.length === 0) continue;
      forgetCommandCosts(database, entry.session);
      const { cost } = entry;
      database.run(SESSION_SQL, [
        entry.session,
        entry.finishedAt,
        cost === undefined ? 'unread' : 'counted',
        entry.readAt,
        cost?.inputUsdMicros ?? 0,
        cost?.otherInputUsdMicros ?? 0,
        cost?.partial?.why ?? null,
        entry.rulesVersion,
        entry.pricedWith,
        Number(cost !== undefined && (cost.rows.some(row => row.unpricedRequests > 0) || cost.partial !== null)),
      ]);
      for (const row of cost?.rows ?? [])
        database.run(GROUP_SQL, [
          entry.session,
          row.group,
          row.runs,
          row.failed,
          row.totalMs,
          row.slowestMs,
          row.endUnknown,
          row.outputTokens.tokens,
          row.usdFirst,
          row.usdCarried,
          row.unpricedRequests,
          row.why ?? null,
        ]);
    }
  });
}
