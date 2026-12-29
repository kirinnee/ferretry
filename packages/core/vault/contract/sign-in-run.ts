import type { FerretId } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import type { InputRequestId } from './inputs.ts';

/**
 * ONE SIGN-IN, ONE REQUEST (docs/input-requests.md, "A sign-in is one request"). The seam between the three halves:
 *
 * - BROWSERS reads the page and drives it: which step it is at, what came after a submit, whether it worked. It holds no value.
 * - THE VAULT holds what the owner typed, in memory, for this ferret, this tab, these exact addresses and this one sign-in; it
 *   types a value only into a step that fits, and draws the one card. No member here answers a value. From the first typed value
 *   on, the tab is closed to the ferret while the sign-in needs it, and it is open again in the moment the sign-in ends.
 * - ACCOUNTS keeps THE WAY (`input.saved`, the `way` members): the steps of a site as names only.
 *
 * Nothing in this file has a place for a value, a path, a query, a username of the way, or a word of page text.
 */

/**
 * What a step asks for. `login` is a username and a password on one page. `phone` is an approval on the owner's phone and
 * `person` anything else only a person can do (a passkey, "is it you", a captcha): neither is ever typed or pressed.
 */
export const SIGN_IN_STEP_KINDS = ['username', 'password', 'login', 'code', 'phone', 'person'] as const;
export const SignInStepKindSchema = z.enum(SIGN_IN_STEP_KINDS);
export type SignInStepKind = z.infer<typeof SignInStepKindSchema>;

/** Where a one-time code comes from, as the OWNER said it once. It is never guessed from a page. */
export const CODE_SOURCES = ['app', 'email', 'sms'] as const;
export const CodeSourceSchema = z.enum(CODE_SOURCES);
export type CodeSource = z.infer<typeof CodeSourceSchema>;

export const SIGN_IN_ORIGIN_MAX_LENGTH = 300;
/** The most steps a way may have; a longer one is not kept. */
export const SIGN_IN_WAY_MAX_STEPS = 12;
/** How long typed values may wait for their step, from the first one on: the whole sign-in ends then, the Save question too. */
export const SIGN_IN_HOLD_SECONDS = 15 * 60;
/** How long a code from an app may wait for its page: it lives 30 seconds, so an older one is asked anew. */
export const SIGN_IN_APP_CODE_SECONDS = 30;

const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Whether `text` is an exact web origin a value may go to: `https://host[:port]`, or `http` on this very machine. */
export function isSignInOrigin(text: string): boolean {
  try {
    const url = new URL(text);
    return (
      url.origin === text && (url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)))
    );
  } catch {
    return false;
  }
}

/** An exact origin (scheme, host, port), compared as the same string everywhere: never a path, a query or a parent domain. */
export const SignInOriginSchema = z
  .string()
  .max(SIGN_IN_ORIGIN_MAX_LENGTH)
  .refine(isSignInOrigin, 'an exact web address: https://host, with nothing after it');

/** One step of a way. Names only. */
export const SignInWayStepSchema = z
  .strictObject({
    origin: SignInOriginSchema,
    kind: SignInStepKindSchema,
    /** Only on a `code` step, and only once the owner said it. */
    codeFrom: CodeSourceSchema.optional(),
  })
  .refine(step => step.codeFrom === undefined || step.kind === 'code', {
    path: ['codeFrom'],
    message: 'only a code comes from somewhere',
  });
export type SignInWayStep = z.infer<typeof SignInWayStepSchema>;

/** THE WAY of a site: the exact address a sign-in starts at and its steps in order, as the DAEMON saw them work once. */
export const SignInWaySchema = z.strictObject({
  start: SignInOriginSchema,
  steps: z.array(SignInWayStepSchema).min(1).max(SIGN_IN_WAY_MAX_STEPS),
});
export type SignInWay = z.infer<typeof SignInWaySchema>;

/** What a value is for: a `login` step takes a username and a password, a step for a person takes none. */
export type SignInValueRole = 'username' | 'password' | 'code';

