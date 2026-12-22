import { LoginIdSchema, LoginUsageSchema } from '@ferretry/plugin-logins/contract';
import { z } from 'zod';
import { InstantSchema } from './common.ts';

/** The Usage job's cadence; Warden only supplies which logins are busy. */
export const BUSY_USAGE_READ_MS = 15_000;
export const IDLE_USAGE_READ_MS = 60 * 60_000;

export interface UsageReadingsRequest {
  readonly logins: readonly string[];
  readonly busy: readonly string[];
}

export const UsageReadingsRequestSchema = z.strictObject({
  logins: z.array(LoginIdSchema).max(256),
  busy: z.array(LoginIdSchema).max(256),
});

/** Only provider endpoint measurements supply freshAt; cached-native readings never do. */
export const UsageLoginReadingSchema = z.strictObject({
  login: LoginIdSchema,
  reading: LoginUsageSchema.optional(),
  freshAt: InstantSchema.optional(),
  source: z.enum(['provider', 'cached-native']),
});
export type UsageLoginReading = z.infer<typeof UsageLoginReadingSchema>;
