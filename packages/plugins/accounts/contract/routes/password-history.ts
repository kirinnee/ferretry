import { z } from 'zod';
import { SealedNameSchema } from '../wire.ts';
import { InstantSchema } from './foreign.ts';
import { oneLine } from './login-entries.ts';

/**
 * AN ACCOUNT'S PASSWORD HISTORY, ITS USES AND THE PASSWORD GENERATOR'S WORDS (W4-1a; https://ferretry-secrets.pages.dev/
 * accounts/ "Generator and change password" and "Every field of an account" › History). Pure schemas.
 *
 * - HISTORY: when a password is replaced its old seal moves here, newest last, at most {@link MAX_PASSWORD_HISTORY}. The
 *   oldest falls off and its seal is no longer named by the index, so the next sweep deletes it. The owner sees how many
 *   are kept and when each was replaced, never a value.
 * - USES: the last {@link MAX_USES} times the machine typed this account's password: who, where and when. NAMES AND
 *   TIMES ONLY: no value, no page text.
 * - The generator's value is made in the daemon and sealed; the owner is told only its length.
 */

export const MAX_PASSWORD_HISTORY = 10;
export const MAX_USES = 200;

/** An old password as it rests: its seal, and when it stopped being the current one. */
export const PasswordHistoryRecordSchema = z.strictObject({ seal: SealedNameSchema, replacedAt: InstantSchema });
export type PasswordHistoryRecord = z.infer<typeof PasswordHistoryRecordSchema>;

/** One use: who typed it, where (a host, or `tool@host` for a terminal), and when. */
export const UseRecordSchema = z.strictObject({
  by: oneLine(64),
  where: oneLine(253),
  at: InstantSchema,
});

// ── The owner's view ──────────────────────────────────────────────────────────────────────────

/** What the account list says of history: how many are kept and when the password last changed. */
export const PasswordHistorySummarySchema = z.strictObject({
  kept: z.number().int().min(0).max(MAX_PASSWORD_HISTORY),
  lastChangedAt: InstantSchema.optional(),
});
export type PasswordHistorySummary = z.infer<typeof PasswordHistorySummarySchema>;

/** `GET /v1/accounts/:id/history`: when each old password was replaced (newest first), and the uses (newest first). */
export const AccountHistoryViewSchema = z.strictObject({
  account: z.string().min(1),
  passwords: z.array(z.strictObject({ replacedAt: InstantSchema })).max(MAX_PASSWORD_HISTORY),
  uses: z.array(UseRecordSchema).max(MAX_USES),
});
export type AccountHistoryView = z.infer<typeof AccountHistoryViewSchema>;

/** The history part of an account summary (the last replacement is when the current password began), or nothing. */
export function historySummaryOf(
  history: readonly PasswordHistoryRecord[] | undefined,
): PasswordHistorySummary | undefined {
  const last = history?.at(-1);
  return history === undefined || last === undefined
    ? undefined
    : { kept: history.length, lastChangedAt: last.replacedAt };
}

// ── The generator ─────────────────────────────────────────────────────────────────────────────

export const PASSWORD_STYLES = ['random', 'words', 'pin'] as const;
// A PIN is 8 digits, not 6: a saved value under 8 characters cannot be masked out of output (LOGIN_PASSWORD_MIN_LENGTH).
export const GENERATOR_DEFAULTS = { random: 24, words: 4, pin: 8 } as const;
export const GENERATOR_LIMITS = {
  random: { min: 8, max: 64 },
  words: { min: 3, max: 8 },
  pin: { min: 8, max: 12 },
} as const;
export const GENERATOR_SEPARATORS = ['-', '.', '_', ' ', ''] as const;

/**
 * `POST /v1/accounts/:id/password/generate`: make a password and make it the account's current one. `length` is
 * characters (random), words (words) or digits (pin). `maxlength` and `rules` are what a recipe step saw on the site's
 * field: its `maxlength` and its `passwordrules` text.
 */
export const GeneratePasswordRequestSchema = z.strictObject({
  style: z.enum(PASSWORD_STYLES).default('random'),
  length: z.number().int().min(3).max(64).optional(),
  separator: z.enum(GENERATOR_SEPARATORS).optional(),
  maxlength: z.number().int().min(4).max(1024).optional(),
  rules: z.string().min(1).max(500).optional(),
});
export type GeneratePasswordRequest = z.infer<typeof GeneratePasswordRequestSchema>;

/** What the owner is told: how long the new password is, never what it is. */
export const GeneratedPasswordSchema = z.strictObject({
  account: z.string().min(1),
  style: z.enum(PASSWORD_STYLES),
  length: z.number().int().min(1),
  ruleApplied: z.boolean(),
  /** An old password went to history (the account had one). */
  keptOld: z.boolean(),
});
export type GeneratedPassword = z.infer<typeof GeneratedPasswordSchema>;

// ── Change password (W4-1b) ───────────────────────────────────────────────────────────────────

/**
 * The page where a site lets its owner change a password, as the owner recorded it: an https address with no credentials
 * and no fragment. It is only ever opened on the account's own site (the machine refuses any other host), so this is a
 * hint of WHERE on that site, never of which site.
 */
export const CHANGE_URL_MAX_LENGTH = 512;
export const ChangeUrlSchema = z
  .string()
  .max(CHANGE_URL_MAX_LENGTH)
  .superRefine((value, context) => {
    let url: URL | undefined;
    try {
      url = new URL(value);
    } catch {
      url = undefined;
    }
    if (
      url === undefined ||
      url.protocol !== 'https:' ||
      url.username !== '' ||
      url.password !== '' ||
      url.hash !== '' ||
      url.href !== value
    )
      context.addIssue({
        code: 'custom',
        message:
          'a change page is a plain https address (no sign-in details, no # part), written the way a browser writes it',
      });
  });

/**
 * A NEW PASSWORD THAT IS NOT YET THE ACCOUNT'S (W4-1b): sealed beside the current one, named here so a sweep keeps it. It becomes
 * the current password only after a fresh sign-in with it works; until then the old one is the one every sign-in types.
 */
export const PendingPasswordRecordSchema = z.strictObject({
  seal: SealedNameSchema,
  startedAt: InstantSchema,
  /** The site the change was started on: the one host the machine typed it at. */
  host: oneLine(253),
});
export type PendingPasswordRecord = z.infer<typeof PendingPasswordRecordSchema>;

/** What the owner is told of a pending password: when the change began and on which site, never a value. */
export const PendingChangeSummarySchema = z.strictObject({ startedAt: InstantSchema, host: oneLine(253) });
export type PendingChangeSummary = z.infer<typeof PendingChangeSummarySchema>;

/** The pending change an account record holds, as the owner reads it. */
export const pendingChangeOf = (pending: PendingPasswordRecord | undefined): PendingChangeSummary | undefined =>
  pending === undefined ? undefined : { startedAt: pending.startedAt, host: pending.host };
