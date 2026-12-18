import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';
import { SignInIdSchema } from './account-ids.ts';
import { AccountRefSchema, PlaceSchema } from './accounts.ts';
import { InstantSchema } from './foreign.ts';
import { MAX_SIGN_IN_CHAIN } from './sign-in-tree.ts';

/**
 * THE JUST-IN-TIME GRANT CARD, as the Requests modal reads and answers it (W1-9, docs/input-requests.md "The just-in-time
 * grant"). One card names WHICH FERRET wants WHICH ACCOUNTS, on which site and profile: a whole sign-in chain lists every
 * sign-in root first and takes ONE yes. Every word is a fact the daemon holds (ids, labels, places), never the ask's text.
 *
 * The yes carries the ask id, the revision the owner READ and the sign-ins the card LISTED. A card that moved since
 * (merged and re-worded, edited, or closed and raised again) answers `changed`: nothing is granted and the modal draws
 * the card that stands now.
 */

const FerretIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u);
const ProfileSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u);
/** Most cards the daemon lists at once: a card is one ferret, profile and chain root. */
const MAX_GRANT_CARDS = 200;
/** A first-seen form's picture, base64 PNG: the same bound the vault's field picture is read under. */
const MAX_FORM_PICTURE_BASE64 = 4_000_000;

/** One sign-in the yes covers: which account, at what place. */
const SignInGrantStepSchema = z.strictObject({
  signIn: SignInIdSchema,
  account: AccountRefSchema,
  place: PlaceSchema,
});
export type SignInGrantStep = z.infer<typeof SignInGrantStepSchema>;

/** A sign-in form this machine has never seen: the picture the owner approves once, and never again for that form. */
const SignInGrantFormSchema = z.strictObject({
  /** The sign-in whose form it is (one of the card's steps). */
  signIn: SignInIdSchema,
  pngBase64: z.string().min(1).max(MAX_FORM_PICTURE_BASE64),
});

/** How strong a yes is on this machine ({@link SignInApprovalStrength} without `off`, which raises no card). */
const SignInGrantStrengthSchema = z.enum(['app', 'passkey']);

export const SignInGrantCardSchema = z.strictObject({
  /** The ask (`A3`) the card was raised as: what a notification tap names. */
  ask: AskIdSchema,
  /** Asks' `version` of that ask when it was read: the revision a yes consumes. */
  revision: z.number().int().positive(),
  ferret: FerretIdSchema,
  profile: ProfileSchema,
  /** The chain's root sign-in: the card's name. */
  root: SignInIdSchema,
  strength: SignInGrantStrengthSchema,
  raisedAt: InstantSchema,
  /** Every sign-in the yes covers, ROOT FIRST. */
  steps: z.array(SignInGrantStepSchema).min(1).max(MAX_SIGN_IN_CHAIN).readonly(),
  /** The forms seen for the first time among the steps. Empty until the daemon has read one. */
  forms: z.array(SignInGrantFormSchema).max(MAX_SIGN_IN_CHAIN).readonly(),
});
export type SignInGrantCard = z.infer<typeof SignInGrantCardSchema>;

export const SignInGrantListSchema = z.strictObject({
  cards: z.array(SignInGrantCardSchema).max(MAX_GRANT_CARDS).readonly(),
});
export type SignInGrantList = z.infer<typeof SignInGrantListSchema>;

/** The owner's yes or no to the card they SAW. */
export const AnswerSignInGrantRequestSchema = z.strictObject({
  ferret: FerretIdSchema,
  profile: ProfileSchema,
  root: SignInIdSchema,
  ask: AskIdSchema,
  revision: z.number().int().positive(),
  /** The sign-ins the card listed, root first: a yes binds to exactly these. */
  covers: z.array(SignInIdSchema).min(1).max(MAX_SIGN_IN_CHAIN).readonly(),
  yes: z.boolean(),
});
export type AnswerSignInGrantRequest = z.infer<typeof AnswerSignInGrantRequestSchema>;

export const SignInGrantAnswerSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('granted'), expiresAt: InstantSchema }),
  z.strictObject({ kind: z.literal('declined') }),
  /** The card moved on: nothing was granted; read the list again. */
  z.strictObject({ kind: z.literal('changed') }),
  /** There is no such card now (it ended, was taken back or was answered elsewhere). */
  z.strictObject({ kind: z.literal('no-card') }),
]);
export type SignInGrantAnswer = z.infer<typeof SignInGrantAnswerSchema>;
