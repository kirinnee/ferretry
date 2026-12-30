import { z } from 'zod';
import { AccountRefSchema } from './routes/accounts.ts';
import { IdentityKeySchema } from './routes/identity-links.ts';

/**
 * THE `sign_in` TOOL (W1-13; owner ruling 17 Dec, design "The sign_in tool"): a ferret names a SITE or a TOOL, and may add a
 * few words ("work") to choose among accounts. It never names a username or a password, and it never gets one back.
 *
 * - The call is STRICT: a field it does not list (a `username`, a `password`, a `code`) is refused, not ignored.
 * - The answer is one of three and holds names only: which account (its label) and profile, a request id, or the login, the
 *   step and the reason it stopped. No username, no value, no cookie, no page text.
 * - Capped per ferret: {@link SIGN_IN_CALLS_PER_HOUR} calls an hour (an estimate, as the design says).
 */

/** Most `sign_in` calls one ferret may make in one hour. */
export const SIGN_IN_CALLS_PER_HOUR = 10;
/** The window the cap counts over. */
export const SIGN_IN_CAP_WINDOW_MS = 3_600_000;
/** The longest the words may be: a label or two, never a sentence. */
export const SIGN_IN_WORDS_MAX = 80;

/** One ferret call: exactly one of a site (a host or URL) or a tool (the program at a prompt), and optional words. */
export const SignInCallSchema = z
  .strictObject({
    site: z.string().trim().min(1).max(2_048).optional(),
    tool: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9._+-]{0,63}$/u, 'a program name, lowercase, like sudo or gh')
      .optional(),
    words: z.string().trim().min(1).max(SIGN_IN_WORDS_MAX).optional(),
    /** The ferret's terminal the program runs in (W3-2): where a device code is read. Only with a tool. */
    terminal: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u, 'a terminal name or id')
      .optional(),
  })
  .refine(call => (call.site === undefined) !== (call.tool === undefined), {
    message: 'name exactly one of a site or a tool',
  })
  .refine(call => call.terminal === undefined || call.tool !== undefined, {
    message: 'a terminal goes with a tool, not a site',
  });
export type SignInCall = z.infer<typeof SignInCallSchema>;

/** Signed in: the account (id and label, never its username) and the browser profile it is signed in under. */
const SignedInSchema = z.strictObject({
  status: z.literal('signed-in'),
  account: AccountRefSchema,
  profile: IdentityKeySchema,
  /** Not proved by a sign-in just now: the account signed in here before, and the page at the ferret's address shows no sign-in step. */
  noStep: z.literal(true).optional(),
});

/** Waiting on the owner: the Request the owner answers in the app. */
const WaitingSchema = z.strictObject({
  status: z.literal('waiting'),
  request: z.string().min(1).max(64),
  /** The request is the machine's own window (no saved account): the page is signed in when it ends, so the ferret opens the site and does not call sign_in again. */
  window: z.literal('machine').optional(),
});

/** Where a sign-in stopped, so a ferret and the owner can both act on it. */
export const SIGN_IN_STOP_STEPS = ['call', 'limit', 'account', 'switch', 'chain', 'request', 'run'] as const;

/** Stopped: the login it was for, the step it stopped at and why, in words a ferret can act on. */
const StoppedSchema = z.strictObject({
  status: z.literal('stopped'),
  login: z.string().min(1).max(200),
  step: z.enum(SIGN_IN_STOP_STEPS),
  why: z.string().min(1).max(600),
});

export const SignInResultSchema = z.discriminatedUnion('status', [SignedInSchema, WaitingSchema, StoppedSchema]);
export type SignInResult = z.infer<typeof SignInResultSchema>;
