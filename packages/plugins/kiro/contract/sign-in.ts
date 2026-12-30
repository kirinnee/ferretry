import { z } from 'zod';
import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';

/**
 * KIRO'S SIGN-IN, DRIVEN FROM THE APP. One flow for this one harness (docs/design/harness-login.md: no shared abstraction).
 *
 * `kiro-cli login --use-device-flow` shows a menu, then a link and a short code, and waits by itself until the person has confirmed
 * the code on Kiro's own page, on any device. The daemon runs it under a pseudo-terminal, picks the asked line of the menu, publishes
 * the link and the code to the ONE device that pressed, and lets Kiro write its own sign-in. Nothing here is a token and nothing is
 * pasted back. The person who opens the link decides WHICH account this computer gets, so another device never sees either value.
 */

/** How long one sign-in may wait for the person, then Kiro is ended. */
export const KIRO_SIGN_IN_WINDOW_MS = 10 * 60_000;

/** What a person signs in with. An organization needs an address typed into Kiro, so it stays at a terminal. */
export const KIRO_SIGN_IN_WAYS = ['google', 'github', 'builder-id'] as const;
export const KiroSignInWaySchema = z.enum(KIRO_SIGN_IN_WAYS);
export type KiroSignInWay = z.infer<typeof KiroSignInWaySchema>;

/** The ONE host the link of each way may name (seen on 3.11.1); the host of another way is refused like any other. */
export const KIRO_SIGN_IN_HOSTS: Readonly<Record<KiroSignInWay, string>> = {
  google: 'app.kiro.dev',
  github: 'app.kiro.dev',
  'builder-id': 'view.awsapps.com',
};

const Running = { with: KiroSignInWaySchema, expiresAt: InstantSchema };

/** An own account by its id, as Logins names it. */
const KiroAccountSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/u);

/** The one sign-in as the asking device may see it. */
export const KiroSignInFlowSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('idle') }),
  /** Another device started it: no link, no code, no way. */
  z.strictObject({ state: z.literal('elsewhere'), expiresAt: InstantSchema }),
  z.strictObject({ state: z.literal('starting'), ...Running }),
  z.strictObject({
    state: z.literal('awaiting-approval'),
    ...Running,
    verificationUrl: z.url().max(2048),
    userCode: z.string().regex(/^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/u),
  }),
  /** It ended and Kiro is asked whether it is signed in. */
  z.strictObject({ state: z.literal('finishing') }),
  z.strictObject({ state: z.literal('signed-in') }),
  /** Kiro IS signed in here, but no ferret uses it: it was before the press (`already`), or it got there while the flow was being ended. */
  z.strictObject({ state: z.literal('not-in-use'), why: z.enum(['already', 'after-the-end']) }),
  z.strictObject({
    state: z.literal('failed'),
    reason: z.string().min(1).max(300),
    remedy: z.string().min(1).max(300),
    /** Sign in at a terminal instead: the page shows that line. */
    terminal: z.literal(true).optional(),
  }),
]);
export type KiroSignInFlowView = z.infer<typeof KiroSignInFlowSchema>;

/** `GET /v1/kiro/sign-in`: memory only, so a page may ask it again and again. `spends`: what Kiro ferrets use now. */
export const KiroSignInViewSchema = z.strictObject({
  flow: KiroSignInFlowSchema,
  spends: z.enum(['this-computer', 'key']),
  /** The own account the flow is for (its id); absent: this computer's own sign-in. Only the device that pressed is told. */
  account: KiroAccountSchema.optional(),
});
export type KiroSignInView = z.infer<typeof KiroSignInViewSchema>;

/**
 * `GET /v1/kiro/sign-in/look`: starts Kiro once (its exit code alone is read), so a page asks it when it opens or on "Look again" and
 * never by a clock. `program`: the full path, for the lines a person runs at a terminal (Ferretry's own copy is on nobody's PATH).
 */
export const KiroSignInLookSchema = z.strictObject({
  signedIn: z.enum(['yes', 'no', 'unknown']),
  program: z.string().min(1).max(4096).optional(),
});
export type KiroSignInLook = z.infer<typeof KiroSignInLookSchema>;

/** `POST /v1/kiro/sign-in`. `account`: an own account; without it, this computer's own sign-in. */
export const KiroSignInRequestSchema = z.strictObject({
  with: KiroSignInWaySchema,
  account: KiroAccountSchema.optional(),
});

/** `PUT /v1/kiro/sign-in/use`: the sign-in that is here already, or back to a key. */
export const KiroSignInUseSchema = z.strictObject({ use: z.enum(['this-computer', 'key']) });

/** Said when the menu or the screen after it is not word for word the one that was read: no key is pressed. */
export const KIRO_SCREEN_CHANGED = 'Kiro changed its sign-in screen, so nothing was pressed';

/** A sign-in was pressed and has not ended well yet: the setting it turned on is taken back at the next start of the daemon. */
export const KIRO_SIGN_IN_PRESSED = defineState({
  name: 'signInPressed',
  path: 'sign-in-pressed.json',
  maxBytes: 1024,
  store: 'json',
  format: 1,
  schema: z.strictObject({ format: z.literal(1), pressed: z.literal(true) }),
});