const ROLES_OF_KIND: Readonly<Record<SignInStepKind, readonly SignInValueRole[]>> = {
  username: ['username'],
  password: ['password'],
  login: ['username', 'password'],
  code: ['code'],
  phone: [],
  person: [],
};

/** One box of the request with every field at once: what it takes and the ONE address it is typed at. */
export interface SignInAskedValue {
  readonly role: SignInValueRole;
  readonly origin: string;
}

/**
 * THE BOXES OF A KNOWN WAY, all asked at once, in the order of its steps; `undefined` when it can only be asked step by step (a
 * value would be asked for twice, or there is only one box). A code is asked at once ONLY when the owner said it comes from an
 * app: one by email or SMS does not exist before its page is there, so it is asked then, and so is one nobody said it of. Nothing
 * after a step the owner does by hand is asked at once: what is held is let go there, so it would be asked for twice.
 */
export function askedAtOnce(steps: readonly SignInWayStep[]): readonly SignInAskedValue[] | undefined {
  const asked: SignInAskedValue[] = [];
  const seen = new Set<SignInValueRole>();
  let byHand = false;
  for (const step of steps) {
    byHand ||= step.kind === 'phone' || step.kind === 'person';
    for (const role of ROLES_OF_KIND[step.kind]) {
      if (seen.has(role)) return undefined;
      seen.add(role);
      if (!byHand && (role !== 'code' || step.codeFrom === 'app')) asked.push({ role, origin: step.origin });
    }
  }
  return asked.length < 2 ? undefined : asked;
}

/** A box the step reader proved, by the role it proved for it. */
export const SignInPageFieldSchema = z.strictObject({
  role: z.enum(['username', 'password', 'code']),
  selector: z.string().min(1).max(512),
});

/** What Browsers read on the tab for a step that takes values. The origin is the browser's own word, never the page's text. */
export const SignInPageStepSchema = z.strictObject({
  kind: z.enum(['username', 'password', 'login', 'code']),
  origin: SignInOriginSchema,
  fields: z.array(SignInPageFieldSchema).min(1).max(12),
});
export type SignInPageStep = z.infer<typeof SignInPageStepSchema>;

/**
 * How a sign-in ended, as the BROWSER saw it, never as a ferret said it. `worked` needs every one of: the Vault typed and
 * submitted the last value; the page moved on after it; two looks apart show no sign-in step, no chooser and nothing that
 * asks for a person; the tab is on the address the sign-in began for, the one it came from, or another of the same site; nobody but the Vault acted on the tab since that last value,
 * except a ferret that ONLY pressed buttons on this sign-in's own addresses ("Stay signed in?"): then the looks count from its last
 * press, and the owner is told ({@link SignInEndDetail.pressed}). Anything less is `unclear`: nothing is offered for saving and no way is kept.
 */
export const SIGN_IN_ENDS = ['worked', 'unclear', 'stopped'] as const;
export type SignInEnd = (typeof SIGN_IN_ENDS)[number];

/** The longest a pressed button's own words are shown; the rest is cut. */
export const SIGN_IN_PRESSED_MAX_LENGTH = 40;

export interface SignInEndDetail {
  /** One of the caller's fixed sentences, never page text. */
  readonly why?: string;
  /**
   * A ferret pressed a button after the last value: the button's own words (the page's, so a claim, shown quoted as plain text and
   * cut), or `true` when it has none.
   */
  readonly pressed?: string | true;
  /** Where the sign-in landed, when that is another address of the same site than the one it began for. */
  readonly landed?: string;
  /**
   * Every address a value was typed at is one site, by the list of public endings (two names under `co.uk` or `pages.dev` are
   * two). Only then may a saved account sign in at the username's address as well as at the password's. Absent: not one site.
   */
  readonly oneSite?: true;
}

/** The number a site shows for an approval on the phone: digits only, so no sentence of a page can reach the card with it. */
export const SignInPhoneNumberSchema = z.string().regex(/^[0-9]{1,3}$/u, 'one to three digits');

