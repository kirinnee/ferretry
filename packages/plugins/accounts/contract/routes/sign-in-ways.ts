import { SignInOriginSchema, SignInWayStepSchema } from '@ferretry/core-vault/contract';
import { z } from 'zod';
import { InstantSchema } from './foreign.ts';

/**
 * THE STEPS FERRETRY KEEPS FOR A SITE, as the owner sees them (docs/input-requests.md, "Accounts keeps the way"). One row per
 * exact start address: where the sign-in began, its steps as addresses and kinds, and when a sign-in along them last worked.
 * It holds no name and no password, because the way itself holds none.
 */
export const SignInWayRowSchema = z.strictObject({
  start: SignInOriginSchema,
  steps: z.array(SignInWayStepSchema).min(1),
  workedAt: InstantSchema,
});
export type SignInWayRow = z.infer<typeof SignInWayRowSchema>;

/** `GET /v1/accounts/sign-in-ways`: the rows, the one that worked last first. */
export const SignInWaysViewSchema = z.strictObject({
  v: z.literal(1),
  ways: z.array(SignInWayRowSchema),
});
export type SignInWaysView = z.infer<typeof SignInWaysViewSchema>;

/** `DELETE /v1/accounts/sign-in-ways?start=<address>`: the one exact address, never a path or a pattern. */
export const ForgottenSignInWaySchema = z.strictObject({
  start: SignInOriginSchema,
  /** `false`: there was none to forget, which is no error. */
  forgotten: z.boolean(),
});
export type ForgottenSignInWay = z.infer<typeof ForgottenSignInWaySchema>;

/** One step in words a person says: "Username", "Code from an app". Names only, whatever the kind. */
export function signInStepWords(step: z.infer<typeof SignInWayStepSchema>): string {
  switch (step.kind) {
    case 'username':
      return 'Username';
    case 'password':
      return 'Password';
    case 'login':
      return 'Username and password';
    case 'code':
      return step.codeFrom === 'app'
        ? 'Code from an app'
        : step.codeFrom === 'email'
          ? 'Code from an email'
          : step.codeFrom === 'sms'
            ? 'Code from a text message'
            : 'Code';
    case 'phone':
      return 'Approval on your phone';
    case 'person':
      return 'A step only you can do';
  }
}

/** The whole way in one line: "Username, password, code from an app". */
export function signInWayWords(steps: readonly z.infer<typeof SignInWayStepSchema>[]): string {
  return steps
    .map((step, at) => {
      const words = signInStepWords(step);
      return at === 0 ? words : `${words.slice(0, 1).toLowerCase()}${words.slice(1)}`;
    })
    .join(', ');
}

/** What the part says it never holds, and what Forget takes. */
export const SIGN_IN_WAYS_TITLE = 'Sites Ferretry knows the steps of';
export const SIGN_IN_WAYS_NEVER = 'Never what you typed. Only the order of the steps.';
export const SIGN_IN_WAYS_FORGET_NOTE =
  'Forget removes only these steps. Your accounts stay, and the next sign-in is asked step by step.';
