import { defineHook, type FerretId, type TargetKind, type TargetRef } from '@ferretry/kernel/contract';
import { NonNegativeIntegerSchema, PositiveIntegerSchema } from '@ferretry/std';
import { z } from 'zod';
import { ScopeIdSchema, SecretScopeSchema } from './secret-scopes.ts';
import { SecretNameSchema } from './secrets.ts';

/**
 * The `input.targets` kind (§4.7): how the Vault types an owner's value into a tool's target. A tool plugin provides
 * the hook under its target kind; only Terminals (`terminal`) and Browsers (`page`) may (security path). The facts
 * schemas are today's `protocol/src/lib/input-request.ts`, field for field, with `browser` renamed `page`; they live
 * here because the offering subsystem's contract defines the kind (§4).
 */

export const TARGET_KINDS = ['terminal', 'page'] as const;
export const TargetKindSchema = z.enum(TARGET_KINDS);
export type InputTargetKind = z.infer<typeof TargetKindSchema>;

export const targetKind = (kind: InputTargetKind): TargetKind => kind as string as TargetKind;
export const targetRef = (kind: InputTargetKind, key: string): TargetRef => ({ kind: targetKind(kind), key });

const boundedLine = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .regex(/^[^\p{Cc}\p{Cf}]*$/u, 'must be one line with no control characters');

const Digest = z.string().regex(/^[0-9a-f]{64}$/u, 'a sha-256 digest in lowercase hex');

/** A terminal or page name or id (today's `SurfaceKeySchema`, with the `%terminal:` / `%browser:` prefix stripped). */
export const SurfaceKeySchema = z
  .string()
  .trim()
  .transform(value => value.replace(/^%(?:terminal|browser):/u, ''))
  .pipe(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u, 'not a surface name or id'));

export const InputFieldIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,31}$/u, 'a field id is a short lowercase word: letters, digits and underscores');

export const INPUT_MAX_SECRET_ROWS = 12;
export const SECRET_ROW_WHY_MAX = 120;
export const ROW_LABEL_MAX = 60;
export const ROW_OPTION_MAX = 40;

/**
 * ONE ROW OF A MANY-SECRETS CARD, as the ferret raises it (docs/input-requests.md, "Typed secrets and ordinary rows"). A
 * `secret` row names the secret and where it applies, plus one line on what it is for: the owner types the value and it
 * goes straight to the Vault. An ordinary row (`text`, `yesno`, `one`) is a question whose answer is PLAIN and goes to the
 * ferret; the card says so beside it. Which kind a row is decides how the card draws it; no word of the ferret's can
 * change that.
 */
export const SecretRowSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    id: InputFieldIdSchema,
    kind: z.literal('secret'),
    name: SecretNameSchema,
    scope: SecretScopeSchema.optional(),
    why: boundedLine(SECRET_ROW_WHY_MAX),
  }),
  z.strictObject({ id: InputFieldIdSchema, kind: z.literal('text'), label: boundedLine(ROW_LABEL_MAX) }),
  z.strictObject({ id: InputFieldIdSchema, kind: z.literal('yesno'), label: boundedLine(ROW_LABEL_MAX) }),
  z.strictObject({
    id: InputFieldIdSchema,
    kind: z.literal('one'),
    label: boundedLine(ROW_LABEL_MAX),
    options: z.array(boundedLine(ROW_OPTION_MAX)).min(2).max(12),
  }),
]);
export type SecretRow = z.infer<typeof SecretRowSchema>;

/** The rows of a card must have their own ids, at least one secret, and each `one` row its own distinct options. */
export function secretRowsProblem(rows: readonly SecretRow[]): string | undefined {
  if (new Set(rows.map(row => row.id)).size !== rows.length) return 'each row needs its own id';
  if (!rows.some(row => row.kind === 'secret')) return 'a many-secrets request needs at least one secret row';
  const names = rows.flatMap(row => (row.kind === 'secret' ? [`${row.scope ?? ''}:${row.name}`] : []));
  if (new Set(names).size !== names.length) return 'a secret may be asked for once on a request';
  for (const row of rows)
    if (row.kind === 'one' && new Set(row.options).size !== row.options.length)
      return 'the options of a row must differ';
  return undefined;
}

/** Where a value goes: a terminal, a page, or the Vault's own store (a secure-copy paste, or a card of many secrets). */
const SecretsTargetSchema = z.strictObject({
  kind: z.literal('secrets'),
  /** Fixed: the card has no surface to name; the rows are the whole target. */
  key: z.literal('set'),
  rows: z.array(SecretRowSchema).min(1).max(INPUT_MAX_SECRET_ROWS),
});

