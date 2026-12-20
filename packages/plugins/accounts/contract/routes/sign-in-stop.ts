import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';
import { SignInStopIdSchema } from '../wire.ts';
import { SignInIdSchema } from './account-ids.ts';
import { AccountRefSchema } from './accounts.ts';
import { InstantSchema } from './foreign.ts';

/**
 * A STOPPED SIGN-IN, as the Requests modal reads and answers it (W1-17, docs/input-requests.md "A stopped sign-in shows a
 * picture"). When the machine's own window stops (a step it cannot read, a host the recipe is not bound to, a consent screen
 * asking for more) the owner gets ONE request: which ferret, which account, site and profile, the step and why, and a PICTURE
 * of the window at the stop, taken by the machine with the sensitive fields painted over.
 *
 * Every word is a fact the daemon holds or a fixed sentence the machine wrote (never page text, never the ask's text). The
 * picture lives in memory while the request is open and is dropped when it settles. The owner's answer is one of two.
 */

export type SignInStopId = z.infer<typeof SignInStopIdSchema>;

/** Where the machine stopped: the recipe's step kinds, a screen it could not read, or a host the recipe is not bound to. */
export const SIGN_IN_STOP_STEPS = [
  'username',
  'password',
  'login',
  'code',
  'picker',
  'consent',
  'unknown',
  'host',
] as const;
export const SignInStopStepSchema = z.enum(SIGN_IN_STOP_STEPS);
export type SignInStopStep = z.infer<typeof SignInStopStepSchema>;

/** The picture's bound: the same one the vault's field picture is read under (base64 PNG). */
export const MAX_STOP_PICTURE_BASE64 = 4_000_000;
const MAX_STOP_CARDS = 50;
const MAX_STOP_WHY = 400;

const FerretIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u);
const ProfileSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u);

export const SignInStopCardSchema = z.strictObject({
  id: SignInStopIdSchema,
  /** The ask (`A3`) the request was raised as: what a notification tap names. */
  ask: AskIdSchema,
  ferret: FerretIdSchema,
  profile: ProfileSchema,
  /** The site the machine was signing in to (a host, exactly). */
  host: z.string().min(1).max(253),
  /** The account the sign-in is for, when the machine knows which. */
  account: AccountRefSchema.optional(),
  step: SignInStopStepSchema,
  /** The machine's own sentence for why it stopped. */
  why: z.string().min(1).max(MAX_STOP_WHY),
  raisedAt: InstantSchema,
  /** The machine's picture of its window at the stop, base64 PNG. Absent when the browser could not take one. */
  picture: z.string().min(1).max(MAX_STOP_PICTURE_BASE64).optional(),
  signIn: SignInIdSchema.optional(),
});
export type SignInStopCard = z.infer<typeof SignInStopCardSchema>;

export const SignInStopListSchema = z.strictObject({
  cards: z.array(SignInStopCardSchema).max(MAX_STOP_CARDS).readonly(),
});
export type SignInStopList = z.infer<typeof SignInStopListSchema>;

/** "I'll finish it" hands the window to the owner and the machine re-checks afterwards; "Stop" closes it and tells the ferret. */
const SIGN_IN_STOP_CHOICES = ['finish', 'stop'] as const;
const SignInStopChoiceSchema = z.enum(SIGN_IN_STOP_CHOICES);
export type SignInStopChoice = z.infer<typeof SignInStopChoiceSchema>;

export const AnswerSignInStopRequestSchema = z.strictObject({ choice: SignInStopChoiceSchema });

export const SignInStopAnswerSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('answered'), choice: SignInStopChoiceSchema }),
  /** There is no such request now (it settled, the ferret ended, or the machine restarted). */
  z.strictObject({ kind: z.literal('no-request') }),
]);
export type SignInStopAnswer = z.infer<typeof SignInStopAnswerSchema>;
