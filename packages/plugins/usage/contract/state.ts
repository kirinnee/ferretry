/** `state/usage/` (§9.2), each JSON document at format 1. A damaged file fails the plugin closed (`store_damaged`), except the analytics index (a rebuilt cache) and the compaction history (an optional estimate). */
import { CompactionRecordSchema } from '@ferretry/core-ferrets/contract';
import { defineState } from '@ferretry/kernel/contract';
import { ProviderQuotaReadingSchema } from '@ferretry/plugin-logins/contract';
import { z } from 'zod';
import { PausesFileSchema, PauseToldFileSchema, TimeZoneSchema } from './budget.ts';
import { InstantSchema } from './common.ts';
import { AnalyticsPricingCatalogSchema, ConfiguredAnalyticsPricingSourcesSchema } from './pricing.ts';

/** A damaged file would read as "nothing paused" and spend past a cap, so it is never narrowed. */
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

/** Compaction durations, so "usually ~Ns" survives a restart. Losing them costs only precision: a damaged file reads as no history and is never written over, so entries recorded meanwhile are lost. */
export const CompactionHistoryFileSchema = z.strictObject({ entries: z.array(CompactionRecordSchema) });
/** Enough for a stable median, few enough to stay one screenful. */
export const KEPT_COMPACTION_ENTRIES = 50;
export const COMPACTION_HISTORY_STATE = defineState({
  name: 'compaction-history',
  path: 'compaction-history.json',
  store: 'json',
  format: 1,
  schema: CompactionHistoryFileSchema,
  onDamaged: { narrower: 'reads as no compaction history, so estimates fall back to the typical duration' },
});

/** The owner's rate catalog and the sources it may sync from. */
export const PricingFileSchema = z.strictObject({
  catalog: AnalyticsPricingCatalogSchema,
  sources: ConfiguredAnalyticsPricingSourcesSchema,
});
export type PricingFile = z.infer<typeof PricingFileSchema>;
export const PRICING_STATE = defineState({
  name: 'pricing',
  path: 'pricing.json',
  store: 'json',
  format: 1,
  schema: PricingFileSchema,
});

/** The last provider quota read for a login: shown at once on the next open, read again only when somebody watches. */
const QuotaFileSchema = z.strictObject({ readAt: InstantSchema, reading: ProviderQuotaReadingSchema });
export type QuotaFile = z.infer<typeof QuotaFileSchema>;
export const QUOTAS_STATE = defineState({
  name: 'quotas',
  path: 'quotas/*.json',
  store: 'json',
  format: 1,
  schema: QuotaFileSchema,
});

/** The adapter's analytics_metadata table owns the derivation version; it never changes the kernel's PRAGMA user_version. */
export const INSIGHTS_STATE = defineState({
  name: 'analytics',
  path: 'analytics.sqlite',
  store: 'sqlite-cache',
  format: 4,
});

/** What an owner device reports about itself: only its IANA zone. */
export const DeviceTimeZoneSchema = z.strictObject({ timeZone: TimeZoneSchema });
/** A reported FACT that only moves a reminder's clock, so never in `config/usage.yaml`. Damaged: never written over, no zone (reminders stay quiet) until a device reports; missing: the host's zone. */
export const REMINDER_ZONE_STATE = defineState({
  name: 'reminder-zone',
  path: 'reminder-zone.json',
  store: 'json',
  format: 1,
  maxBytes: 1024,
  schema: DeviceTimeZoneSchema,
  onDamaged: { narrower: 'reads as no zone, so reminders stay quiet until a device reports again' },
});