/** One sign-in on a ferret's tab as ONE request (`sign-in-run.ts`): the page is the run's own, never named by the ferret here. */
export const SignInRunTargetSchema = z.strictObject({ kind: z.literal('sign-in'), key: z.literal('run') });

/**
 * The targets an ORDINARY request names, exactly as the release before many secrets knew them. The stored ordinary record
 * (`input-requests/`) is judged by THIS union alone, so its stored shape never moved and a step back to that release reads it.
 */
export const OrdinaryTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('terminal'), key: SurfaceKeySchema }),
  z.strictObject({ kind: z.literal('page'), key: SurfaceKeySchema }),
  z.strictObject({
    kind: z.literal('secret'),
    key: SecretNameSchema,
    /**
     * Where the secret applies, as the ferret ASKED (docs/secure-copy.md › Where a copy can go). Absent: the ferret's
     * project if it has one, else the machine. Only a scope: WHICH project or ferret is never a field here, the Vault
     * asks Ferrets and uses the caller's own id, so a ferret's words cannot name a neighbour's.
     */
    scope: SecretScopeSchema.optional(),
  }),
]);

/**
 * The targets of the folder of many-secrets cards (`input-set-requests/`): exactly as that folder was first written. A
 * sign-in is NOT among them, because a release that does not know the kind fails closed on a file it cannot read there.
 */
export const SetTargetSchema = z.discriminatedUnion('kind', [SecretsTargetSchema, ...OrdinaryTargetSchema.options]);

/** Every target a request can name: the ordinary ones, the card of many secrets and a sign-in (each kept in its own folder). */
export const InputTargetSchema = z.discriminatedUnion('kind', [
  SecretsTargetSchema,
  SignInRunTargetSchema,
  ...OrdinaryTargetSchema.options,
]);
export type InputTarget = z.infer<typeof InputTargetSchema>;

// ─── facts ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const InputPaneProofSchema = z.strictObject({
  paneId: z.string().regex(/^%(?:0|[1-9][0-9]*)$/u),
  pid: PositiveIntegerSchema,
  sessionCreated: PositiveIntegerSchema.optional(),
});
export const InputEchoSchema = z.enum(['off', 'on', 'unknown']);
export const InputForegroundSchema = z.strictObject({
  pid: PositiveIntegerSchema,
  pgid: PositiveIntegerSchema,
  comm: boundedLine(64),
  argv: z
    .string()
    .max(200)
    .regex(/^[^\p{Cc}\p{Cf}]*$/u),
});

export const TerminalFactsSchema = z.strictObject({
  kind: z.literal('terminal'),
  paneProof: InputPaneProofSchema,
  foreground: InputForegroundSchema,
  echo: InputEchoSchema,
  cursorRow: NonNegativeIntegerSchema,
  promptLine: z
    .string()
    .max(200)
    .regex(/^[^\p{Cc}\p{Cf}]*$/u),
  promptLineDigest: Digest,
  program: boundedLine(64).optional(),
  recognisedConsumer: z.boolean(),
  canonical: z.boolean().optional(),
  trustedProgram: z.literal(true).optional(),
});
export type TerminalFacts = z.infer<typeof TerminalFactsSchema>;

const PageFieldSchema = z.strictObject({
  tag: boundedLine(32),
  type: boundedLine(32).optional(),
  autocomplete: boundedLine(64).optional(),
  name: boundedLine(128).optional(),
  id: boundedLine(128).optional(),
  inputmode: boundedLine(32).optional(),
  /** The `maxlength` attribute as written (a number's digits): a one-time code is 4 to 8 long. */
  maxlength: boundedLine(8).optional(),
  /** The label the page shows the field under, as the browser read it: the page's own word for what it asks. */
  label: boundedLine(128).optional(),
  /** The id and name of the form that owns the field (the form it submits with), as the browser read them. */
  formId: boundedLine(128).optional(),
  formName: boundedLine(128).optional(),
  /** Where that form sends what is typed: its action (or the default submit button's `formaction`) as origin + path, with query and fragment redacted. */
  formAction: boundedLine(256).optional(),
  /** SHA-256 of the full canonical destination, including query and fragment; raw bytes stay daemon-side. */
  formActionDigest: Digest.optional(),
  /** Fingerprint of the full parsed origin, independent of the bounded display. */
  formActionOriginDigest: Digest.optional(),
});

