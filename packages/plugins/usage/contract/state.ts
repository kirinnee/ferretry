import { CompactionRecordSchema } from '@ferretry/core-ferrets/contract';
import { defineState } from '@ferretry/kernel/contract';
import { ProviderQuotaReadingSchema } from '@ferretry/plugin-logins/contract';
import { z } from 'zod';
import { widenPricing } from './pricing.upgrade.ts';
import { AnalyticsPricingCatalogSchema, ConfiguredAnalyticsPricingSourcesSchema } from './analytics-pricing.ts';
import { TimeZoneSchema } from './budget.ts';
import { InstantSchema } from './common.ts';
import { PausesFileSchema, PauseToldFileSchema } from './pause.ts';

/**
 * The files under `state/usage/` (§9.2). Every JSON document starts at format 1. A damaged file fails the plugin closed
 * (`store_damaged`), except the analytics index (a cache: dropped and rebuilt from the ferrets' own records) and the
 * compaction history (an optional estimate: reads as empty, the plugin carries on).
 */

/** The pauses in force. A damaged file would read as "nothing paused" and spend past a cap, so it is never narrowed. */
export const PAUSES_STATE = defineState({
  name: 'pauses',
  path: 'pauses.json',
  store: 'json',
  format: 1,
  schema: PausesFileSchema,
});
export const PAUSE_TOLD_STATE = defineState({
  name: 'pause-told',
  path: 'pause-told.json',
  store: 'json',
  format: 1,
  schema: PauseToldFileSchema,
});

/**
 * How long this daemon's compactions have taken (F-0130), so the live readout's "usually ~Ns" is a measured number that
 * survives a restart. Ferrets asks for it through `ferrets.compaction-history`; Usage owns the file (RULING #27, Q6).
 * Losing it costs only precision, so the kernel's NARROWER damage policy applies: a damaged file reads as no history
 * (typical durations) and Usage, its hooks and its jobs carry on. The file is never written over while it is damaged
 * (the kernel's preservation rule): entries recorded meanwhile are not kept, and recording resumes by itself once the
 * file is repaired or removed.
 */
export const CompactionHistoryFileSchema = z.strictObject({ entries: z.array(CompactionRecordSchema) });
/** Entries kept in the file: enough for a stable median, few enough that it stays one screenful. */
export const KEPT_COMPACTION_ENTRIES = 50;
export const COMPACTION_HISTORY_STATE = defineState({
  name: 'compaction-history',
  path: 'compaction-history.json',
  store: 'json',
  format: 1,
  schema: CompactionHistoryFileSchema,
  onDamaged: { narrower: 'reads as no compaction history, so estimates fall back to the typical duration' },
});

/** The owner's rate catalog and the sources it may sync from (today's `analyticsPricing` key of `config/daemon.json`). */
export const PricingFileSchema = z.strictObject({
  catalog: AnalyticsPricingCatalogSchema,
  sources: ConfiguredAnalyticsPricingSourcesSchema,
});
export type PricingFile = z.infer<typeof PricingFileSchema>;
export const PRICING_STATE = defineState({
  name: 'pricing',
  path: 'pricing.json',
  store: 'json',
  format: 2,
  // Format 1 had no `conflict` mark and three fewer makers: both are optional or wider now, so the step passes the body on (docs/upgrade-step.md).
  upgrade: { from: 1, run: widenPricing },
  schema: PricingFileSchema,
});

/** The last provider quota read for a login: shown at once on the next open, read again only when somebody watches. */
export const QuotaFileSchema = z.strictObject({ readAt: InstantSchema, reading: ProviderQuotaReadingSchema });
export type QuotaFile = z.infer<typeof QuotaFileSchema>;
export const QUOTAS_STATE = defineState({
  name: 'quotas',
  path: 'quotas/*.json',
  store: 'json',
  format: 1,
  schema: QuotaFileSchema,
});

/**
 * Stable SQLite container format 4 accepts the files production already wrote. The adapter's analytics_metadata
 * table owns the independently changing derivation version; it never changes the kernel's PRAGMA user_version.
 */
export const INSIGHTS_STATE = defineState({
  name: 'analytics',
  path: 'analytics.sqlite',
  store: 'sqlite-cache',
  format: 4,
});

/** What an owner device reports about itself: only its IANA zone, never a setting. */
export const DeviceTimeZoneSchema = z.strictObject({ timeZone: TimeZoneSchema });
/**
 * The zone of the owner device last in use (`state/usage/reminder-zone.json`). A reported FACT that only moves a
 * reminder's clock, so it lives in runtime state and never in `config/usage.yaml`: a report cannot touch a budget key, a
 * held edit or a broken owner edit. A damaged file is never written over and fails closed: no zone (reminders stay quiet) until a device reports in the running daemon; a missing file (fresh install) answers the host's zone.
 */
export const REMINDER_ZONE_STATE = defineState({
  name: 'reminder-zone',
  path: 'reminder-zone.json',
  store: 'json',
  format: 1,
  maxBytes: 1024,
  schema: DeviceTimeZoneSchema,
  onDamaged: { narrower: 'reads as no zone, so reminders stay quiet until a device reports again' },
});
