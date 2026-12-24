import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import {
  WardenActionSchema,
  WardenActionTallySchema,
  WardenBlessingViewSchema,
  WardenConfigSchema,
  WardenDayStatsSchema,
  WardenFlagSchema,
  WardenInvestigationSchema,
  WardenJevCheckSchema,
  WardenLadderStepSchema,
  WardenOpenNoticeSchema,
  WardenReviveResultsSchema,
  WardenSavingsSchema,
  WardenSelfWatchSchema,
  WardenSpendSchema,
  WardenTriageStatusSchema,
} from '../../contract/wire.ts';

/**
 * `GET /v1/warden/status` as it was before `ferretNotices` (rebuild/5.0-after at 00ab780ff0), copied field by field: what a
 * page opened before that update knows. The shapes inside it did not change with that field, so they are the contract's own.
 */
export const BaseWardenStatusViewSchema = z.looseObject({
  mcpOutdated: z.array(z.strictObject({ ferret: z.string().min(1), servers: z.array(z.string().min(1)) })).optional(),
  config: WardenConfigSchema,
  network: z.strictObject({ offline: z.boolean(), since: InstantSchema.optional() }).optional(),
  lastSweepAt: InstantSchema.optional(),
  nextSweepAt: InstantSchema.optional(),
  flags: z.array(WardenFlagSchema),
  fingerprint: z.string(),
  liveWarden: z.string().optional(),
  wardenRunning: z.boolean().optional(),
  lastSpawnAt: InstantSchema.optional(),
  lastReport: z.strictObject({ reportId: z.string().min(1), head: z.string() }).optional(),
  triage: WardenTriageStatusSchema,
  spend: WardenSpendSchema.optional(),
  savings: WardenSavingsSchema.optional(),
  investigations: z.array(WardenInvestigationSchema),
  actions: z.array(WardenActionSchema),
  blessings: z.array(WardenBlessingViewSchema),
  history: z.array(WardenDayStatsSchema).optional(),
  actionTotals: z.array(WardenActionTallySchema).optional(),
  reviveTotals: WardenReviveResultsSchema.optional(),
  ladder: z.array(WardenLadderStepSchema).optional(),
  jevChecks: z.array(WardenJevCheckSchema).optional(),
  selfWatch: WardenSelfWatchSchema.optional(),
  notices: z.array(WardenOpenNoticeSchema).optional(),
});