export const PageFieldFactsSchema = z.strictObject({
  fieldId: InputFieldIdSchema,
  frameOrigin: boundedLine(256),
  frameId: boundedLine(128),
  /** The DevTools frame (Page frame tree) the node's document is in, and that frame's loader: a move or a replaced document differs. */
  ownerFrame: boundedLine(128).optional(),
  ownerLoader: boundedLine(128).optional(),
  /** What the browser could not read about the field (label, form, frame): absent is not unreadable, and unreadable is never proved. */
  unread: z.literal(true).optional(),
  backendNodeId: PositiveIntegerSchema,
  field: PageFieldSchema,
  box: z.strictObject({
    x: z.number().finite(),
    y: z.number().finite(),
    w: z.number().finite().nonnegative(),
    h: z.number().finite().nonnegative(),
  }),
  visible: z.boolean(),
  covered: z.literal(true).optional(),
});
export type PageFieldFacts = z.infer<typeof PageFieldFactsSchema>;

/** What a ferret may RAISE as one request of values: it asks for at most this many. */
export const INPUT_MAX_FIELDS = 4;
/**
 * What the Vault may SEE on a page: as many boxes as the longest split code a sign-in step names (the same number
 * `SignInPageStep` allows), so a code of six small boxes parses. A look at more than this is refused; what a ferret may
 * raise stays at `INPUT_MAX_FIELDS`.
 */
export const INPUT_MAX_PAGE_FIELDS = 12;
export const PageChallengeProviderSchema = z.enum([
  'cloudflare',
  'recaptcha',
  'hcaptcha',
  'google',
  'datadome',
  'arkose',
  'perimeterx',
  'other',
]);

export const PageFactsSchema = z.strictObject({
  kind: z.literal('page'),
  pageId: boundedLine(128),
  /** Daemon-minted page lifetime; worker-local ids may repeat after a restart. */
  pageLifetime: boundedLine(128).optional(),
  origin: boundedLine(256),
  secure: z.boolean(),
  navigationId: boundedLine(128),
  fields: z.array(PageFieldFactsSchema).min(1).max(INPUT_MAX_PAGE_FIELDS),
  challenge: z.strictObject({ provider: PageChallengeProviderSchema }).optional(),
});
export type PageFacts = z.infer<typeof PageFactsSchema>;

export const SecretStoreFactsSchema = z.strictObject({
  kind: z.literal('secret'),
  name: SecretNameSchema,
  exists: z.boolean(),
  /** Where the Vault resolved it (docs/secure-copy.md): absent is the machine. `scopeId` names the project or ferret. */
  scope: z.enum(['project', 'ferret']).optional(),
  scopeId: ScopeIdSchema.optional(),
});

