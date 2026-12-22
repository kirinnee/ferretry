import { policyRef, type Word } from '@ferretry/kernel/contract';
import { z } from 'zod';

export {
  NonEmptyStringSchema,
  NonNegativeFiniteSchema,
  NonNegativeIntegerSchema,
  PositiveIntegerSchema,
} from '@ferretry/std';
export {
  type LoginBudget,
  type LoginBudgetLevel,
  type LoginBudgetPeriodView,
  type LoginId,
  LoginIdSchema,
  type LoginList,
  type LoginUsage,
  type LoginUsageWindow,
  type LoginView,
  type ProviderPresetCatalog,
  type ProviderQuotaBalance,
  type ProviderQuotaReading,
  ProviderQuotaReadingSchema,
  type ProviderQuotaSource,
  type ProviderQuotaSpend,
  type ProviderQuotaWindow,
  ProviderQuotaWindowSchema,
} from '@ferretry/plugin-logins/contract';

/** Unlike std's `InstantSchema` it keeps the offset: an index row stores the instant it was ingested with. */
export const InstantSchema = z.iso.datetime({ offset: true });

export const PRICING_CHANGED_AUDIT = policyRef('audit', 'usage.pricing-changed');
export const PRICING_SYNCED_AUDIT = policyRef('audit', 'usage.pricing-synced');
/** A profile samples the daemon's counters for seconds: it changes nothing but costs CPU, so it is recorded. */
export const PROFILE_STARTED_AUDIT = policyRef('audit', 'usage.profile-started');

export const USAGE_WORDS: readonly Word[] = [
  { word: 'spend', means: 'money or tokens a login used', insteadOf: ['cost'] },
  { word: 'budget', means: "your cap on a login's spend" },
  { word: 'pause', means: "Ferretry stopping a login's ferrets at a budget", insteadOf: ['hold (for this)'] },
  { word: 'insight', means: 'a chart over spend and time', insteadOf: ['analytics'] },
];

/** Who may read which ferret's numbers: the owner and a person read any; a ferret only its own lineage (the `mayTouch` rule). The caller is what Gate admitted, never a header. */
export type MayTouch = (caller: string, ferret: string) => boolean;
export const ferretReach =
  (caller: string | undefined, mayTouch: MayTouch): ((ferret: string) => boolean) =>
  ferret =>
    caller === undefined || mayTouch(caller, ferret);
