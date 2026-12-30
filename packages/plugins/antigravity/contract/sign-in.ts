import { z } from 'zod';
import { InstantSchema } from '@ferretry/std';

/**
 * AGY'S SIGN-IN, DRIVEN FROM THE APP. One flow for this one harness (docs/design/harness-login.md: no shared abstraction).
 *
 * agy has no `login` command: its sign-in is its first-run screen, which needs a terminal. The daemon therefore runs agy
 * under a pseudo-terminal, presses the menu's first choice, publishes the sign-in link agy prints, relays ONE pasted code to
 * agy's input and lets agy write its own credential. Nothing here is a token: the link and the state are all that cross.
 *
 * There is no flow id: one sign-in runs at a time on a machine, and a second start while one runs answers that one.
 */

/** How long one sign-in may wait for the person, then agy is stopped. */
export const ANTIGRAVITY_SIGN_IN_WINDOW_MS = 10 * 60_000;

/** The only host the published link may name: Google's own sign-in page. */
export const ANTIGRAVITY_SIGN_IN_HOST = 'accounts.google.com';

/** The longest code a person may bring back (a Google authorization code is far shorter). */
export const ANTIGRAVITY_CODE_MAX_CHARACTERS = 512;

const BaseSchema = { expiresAt: InstantSchema };

/** The wire state of the one sign-in. `idle` is no sign-in running (and says nothing about whether one succeeded earlier). */
export const AntigravitySignInSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('idle') }),
  z.strictObject({ state: z.literal('starting'), ...BaseSchema }),
  z.strictObject({
    state: z.literal('awaiting-code'),
    ...BaseSchema,
    /** Google's sign-in page. The person opens it, signs in and copies the code it shows. */
    verificationUrl: z.url().max(4096),
    /** agy refused the last code and is waiting for another. */
    lastCode: z.literal('rejected').optional(),
  }),
  /** The code is with agy, which asks Google with it: nothing for the person to do. */
  z.strictObject({ state: z.literal('confirming'), ...BaseSchema }),
  z.strictObject({ state: z.literal('signed-in') }),
  z.strictObject({
    state: z.literal('failed'),
    reason: z.string().min(1).max(300),
    remedy: z.string().min(1).max(300),
  }),
]);
export type AntigravitySignIn = z.infer<typeof AntigravitySignInSchema>;

/** The shortest code worth sending: a Google authorization code is dozens of characters (`4/0A…`). */
export const ANTIGRAVITY_CODE_MIN_CHARACTERS = 10;

/** What a person is told when the pasted text is not a code. */
export const ANTIGRAVITY_CODE_REFUSAL = "That doesn't look like a Google sign-in code. Copy the code again.";

/**
 * Only characters Google's codes are made of. The code is typed into agy's terminal, so anything else (a carriage
 * return, an escape, ^C, a space) would type more than a code; it is refused here, at the boundary, never cleaned.
 */
const CODE_PATTERN = new RegExp(
  `^[A-Za-z0-9/._~+=-]{${ANTIGRAVITY_CODE_MIN_CHARACTERS},${ANTIGRAVITY_CODE_MAX_CHARACTERS}}$`,
  'u',
);

/** The one value a person brings back. It goes to agy's input and is kept nowhere. */
export const AntigravityCodeRequestSchema = z.strictObject({
  code: z.string().trim().regex(CODE_PATTERN, ANTIGRAVITY_CODE_REFUSAL),
});
export type AntigravityCodeRequest = z.infer<typeof AntigravityCodeRequestSchema>;

/** The sentence when this agy is not the version whose sign-in screens were read: never a guess. */
export const ANTIGRAVITY_SCREEN_CHANGED = 'This Antigravity version changed its sign-in screen; sign in at a terminal';