/** What the daemon saw for the secret rows of a many-secrets card: for each, whether the scoped name already holds a value. */
export const SecretSetFactsSchema = z.strictObject({
  kind: z.literal('secrets'),
  rows: z
    .array(
      z.strictObject({
        id: InputFieldIdSchema,
        name: SecretNameSchema,
        exists: z.boolean(),
        scope: z.enum(['project', 'ferret']).optional(),
        scopeId: ScopeIdSchema.optional(),
        /** A computer-wide value of this name exists and this narrower one will hide it for these ferrets. */
        hides: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(INPUT_MAX_SECRET_ROWS),
});

/** WHAT THE DAEMON SAW at the target, drawn large on the card; re-observed before it types. */
export const InputTargetFactsSchema = z.discriminatedUnion('kind', [
  TerminalFactsSchema,
  PageFactsSchema,
  SecretStoreFactsSchema,
  SecretSetFactsSchema,
]);
export type InputTargetFacts = z.infer<typeof InputTargetFactsSchema>;

/**
 * WHY THE DAEMON MAY NOT TYPE A ONE-TIME CODE IT MADE into these fields of what it saw, or `undefined` when it may. A
 * code it makes is a second factor typed by the machine itself, so where it lands is not the owner's call on a flag:
 *
 * - never into the secret store, and never before the daemon has looked at the target again;
 * - a page: only on https, into a field the browser reported visible and uncovered, in the page's own frame (a frame
 *   from another origin could be anyone's), so the code goes exactly where the matched sign-in signs in;
 * - a terminal: the card's one prompt, whose key (`tool@host` of a PROVED program in line mode) the sign-in matched.
 *
 * Fixed sentences only: they reach the owner and the log. ONE rule, ONE owner: the Vault's tap path and Accounts'
 * grant matcher both run this function (Accounts imports it from the contract), so the two can never disagree about
 * where a code may be typed.
 */
export function codeTargetProblem(
  facts: InputTargetFacts | undefined,
  fieldIds: readonly string[],
): string | undefined {
  if (facts === undefined) return 'Ferretry is looking at the target again';
  if (facts.kind === 'secret' || facts.kind === 'secrets') return 'a code Ferretry makes is typed only into a sign-in';
  if (facts.kind === 'terminal') return undefined;
  if (!facts.secure) return 'the page is not https';
  for (const id of fieldIds) {
    const found = facts.fields.find(field => field.fieldId === id);
    if (found === undefined || !found.visible) return 'Ferretry cannot see the code field on the page';
    if (found.covered === true) return 'something on the page covers the code field';
    if (found.frameOrigin !== facts.origin) return 'the code field is inside a frame from another site';
  }
  return undefined;
}

// ─── the adapter ──────────────────────────────────────────────────────────────────────────────────────────────────

/** A program proved to be reading the target (today's `ProfileProgram`). */
export interface ProfileProgram {
  readonly name: string;
  readonly path: string;
}

/** Today's `ObserveResult`. */
export type ObserveResult<F extends InputTargetFacts = InputTargetFacts> =
  | {
      readonly ok: true;
      readonly facts: F;
      readonly names?: readonly string[];
      readonly codeProgram?: true;
      readonly profileProgram?: ProfileProgram;
      /**
       * The target is a page that is NOT on the machine's shared browser profile (a secure ferret's throwaway page, an incognito
       * page): no saved sign-in may be offered for it, typed by name, or filled under a plan line or a standing rule. Only the
       * owner's own typing reaches it. Set by the browser from the page's profile scope, never from anything the agent said.
       */
      readonly noSavedSignIns?: true;
      /** A re-find only: several elements could be the field, so these facts are what the card SHOWS and are never typed into. */
      readonly ambiguous?: true;
    }
  | { readonly ok: false; readonly reason: 'target_gone' | 'unsupported' };

/** A provider whose own sign-in page shows a push number (today's `push-number.ts`). */
export type PushNumberProvider = 'okta' | 'microsoft' | 'google' | 'duo';

/**
 * One look at a page for the number a push approval shows (today's `BrowserPushNumberRead`, docs/input-requests.md,
 * "Approve on your phone"), as the BROWSER answers it: where the page is (its origin and document, read before and
 * after the look), which provider's challenge the document is when one's document test held, and the number when one
 * was found. The reader decides whether to believe it (the origin and the session's scripts); the browser only reads.
 */
export interface PushNumberRead {
  /** `scheme://host[:port]` of the page, from the browser. */
  readonly origin: string;
  /** The document the look was made in, read before it; a different one after is `missing: 'changed'`. */
  readonly navigationId: string;
  /** The provider whose challenge this document is, when its document test held (with or without a number). */
  readonly provider?: PushNumberProvider;
  /** The number: 1 to 6 digits, from the provider's own view, visible and no one can type into, in the main frame. */
  readonly number?: { readonly value: string; readonly from: PushNumberProvider; readonly frameOrigin: string };
  /** Why there is no number: none recognised, or the page changed meanwhile. */
  readonly missing?: 'none-found' | 'changed';
}

/** Today's `TypeResult`. */
export type TypeResult = 'typed' | 'target_gone' | 'target_changed' | 'uncertain' | 'guard_refused' | 'reader_changed';

/** One card field as the adapter is asked to find it: a page field names its element (selector or snapshot ref). */
export interface InputTargetField {
  readonly id: string;
  readonly element?:
    | { readonly kind: 'selector'; readonly selector: string }
    | { readonly kind: 'ref'; readonly ref: string };
}

/** One value to type. Held only for the write; never logged, never kept. */
export interface InputFieldValue {
  readonly field: string;
  readonly text: string;
}

/** Today's `TypeOptions`. */
export interface TypeOptions {
  readonly codeProgram?: boolean;
  readonly profileProgram?: ProfileProgram;
  readonly armClear?: boolean | 'try';
  readonly armed?: (armed: boolean) => void;
  /** Asked synchronously right before the write; false types nothing. */
  readonly proceed?: () => boolean;
  /**
   * Installs a sealed paste's protection from INSIDE the target's own write turn, after every check that can refuse and
   * before the first byte: `origins` are the document and frame origins the target reports now (empty for a terminal). It
   * throws when it cannot protect, and the target then types nothing.
   */
  readonly protect?: (where: { readonly origins: readonly string[] }) => void;
  readonly reprove?: boolean;
  /**
   * A secure paste's takeover check, asked INSIDE the target's own turn (the page's queue) right before the write, after
   * every other check. A sentence refuses: nothing is typed and the target answers `guard_refused`. It exists because a
   * person can take a page over while the write waits its turn, and nothing the Vault looked at earlier can see that.
   */
  readonly refuse?: () => Promise<string | undefined>;
}

/** A picture of the target for the card (a page only; a terminal's card draws its own text). */
export interface InputShot {
  readonly pngBase64: string;
  readonly clip: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

/** What a page is asked to check and empty before a hold ends (today's `ClearJob`). */
export interface ClearJob {
  readonly navigationId: string;
  readonly fields: readonly { readonly frameId: string; readonly backendNodeId: number }[];
}
export type ClearOutcome = 'cleared' | 'moved' | 'unknown';

/**
 * The value of `input.targets:<kind>` (§4.7; today's `InputTargetPort`): `observe` (the facts the card shows),
 * `refind`, `type` (one write into the observed field, under the binding check), `arm` (clear-on-leave where it can,
 * today's `clear`). The rest are today's optional page abilities. Every call names the ferret the card is for.
 */
export interface InputTargetAdapter {
  /** What it can mask: `text`, terminal `cells`, or `pixels` (cannot mask; always the full hold). */
  readonly masking: 'text' | 'cells' | 'pixels';
  observe(ferret: FerretId, target: InputTarget, fields: readonly InputTargetField[]): Promise<ObserveResult>;
  refind?(
    ferret: FerretId,
    target: InputTarget,
    fields: readonly InputTargetField[],
    expected: InputTargetFacts,
  ): Promise<ObserveResult>;
  type(
    ferret: FerretId,
    target: InputTarget,
    values: readonly InputFieldValue[],
    submit: boolean,
    expected: InputTargetFacts,
    options?: TypeOptions,
  ): Promise<TypeResult>;
  arm?(ferret: FerretId, target: InputTarget, job: ClearJob): Promise<ClearOutcome>;
  shoot?(ferret: FerretId, target: InputTarget, facts: InputTargetFacts): Promise<InputShot | undefined>;
  document?(ferret: FerretId, key: string): Promise<string | undefined>;
  /**
   * The login observer's looks after a submit (today's `InputLoginProbe` over a page's and a terminal's own reads):
   * `where` is a page's document and host now; `text` is what a ferret's read of the target could return (a page's text,
   * a terminal's screen), which the Vault only searches for the typed values and never keeps; `promptLine` is a
   * terminal's line at its cursor. Each is pinned to `surfaces`, the names the typed-into target had: another surface
   * under the key answers nothing. An adapter that offers none leaves every sign-in fact unknown.
   */
  where?(
    ferret: FerretId,
    key: string,
    surfaces: readonly string[],
  ): Promise<{ readonly navigationId: string; readonly host: string } | undefined>;
  text?(ferret: FerretId, key: string, surfaces: readonly string[]): Promise<string | undefined>;
  /**
   * A terminal's screen and the rows above it, for the daemon's own look only (Accounts' device codes): never published, and
   * pinned to `surfaces` as the others are. Offered by a terminal adapter alone.
   */
  screen?(ferret: FerretId, key: string, surfaces: readonly string[]): Promise<string | undefined>;
  promptLine?(ferret: FerretId, key: string, surfaces: readonly string[]): Promise<string | undefined>;
  probe?(
    ferret: FerretId,
    target: InputTarget,
    facts: InputTargetFacts,
    fieldIds: readonly string[],
  ): Promise<'hidden' | 'shown' | 'aborted'>;
  /**
   * Phone approval's look (today's `PageInputTarget.pushNumber`): the push number the ferret's page `key` shows now,
   * read in the page's own queue from a provider's own challenge view only, never an element a ferret points at, with
   * the page's id so a page opened again under the name is told apart. Nothing when the page is gone or this target
   * cannot read one. Accounts' phone approval reaches the page through this, not through a Browsers import.
   */
  pushNumber?(
    ferret: FerretId,
    key: string,
  ): Promise<{ readonly pageId: string; readonly read: PushNumberRead } | undefined>;
}

export const InputTargets = defineHook('input.targets', {
  mode: 'provide',
  key: TargetKindSchema,
  value: z.custom<InputTargetAdapter>(),
  takers: ['terminals', 'browsers'],
});