/** A step only a person can do, and for a phone approval the number to pick there, when the page shows one. */
export interface SignInPersonStep {
  readonly kind: 'phone' | 'person';
  readonly origin: string;
  readonly number?: string;
}

/** One sign-in under way, as Browsers drives it. No member answers a value, and none says what the owner typed. */
export interface SignInRun {
  /** The ONE request the owner answers and the ferret waits on, from the first step to the end. */
  readonly request: InputRequestId;
  /**
   * Types this step's values and submits: from what the owner already gave when it fits exactly, else after asking. The same
   * step seen again means the site refused the value: it is let go and asked anew, never typed twice. `over`: the sign-in
   * ended (Stop, the time, the ferret): nothing was typed and nothing more may be done on the tab.
   *
   * THE OWNER MAY TAKE MINUTES and the page may change meanwhile, so the caller keeps reading while it waits here. `moved`: the
   * page no longer shows this step, or a later call of this run took its place; nothing was typed, what the owner already gave
   * is still held, and the caller reads the page again. A later {@link step}, {@link person}, {@link yours} or {@link end}
   * always takes the place of one that waits. `moved` is never the site refusing a value. A write that has begun is finished
   * and counted first, and is then answered `typed`, whatever was called meanwhile.
   *
   * `by_hand`: the Vault will not type here (a captcha on the page, a box it cannot tell or cannot see). Nothing was typed and the
   * sign-in goes on: the caller hands this step to the owner on the tab, as a person's step.
   */
  step(at: SignInPageStep): Promise<'typed' | 'moved' | 'by_hand' | 'over'>;
  /**
   * Takes back a {@link step} that still waits, because the page shows something else now. It settles once that call has its
   * answer: `typed` when its write had begun (the page moved BECAUSE of it), else `moved`. The caller reads that answer before it
   * judges the new page, so a value that went in is never forgotten. With nothing waiting it does nothing.
   */
  withdraw(): Promise<void>;
  /** The tab is at something only a person can do. Nothing is typed; the card says it. */
  person(at: SignInPersonStep): Promise<'noted' | 'over'>;
  /**
   * The tab needs a look or a press the ferret can do ("Continue with ...", an error, a page the reader cannot tell): it is
   * given back to the ferret, but only once no typed secret stands in it. `closed`: one may still stand there, so it was not
   * given back. The next {@link step} takes the tab again. `why` is one of the caller's fixed sentences, never page text.
   */
  yours(why: string): Promise<'open' | 'closed' | 'over'>;
  /** The end, once. A second call does nothing. */
  end(how: SignInEnd, detail?: SignInEndDetail): Promise<void>;
  /** Settles when the VAULT ended it first (the owner's Stop, the time, the ferret's end, a shutdown). Never rejects. */
  readonly over: Promise<void>;
}

/** What Browsers hands over to begin one: the ferret's tab by its immutable page id, and the exact address it is at now. */
export interface SignInRunAsk {
  readonly page: string;
  readonly start: string;
  /** The step the page is at. The Vault looks at its boxes before it asks anybody: what it would not type into opens no run. */
  readonly first: SignInPageStep;
  /**
   * The ONE saved sign-in the machine chose for this site (its id, never a value): set only by `sign_in`, for an account that is
   * Ask first. The request then offers that account and the owner's one press signs in with it. The Vault checks by its own
   * listing that the sign-in is there and signs in at the address. Absent: a site a saved account signs in to opens no run.
   */
  readonly signIn?: string;
}

export type OpenSignIn = (ferret: FerretId, ask: SignInRunAsk) => Promise<Result<SignInRun, string>>;

// ─── what the owner's card reads (the owner's view only; a ferret reads the request's state and nothing of this) ─────

export const SignInCardStepSchema = z.strictObject({
  origin: SignInOriginSchema,
  kind: SignInStepKindSchema,
  state: z.enum(['done', 'now', 'next']),
  /**
   * Why it is asked again: the site did not take the value, the code waited too long for its page, or the saved account the owner
   * pressed could not be used here any more (removed, or not to be read): then the boxes are typed.
   */
  problem: z.enum(['refused', 'too_old', 'saved_unusable']).optional(),
});

