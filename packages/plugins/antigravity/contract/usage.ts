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

/**
 * THE SAME READING FOR A LIST (the Logins list, Status), which names Antigravity only when it is KNOWN that the machine is signed in:
 * `GET /v1/antigravity/usage?look=…`. `held` answers what is known at once and starts nothing; `now` may ask agy, at most once a minute for
 * all lists together. Both keys absent: nobody can say, and a list draws nothing (a signed-out agy was never seen, so it is not named).
 */
export const AntigravityLookSchema = z.strictObject({ look: z.enum(['held', 'now']).optional() });

export const AntigravityLeftSchema = z.strictObject({
  /** The last numbers agy gave since the daemon started, and when (epoch milliseconds). A window that refilled since is left out. */
  last: z
    .strictObject({
      at: z.number().int().nonnegative(),
      groups: z.array(AntigravityUsageGroupSchema).min(1).max(12),
    })
    .optional(),
  /** Why the newest try brought no numbers; only for a machine that gave some before. */
  reason: z.string().min(1).max(300).optional(),
});
export type AntigravityLeft = z.infer<typeof AntigravityLeftSchema>;

/**
 * The slot Logins offers for a sign-in the machine itself holds (its contract/slots.ts, `MACHINE_LEFT_SLOT`): the Logins list and Status draw
 * it. The name is written here because this plugin needs nothing else of Logins; a test pairs the two.
 */
export const MACHINE_LEFT = 'logins.machine-left' as const;
