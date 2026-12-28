import { z } from 'zod';

/**
 * WHAT IS LEFT ON THE MACHINE'S ANTIGRAVITY SIGN-IN, read from agy's own `usage` command (`agy usage --json`).
 *
 * agy sorts its models into GROUPS ("Gemini Models", "Claude and GPT models"); each group has its own weekly and 5-hour limit. The
 * answer keeps that shape: a group, and under it one line per window, by the window's own name. A window this build does not know
 * (a new `monthly`) is kept and shown by its own name, never dropped. Nothing here is a token, an account or an address.
 */

/** One window of one group: how much of it is LEFT (0 is none, 1 is all of it) and, when something was used, when it refills. */
export const AntigravityUsageWindowSchema = z.strictObject({
  /** agy's own word for it: `5h`, `weekly`, or one this build does not know. */
  window: z.string().min(1).max(40),
  /** agy's own name for the bucket ("Weekly Limit Remaining"), kept for a window this build does not know. */
  name: z.string().min(1).max(120),
  left: z.number().min(0).max(1),
  /** Epoch milliseconds. Missing where nothing was used (the limit has nothing to refill). */
  resetAt: z.number().int().nonnegative().optional(),
});
export type AntigravityUsageWindow = z.infer<typeof AntigravityUsageWindowSchema>;

export const AntigravityUsageGroupSchema = z.strictObject({
  name: z.string().min(1).max(120),
  windows: z.array(AntigravityUsageWindowSchema).min(1).max(12),
});

/** `GET /v1/antigravity/usage`. `unavailable` says why in one plain sentence; it is never a zero. */
export const AntigravityUsageSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('read'), groups: z.array(AntigravityUsageGroupSchema).min(1).max(12) }),
  z.strictObject({ state: z.literal('unavailable'), reason: z.string().min(1).max(300) }),
]);
export type AntigravityUsage = z.infer<typeof AntigravityUsageSchema>;