/**
 * The question at the end. It names every address a kept value would go to, and the username, and it closes by itself at
 * `until`. The two addresses can differ: a site may ask for the username on one and for the password on another.
 */
export const SignInSaveOfferSchema = z.strictObject({
  uses: z
    .array(z.strictObject({ role: z.enum(['username', 'password']), origin: SignInOriginSchema }))
    .min(1)
    .max(2)
    .refine(uses => new Set(uses.map(use => use.role)).size === uses.length, 'each value goes to one address'),
  /** The name the account would get, which the owner can change. */
  name: z.string().trim().min(1).max(120),
  username: z.string().min(1).max(320).optional(),
  /**
   * The owner ticked "Save for next time" and the save did not work: the values are gone, so this is no question any more. The
   * request stays only so the owner reads it, and `not_now` (or its time) closes it.
   */
  failed: z.literal(true).optional(),
  /** A code was typed by hand and nobody said yet where it comes from. */
  askCodeFrom: z.boolean(),
  /** "A ferret pressed '...' after your password": the button's words, one line, cut; `true` when it has none. */
  pressed: z
    .union([
      z.literal(true),
      z
        .string()
        .min(1)
        .max(SIGN_IN_PRESSED_MAX_LENGTH)
        .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u, 'one line with no control characters'),
    ])
    .optional(),
  /** "You landed on ...": only when it is not the address the sign-in began for. */
  landed: SignInOriginSchema.optional(),
  until: InstantSchema,
});

/**
 * The saved account this sign-in may use, by the names the owner gave it: never a value. One press lets the daemon type it at
 * EXACTLY the steps the request shows then (address and kind), once each, for this sign-in alone; any other step asks again.
 */
export const SignInSavedSchema = z.strictObject({
  /** The account's handle, sent back as the deliver's `entry`. */
  entry: z.string().min(1).max(64),
  label: z.string().min(1).max(120),
  username: z.string().min(1).max(320).optional(),
  /** Whether the daemon makes the one-time code itself (the account holds the key); else the owner is asked at its step. */
  makesCode: z.boolean(),
});
export type SignInSaved = z.infer<typeof SignInSavedSchema>;

export const SignInCardSchema = z.strictObject({
  start: SignInOriginSchema,
  /** `steps`: one after the other, as the site asks. `all`: every field at once, from a way the daemon kept. */
  mode: z.enum(['steps', 'all']),
  phase: z.enum(['ask', 'typing', 'person', 'save']),
  steps: z.array(SignInCardStepSchema).max(SIGN_IN_WAY_MAX_STEPS),
  /** The site left the way that was kept: it is asked step by step from there. */
  changed: z.literal(true).optional(),
  /** Phase `person` with a phone approval: the number to pick on the phone. */
  number: SignInPhoneNumberSchema.optional(),
  save: SignInSaveOfferSchema.optional(),
  /** Phase `ask`: a press on this account answers the steps shown. Absent: the owner types. */
  saved: SignInSavedSchema.optional(),
});
export type SignInCard = z.infer<typeof SignInCardSchema>;

/** The owner's answer to the question at the end. No value travels: the Vault holds what would be kept. */
export const SignInSaveBodySchema = z.strictObject({
  choice: z.enum(['save', 'not_now']),
  name: z.string().trim().min(1).max(120).optional(),
  codeFrom: CodeSourceSchema.optional(),
});
export type SignInSaveBody = z.infer<typeof SignInSaveBodySchema>;

export const SignInSaveResultSchema = z.strictObject({
  saved: z.boolean(),
  /** One fixed sentence: what was kept, or "Nothing was saved" and why. */
  sentence: z.string().min(1).max(240),
});
export type SignInSaveResult = z.infer<typeof SignInSaveResultSchema>;

/** The refusal of {@link OpenSignIn} when a saved account signs in where the run would begin: the caller goes on with that account. */
export const SIGN_IN_SAVED_HERE = 'A saved account signs in here, so the sign-in was not started as one request.';
