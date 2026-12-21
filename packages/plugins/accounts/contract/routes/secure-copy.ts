import { z } from 'zod';
import { BrowserRefSchema } from './foreign.ts';
import { canonicalJson } from '@ferretry/std';
import { NonNegativeIntegerSchema } from '@ferretry/std';
import { InstantSchema } from './foreign.ts';
import { sha256Hex } from './sha256.ts';
import {
  INPUT_MAX_EXPIRY_SECONDS,
  INPUT_PROMPT_MAX_LENGTH,
  InputSubmitModeSchema,
  SecretNameSchema,
  ScopeIdSchema,
  SecretScopeSchema,
  SurfaceKeySchema,
} from '@ferretry/core-vault/contract';
import { AccountIdSchema, CopySaveIdSchema } from '../wire.ts';

/**
 * SECURE COPY: a value the agent asked the daemon to capture and may only ever name (docs/secure-copy.md).
 *
 * The agent says WHERE a value is — a page element, the page's clipboard after the page's own Copy button, or
 * what a command prints — and the daemon reads it into memory under a handle, `sealed:<name>`. The agent is
 * told what the daemon saw about it (where it came from, how long it is, when it lapses), never the value.
 * Pasting it is an input request whose value comes from the handle (docs/input-requests.md).
 *
 * ## NO SCHEMA HERE HAS A FIELD FOR THE VALUE
 *
 * A capture request, a copy's description and a listing say where a value came from and what became of it.
 * `tests/unit/secure-copy.test.ts` fails if any of them gains a field named or shaped like a value. The one
 * value-adjacent fact is `length`: the brief makes it visible so the agent can tell a capture caught
 * something, and it is a count, never a prefix, a digest or a character class.
 */

/** How long a copy lives when the agent names no time, and the most it may ask for. */
export const COPY_DEFAULT_LIFETIME_SECONDS = 3_600;
export const COPY_MAX_LIFETIME_SECONDS = 14_400;
/** How long a copy stays masked after it is discarded or lapses: it may still be on a screen it was pasted to. */
export const COPY_AFTER_MASK_SECONDS = 600;
/** Per session: copies alive at once, and captures an hour. */
export const COPY_MAX_LIVE_PER_SESSION = 10;
export const COPY_MAX_CAPTURES_PER_HOUR = 20;
/** The longest value a copy holds, in UTF-8 bytes. */
export const COPY_VALUE_MAX_BYTES = 16_384;
/** The shortest value a copy holds: a shorter one would be masked wherever it appears and read as "seen" by chance. */
export const COPY_VALUE_MIN_CHARS = 4;
/** A command capture: at most this many arguments, each this long, and this long to run. */
export const COPY_COMMAND_MAX_ARGS = 64;
const COPY_COMMAND_MAX_ARG_CHARS = 4_096;
export const COPY_COMMAND_DEFAULT_TIMEOUT_SECONDS = 30;
const COPY_COMMAND_MAX_TIMEOUT_SECONDS = 60;
/** What a command printed on stderr, masked, that the agent is handed back so it can tell why it failed. */
export const COPY_STDERR_MAX_CHARS = 2_048;
/** The prefix a handle is written with. */
const COPY_HANDLE_PREFIX = 'sealed:';

const boundedLine = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .regex(/^[^\p{Cc}\p{Cf}]*$/u, 'must be one line with no control characters');

/** A copy's name, chosen by the agent: a lowercase letter, then lowercase letters, digits, `_` or `-`. */
const COPY_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,39}$/u;
export const CopyNameSchema = z
  .string()
  .regex(COPY_NAME_PATTERN, 'a copy name is a lowercase letter, then up to 39 lowercase letters, digits, _ or -');
export type CopyName = z.infer<typeof CopyNameSchema>;

/** How a call names an existing copy: `sealed:<name>` as the agent was told it, or the bare name. */
export const CopyHandleSchema = z
  .string()
  .trim()
  .transform(value => (value.startsWith(COPY_HANDLE_PREFIX) ? value.slice(COPY_HANDLE_PREFIX.length) : value))
  .pipe(CopyNameSchema);

/** The handle an agent is told to write for a copy. */
export const copyHandle = (name: CopyName): string => `${COPY_HANDLE_PREFIX}${name}`;

/** What part of an element is read: its visible text, a form field's current value, or one attribute. */
const CopyElementPartSchema = z.enum(['text', 'value', 'attribute']);
export type CopyElementPart = z.infer<typeof CopyElementPartSchema>;

/**
 * WHERE THE VALUE IS, as the agent says it. Nothing here was observed: the daemon reads the element, the
 * clipboard or the command's output itself, and records where it really came from.
 *
 * - `browser`: one element of a page the agent may act on, by `ref` (from a snapshot) or `selector`.
 * - `clipboard`: the page's clipboard, read after the agent pressed the page's own Copy button. Only the
 *   agent browser's own clipboard, for that page's origin; never this computer's system clipboard.
 * - `command`: a program the daemon runs (no shell) with the session's folder as its working folder. Its
 *   stdout is the value; it is never handed back.
 */
export const CopySourceSchema = z.discriminatedUnion('kind', [
  z
    .strictObject({
      kind: z.literal('browser'),
      key: SurfaceKeySchema,
      ref: BrowserRefSchema.optional(),
      selector: boundedLine(512).optional(),
      read: CopyElementPartSchema.default('text'),
      attribute: z
        .string()
        .regex(/^[A-Za-z_:][A-Za-z0-9_:.-]{0,63}$/u, 'an attribute name')
        .optional(),
    })
    .superRefine((source, context) => {
      if ((source.ref === undefined) === (source.selector === undefined))
        context.addIssue({ code: 'custom', message: 'name the element by ref or by selector, exactly one' });
      if ((source.read === 'attribute') !== (source.attribute !== undefined))
        context.addIssue({ code: 'custom', message: 'read "attribute" names an attribute, and only then' });
    }),
  z.strictObject({ kind: z.literal('clipboard'), key: SurfaceKeySchema }),
  z.strictObject({
    kind: z.literal('command'),
    /** The program and its arguments, run as they are: no shell, so no `|`, `$()` or globbing. */
    argv: z.array(z.string().min(1).max(COPY_COMMAND_MAX_ARG_CHARS)).min(1).max(COPY_COMMAND_MAX_ARGS),
    /** Absolute, or relative to the session's own folder (the default). */
    cwd: z.string().trim().min(1).max(1_024).optional(),
    timeoutSeconds: z.number().int().min(1).max(COPY_COMMAND_MAX_TIMEOUT_SECONDS).optional(),
    /** Drop leading and trailing white space (a token's trailing newline): on by default. */
    trim: z.boolean().optional(),
  }),
]);
export type CopySource = z.infer<typeof CopySourceSchema>;

/** `secure.copy`: capture a value under a name. */
export const CopyCaptureSchema = z.strictObject({
  name: CopyNameSchema,
  source: CopySourceSchema,
  expiresInSeconds: z.number().int().min(60).max(COPY_MAX_LIFETIME_SECONDS).optional(),
});
export type CopyCapture = z.infer<typeof CopyCaptureSchema>;

/**
 * WHERE A COPY CAME FROM, as the daemon saw it: the page's origin (from the browser, never the agent) or the
 * program's base name. Never the arguments, never a URL path.
 */
export const CopyOriginSchema = z.strictObject({
  kind: z.enum(['browser', 'clipboard', 'command']),
  /** `scheme://host[:port]` of the page, for a page or clipboard copy. */
  origin: boundedLine(256).optional(),
  /** The program's base name, for a command copy. */
  program: boundedLine(64).optional(),
  /**
   * The file that ran, for a command copy: found by the daemon on the command's PATH, so the owner sees WHICH
   * `vercel` printed the value (`/usr/local/bin/vercel`, or one in a folder the ferret could have written to).
   */
  path: boundedLine(1024).optional(),
  /**
   * The account the daemon (and every ferret) runs as could change that file or put another in its place: its
   * file or its folder is writable. A pre-approval rule never matches such a program; the owner is asked.
   */
  replaceable: z.literal(true).optional(),
  /**
   * A page copy of a form field's VALUE: whatever was typed into it, by the agent too, so it says nothing about
   * the page that holds it. A pre-approval rule never matches it; the owner is asked.
   */
  editable: z.literal(true).optional(),
  /** The surface it was read from, for a page or clipboard copy. */
  surface: SurfaceKeySchema.optional(),
});
export type CopyOrigin = z.infer<typeof CopyOriginSchema>;

/**
 * Whether the agent may ALREADY have seen the value before it was sealed, said honestly:
 * - `transcript`: the daemon looked for the value in the session's own transcript when it captured it.
 *   `found` means it is in the agent's context and is NOT protected; `clean` means it was not in the part of
 *   the transcript the daemon read; `unknown` means the transcript could not be read.
 * - `pageReadBeforeCapture`: the agent read, screenshotted or evaluated this page since it last navigated.
 */
const CopyExposureSchema = z.strictObject({
  transcript: z.enum(['clean', 'found', 'unknown']),
  pageReadBeforeCapture: z.boolean().optional(),
});
export type CopyExposure = z.infer<typeof CopyExposureSchema>;

/** Where a copy stands. Only `live` can be pasted. A daemon restart lets go of every copy: it is then not listed at all. */
const CopyStateSchema = z.enum(['live', 'discarded', 'expired']);
export type CopyState = z.infer<typeof CopyStateSchema>;

/**
 * EVERYTHING AN AGENT IS EVER TOLD ABOUT A COPY. `length` is in characters; `lines` counts line breaks plus
 * one. A command copy also says how the command ended and what it printed on stderr, masked.
 */
export const CopyMetaSchema = z.strictObject({
  handle: z.string().regex(/^sealed:[a-z][a-z0-9_-]{0,39}$/u),
  name: CopyNameSchema,
  from: CopyOriginSchema,
  length: NonNegativeIntegerSchema,
  lines: NonNegativeIntegerSchema,
  capturedAt: InstantSchema,
  expiresAt: InstantSchema,
  state: CopyStateSchema,
  exposure: CopyExposureSchema,
  /** How many times it has been pasted. */
  uses: NonNegativeIntegerSchema,
});
export type CopyMeta = z.infer<typeof CopyMetaSchema>;

/** How a command capture ended, for the agent to act on: never stdout. */
export const CopyCommandReportSchema = z.strictObject({
  outcome: z.enum(['exited', 'timeout', 'spawn_failed']),
  exitCode: z.number().int().optional(),
  /** stderr through the vault redactor and with the would-be value masked, cut to {@link COPY_STDERR_MAX_CHARS}. */
  stderr: z.string().max(COPY_STDERR_MAX_CHARS).optional(),
});
export type CopyCommandReport = z.infer<typeof CopyCommandReportSchema>;

/** The marker a copy is masked with wherever the daemon scrubs text. */
export const copyMask = (name: CopyName): string => `[sealed:${name}]`;

// ── Pasting, and approving pastes in advance ───────────────────────────────────────────────────────────

/** How long a pre-approval rule may live, how many pastes one may allow, and how many rules the daemon keeps. */
const COPY_RULE_MAX_LIFETIME_SECONDS = 30 * 24 * 3_600;
const COPY_RULE_MAX_COUNT = 100;
export const COPY_MAX_RULES = 50;
/** A plan card: at most this many planned pastes, each said in at most this many characters, waiting this long. */
export const COPY_PLAN_MAX_ITEMS = 10;
export const COPY_PLAN_WHY_MAX_CHARS = 140;
export const COPY_PLAN_DEFAULT_LIFETIME_SECONDS = 7_200;
/** The longest an agent may ask a plan's rules to last; a longer route is the owner's to add as a rule. */
export const COPY_PLAN_MAX_LIFETIME_SECONDS = 86_400;

/** A program as the daemon names it: a base name, no path. tmux reports at most 15 characters of it on Linux. */
const ProgramSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._+-]+$/u, 'a program base name, like vercel or gh');
/** `scheme://host[:port]`, as the browser reports a page's origin. */
const OriginSchema = z
  .string()
  .max(256)
  .regex(/^https?:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/u, 'an origin, like https://github.com');
const SecretStoreNameSchema = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/u, 'a secret name, like VERCEL_TOKEN');

/** Where a paste's value comes FROM, as a rule or a plan names it: a program, or a page's origin. */
export const CopyRouteFromSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('command'), program: ProgramSchema }),
  z.strictObject({ kind: z.literal('browser'), origin: OriginSchema }),
  z.strictObject({ kind: z.literal('clipboard'), origin: OriginSchema }),
]);
export type CopyRouteFrom = z.infer<typeof CopyRouteFromSchema>;

/**
 * Where a paste GOES: the program reading a terminal, a page's origin, or a secret-store name. A rule for the
 * secret store names the EXACT secret: no rule can write a secret it does not name (docs/secure-copy.md).
 */
export const CopyRouteToSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('terminal'), program: ProgramSchema }),
  z.strictObject({ kind: z.literal('browser'), origin: OriginSchema }),
  z
    .strictObject({
      kind: z.literal('secret'),
      name: SecretStoreNameSchema,
      /** Absent is the MACHINE: a rule never covers a place it does not name (a project or one ferret, with its id). */
      scope: z.enum(['project', 'ferret']).optional(),
      scopeId: ScopeIdSchema.optional(),
    })
    .superRefine((to, context) => {
      if ((to.scope === undefined) !== (to.scopeId === undefined))
        context.addIssue({
          code: 'custom',
          message: 'a project or ferret rule names its id; a machine rule names neither',
        });
    }),
]);
export type CopyRouteTo = z.infer<typeof CopyRouteToSchema>;

/** Who approved a rule or answered a plan: the owner at the machine, or a paired device. */
export const RuleOwnerSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('host') }),
  z.strictObject({ kind: z.literal('device'), deviceId: boundedLine(128) }),
]);

const RuleIdSchema = z.string().regex(/^[0-9a-f]{32}$/u, 'a 128-bit hex id');
export const CopyPlanIdSchema = z.string().regex(/^[0-9a-f]{32}$/u, 'a 128-bit hex id');

/**
 * A PRE-APPROVAL RULE: the owner allowed, in advance, pastes from this source to this destination. Matched on
 * what the DAEMON observed (the copy's program or origin, the destination's program or origin), never on the
 * agent's words. Each paste it allows is still raised, audited and shown in the log.
 */
export const PasteRuleSchema = z.strictObject({
  id: RuleIdSchema,
  from: CopyRouteFromSchema,
  to: CopyRouteToSchema,
  /** Only this session's pastes, or any session's. */
  sessionId: boundedLine(128).optional(),
  expiresAt: InstantSchema.optional(),
  /** Pastes it still allows; absent means no count. */
  remaining: z.number().int().min(0).max(COPY_RULE_MAX_COUNT).optional(),
  used: NonNegativeIntegerSchema,
  createdAt: InstantSchema,
  createdBy: RuleOwnerSchema,
  /** The plan card it came from, when the ferret asked first. */
  plan: CopyPlanIdSchema.optional(),
});
export type PasteRule = z.infer<typeof PasteRuleSchema>;

/** `POST /v1/copy-rules`: the owner approves a route in advance. */
export const PasteRuleCreateSchema = z.strictObject({
  from: CopyRouteFromSchema,
  to: CopyRouteToSchema,
  sessionId: boundedLine(128).optional(),
  expiresInSeconds: z.number().int().min(60).max(COPY_RULE_MAX_LIFETIME_SECONDS).optional(),
  count: z.number().int().min(1).max(COPY_RULE_MAX_COUNT).optional(),
});
export type PasteRuleCreate = z.infer<typeof PasteRuleCreateSchema>;

/**
 * The owner's secure-copy settings, kept beside the rules. `allowProfileTargets` ("Copy rules may target programs in
 * my own profile", owner decision !A182): a `terminal:<program>` rule may also match a program reached through the
 * owner's own Nix profile (`~/.nix-profile`), which every process running as the owner, every ferret included, can
 * change. OFF unless the owner turns it on; turning it on LOOSENS, so a remote device needs a passkey for it.
 */
export const PasteRuleSettingsSchema = z.strictObject({ allowProfileTargets: z.boolean() });
export type PasteRuleSettings = z.infer<typeof PasteRuleSettingsSchema>;
export const DEFAULT_PASTE_RULE_SETTINGS: PasteRuleSettings = { allowProfileTargets: false };

/** `GET /v1/copy-rules`. */
export const PasteRuleListSchema = z.strictObject({ rules: z.array(PasteRuleSchema).max(COPY_MAX_RULES) });
export type PasteRuleList = z.infer<typeof PasteRuleListSchema>;

/**
 * `GET /v1/copy-rules/settings`: the settings and the rules a program from the owner's profile could stand for. A route
 * of its own, so the rules list an older app parses strictly is unchanged; an app that gets no answer from an older
 * daemon shows no setting and no badge.
 */
export const PasteRuleSettingsViewSchema = z.strictObject({
  settings: PasteRuleSettingsSchema,
  /**
   * The terminal rules a program from the owner's own profile COULD satisfy: no root-controlled folder holds that
   * program, and it is no password or code program. Each is shown as "your profile — a ferret could swap this
   * program". Worked out when asked, never stored.
   */
  profileRules: z.array(RuleIdSchema).max(COPY_MAX_RULES),
});
export type PasteRuleSettingsView = z.infer<typeof PasteRuleSettingsViewSchema>;

/**
 * Programs that run whatever they read: a shell or an interpreter. A rule that pastes into one hands the value to
 * whatever the ferret typed before it, so the rule editor and `fy copy rules add` warn about it.
 */
const RUNS_WHAT_IT_READS = new Set([
  'bash',
  'sh',
  'ash',
  'dash',
  'ksh',
  'mksh',
  'csh',
  'tcsh',
  'zsh',
  'fish',
  'nu',
  'xonsh',
  'elvish',
  'pwsh',
  'powershell',
  'busybox',
  'node',
  'bun',
  'deno',
  'perl',
  'ruby',
  'irb',
  'php',
  'lua',
  'luajit',
  'tclsh',
  'wish',
  'expect',
  'awk',
  'gawk',
  'R',
  'julia',
  'ghci',
  'osascript',
]);

/** Whether a rule's terminal program is a shell or an interpreter (`python`, `python3.12`, `pypy3` too). */
export const runsWhatItReads = (program: string): boolean => {
  const trimmed = program.trim();
  const name = trimmed.toLowerCase();
  return RUNS_WHAT_IT_READS.has(trimmed) || RUNS_WHAT_IT_READS.has(name) || /^(?:python|pypy)[0-9.]*$/u.test(name);
};

/** What the rule editor and the CLI say about such a rule. */
export const RUNS_WHAT_IT_READS_WARNING = 'This program runs whatever it reads: a paste into it can run as a command.';

// ── Making a paste rule: staged, then a passkey bound to it (owner decision !A244) ─────────────────────

/**
 * A STAGED PASTE RULE (`prs_` and 24 hex digits): one paste rule the owner is making or widening, waiting for its
 * passkey, held in the daemon's memory only. A passkey proof for `approve-paste-rule` is bound to exactly one
 * ({@link pasteRuleApprovalSubject}), so it cannot be spent on another rule. A step-up names it.
 */
export const PasteRuleStageIdSchema = z
  .string()
  .regex(/^prs_[0-9a-f]{24}$/u, 'a staged paste rule is prs_ and 24 hex digits');
export type PasteRuleStageId = z.infer<typeof PasteRuleStageIdSchema>;

/** Where the app lists the paste rules and one staged at the machine waits for its passkey: said by `fy copy`, verbatim. */
export const PASTE_RULES_SCREEN_PATH = 'Settings › Secure copy › Pastes approved in advance';

/**
 * At most this many stages wait for a passkey at once FROM ONE STAGER (the machine, or one paired device): a new one past
 * it is REFUSED, and no waiting stage is ever dropped to make room (secrev-1334 L2).
 */
export const PASTE_RULE_STAGES_MAX = 8;
/** At most this many stages are listed at once: every stager's cap together. */
const PASTE_RULE_STAGES_LISTED_MAX = 64;

/** Where a value comes from, in plain words: "what gh prints", "text on https://github.com". */
export const pasteFromWords = (from: CopyRouteFrom): string =>
  from.kind === 'command'
    ? `what ${from.program} prints`
    : from.kind === 'browser'
      ? `text on ${from.origin}`
      : `the clipboard of ${from.origin}`;

/** Where a value goes, in plain words: "vercel in a terminal", "a field on https://vercel.com", "the secret NAME". */
export const pasteToWords = (to: CopyRouteTo): string =>
  to.kind === 'terminal'
    ? `${to.program} in a terminal`
    : to.kind === 'browser'
      ? `a field on ${to.origin}`
      : `the secret ${to.name}${to.scope === undefined ? '' : to.scope === 'project' ? ` in project ${to.scopeId ?? ''}` : ` for ferret ${to.scopeId ?? ''}`}`;

/** Who a paste rule covers: any ferret, or one session. */
const pasteWhoWords = (sessionId: string | undefined): string =>
  sessionId === undefined ? 'Any ferret on this machine' : `Session ${sessionId}`;

/** A rule's life in words: "30 days", "2 hours", "45 minutes". */
const lifetimeWords = (seconds: number): string => {
  const [count, unit] =
    seconds % 86_400 === 0
      ? [seconds / 86_400, 'day']
      : seconds % 3_600 === 0
        ? [seconds / 3_600, 'hour']
        : seconds % 60 === 0
          ? [seconds / 60, 'minute']
          : [seconds, 'second'];
  return `${String(count)} ${unit}${count === 1 ? '' : 's'}`;
};

/**
 * The rows a stage is shown with, by the daemon: a rule's From, To, Who, Pastes and Until; for turning on programs in
 * your own profile, one Widens row per rule it widens; then, on every stage, who staged it and when (Staged).
 */
const PasteRuleRowLabelSchema = z.enum(['From', 'To', 'Who', 'Pastes', 'Until', 'Widens', 'Staged']);

const PasteRuleRowSchema = z.strictObject({ label: PasteRuleRowLabelSchema, value: boundedLine(320) });
export type PasteRuleRow = z.infer<typeof PasteRuleRowSchema>;

/**
 * WHAT A STAGED PASTE RULE ALLOWS, in the daemon's words: one plain line and its rows. The daemon builds them from the
 * staged request, and the passkey prompt and `fy copy rules add` show exactly these, so the owner approves what the
 * proof is bound to and nothing a ferret wrote. Pure and total.
 */
export function pasteRuleWords(request: PasteRuleCreate): {
  readonly does: string;
  readonly rows: readonly PasteRuleRow[];
} {
  const who = pasteWhoWords(request.sessionId);
  return {
    does: `Ferretry pastes ${pasteFromWords(request.from)} into ${pasteToWords(request.to)}, for ${who.charAt(0).toLowerCase()}${who.slice(1)}, without asking.`,
    rows: [
      { label: 'From', value: pasteFromWords(request.from) },
      { label: 'To', value: pasteToWords(request.to) },
      { label: 'Who', value: who },
      { label: 'Pastes', value: request.count === undefined ? 'Any number' : `At most ${String(request.count)}` },
      {
        label: 'Until',
        value:
          request.expiresInSeconds === undefined
            ? 'No end: until you remove it'
            : `For ${lifetimeWords(request.expiresInSeconds)} from approval`,
      },
    ],
  };
}

/** Who staged a stage, as its Staged row says it: the machine, or a paired device by its name, and when. */
export type PasteRuleStager =
  | { readonly kind: 'host' }
  | { readonly kind: 'device'; readonly deviceId: string; readonly name?: string | undefined };

/** The Staged row: "At this machine, 2026-11-02 04:31 UTC" or "On Kirin's phone, …", so the owner tells stages apart. */
export const pasteRuleStagedRow = (by: PasteRuleStager, at: string): PasteRuleRow => ({
  label: 'Staged',
  value: `${by.kind === 'host' ? 'At this machine' : `On ${by.name ?? `a paired device (…${by.deviceId.slice(-6)})`}`}, ${at.slice(0, 16).replace('T', ' ')} UTC`,
});

/**
 * WHAT TURNING ON "programs in my own profile" WIDENS (owner decision !A244, secrev-1334 M2), in the daemon's words: one
 * plain line and a Widens row for every paste rule a program from the owner's profile could then satisfy. The proof is
 * bound to exactly that list ({@link canonicalProfileTargets}). Pure and total.
 */
export function profileTargetsWords(widens: readonly Pick<PasteRule, 'from' | 'to'>[]): {
  readonly does: string;
  readonly rows: readonly PasteRuleRow[];
} {
  return {
    does: `Paste rules may then paste into programs from your own profile (~/.nix-profile), which any ferret can swap; it widens ${widens.length === 1 ? 'one paste rule' : `${String(widens.length)} paste rules`} now.`,
    rows: widens.map(rule => ({ label: 'Widens', value: `${pasteFromWords(rule.from)} → ${pasteToWords(rule.to)}` })),
  };
}

/** The one canonical spelling of turning profile targets on, bound to the rules it widens, by id, in order. */
export const canonicalProfileTargets = (widens: readonly string[]): string => {
  const text = canonicalJson({ v: 1, allowProfileTargets: true, widens: [...widens].sort() });
  // A list of ids always has a canonical spelling.
  if (!text.ok) throw new Error(text.reason);
  return text.text;
};

const PROFILE_TARGETS_DOMAIN = 'ferretry.profile-targets.v1';

/**
 * What an `allow-profile-targets` passkey proof is bound to: `sha256("ferretry.profile-targets.v1\0" + stage + "\0" +
 * sha256(canonical))`, its own domain, so it can never stand for a paste rule's proof, nor the reverse.
 */
export const profileTargetsApprovalSubject = (stage: PasteRuleStageId, canonical: string): string =>
  sha256Hex(`${PROFILE_TARGETS_DOMAIN}\0${stage}\0${sha256Hex(canonical)}`);

/** Whether a paste rule's destination runs whatever it reads: the red {@link RUNS_WHAT_IT_READS_WARNING}. */
export const pasteRuleRunsAnything = (to: CopyRouteTo): boolean =>
  to.kind === 'terminal' && runsWhatItReads(to.program);

/** The one canonical spelling of a paste rule request, which its passkey proof is bound to. */
export const canonicalPasteRule = (request: PasteRuleCreate): string => {
  const text = canonicalJson({ v: 1, ...PasteRuleCreateSchema.parse(request) });
  // A parsed request holds only strings and integers, so it always has a canonical spelling.
  if (!text.ok) throw new Error(text.reason);
  return text.text;
};

const PASTE_RULE_DOMAIN = 'ferretry.paste-rule.v1';

/**
 * What an `approve-paste-rule` passkey proof is bound to: `sha256("ferretry.paste-rule.v1\0" + stage + "\0" +
 * sha256(canonical))`. The domain keeps it apart from every other bound act, and the stage keeps one proof from
 * committing another staging of the same rule.
 */
export const pasteRuleApprovalSubject = (stage: PasteRuleStageId, canonical: string): string =>
  sha256Hex(`${PASTE_RULE_DOMAIN}\0${stage}\0${sha256Hex(canonical)}`);

/** What a stage makes: a paste rule (`approve-paste-rule`), or programs in your own profile turned on (`allow-profile-targets`). */
const PasteRuleStageKindSchema = z.enum(['rule', 'profile-targets']);
export type PasteRuleStageKind = z.infer<typeof PasteRuleStageKindSchema>;

/**
 * `POST /v1/copy-rules/stages` (a rule) and `POST /v1/copy-rules/settings/stages` (profile targets on): A CHANGE WAITING
 * FOR ITS PASSKEY. The stage the proof is bound to, what it makes, the daemon's own line and rows of what it allows (who
 * staged it last), and the structured flag the red warning is drawn from. Never a value.
 */
export const PasteRuleStagedSchema = z.strictObject({
  stage: PasteRuleStageIdSchema,
  kind: PasteRuleStageKindSchema,
  does: boundedLine(800),
  rows: z
    .array(PasteRuleRowSchema)
    .min(1)
    .max(COPY_MAX_RULES + 1),
  /** The destination runs whatever it reads: the red {@link RUNS_WHAT_IT_READS_WARNING}. */
  runsAnything: z.boolean(),
  expiresAt: InstantSchema,
});
export type PasteRuleStaged = z.infer<typeof PasteRuleStagedSchema>;

const PasteRuleStageStateSchema = z.enum(['waiting', 'approved', 'denied', 'expired']);
export type PasteRuleStageState = z.infer<typeof PasteRuleStageStateSchema>;

/** `GET /v1/copy-rules/stages/:stage`: where a staged rule stands, and the rule it made once approved. */
export const PasteRuleStageViewSchema = z.strictObject({
  ...PasteRuleStagedSchema.shape,
  state: PasteRuleStageStateSchema,
  rule: RuleIdSchema.optional(),
});
export type PasteRuleStageView = z.infer<typeof PasteRuleStageViewSchema>;

/**
 * `GET /v1/copy-rules/stages`: the stages this caller may answer: a device's own, and the machine's that no other device
 * took (`fy copy rules add`, `fy copy rules profile on`). The machine sees its own.
 */
export const PasteRuleStageListSchema = z.strictObject({
  stages: z.array(PasteRuleStagedSchema).max(PASTE_RULE_STAGES_LISTED_MAX),
});
export type PasteRuleStageList = z.infer<typeof PasteRuleStageListSchema>;

/** `DELETE /v1/copy-rules/stages/:stage`: nothing was approved. */
export const PasteRuleStageDroppedSchema = z.strictObject({ stage: PasteRuleStageIdSchema, dropped: z.literal(true) });
export type PasteRuleStageDropped = z.infer<typeof PasteRuleStageDroppedSchema>;

/** The refusal codes of making a paste rule, each with its one sentence in {@link PASTE_RULE_REFUSAL_WORDS}. */
export const PASTE_RULE_ERROR_CODES = {
  stageNotFound: 'paste_rule_stage_not_found',
  passkeyNeeded: 'paste_rule_passkey_needed',
  profileTargetsPasskeyNeeded: 'profile_targets_passkey_needed',
  profileTargetsChanged: 'profile_targets_changed',
  stagesFull: 'paste_rule_stages_full',
} as const;

export const PASTE_RULE_REFUSAL_WORDS = {
  /** The stage is not waiting: approved, dropped, timed out or never made. */
  paste_rule_stage_not_found:
    'That paste rule is not waiting for a passkey any more: it was approved, dropped or timed out. Add it again.',
  /** `POST /v1/copy-rules` from an app or CLI that does not stage: this daemon makes a rule only with a bound passkey. */
  paste_rule_passkey_needed:
    'Making a paste rule needs your passkey for that one rule: update the Ferretry app or fy, then add it again. Nothing was approved.',
  /** `PUT /v1/copy-rules/settings` turning profile targets ON: that is staged now, with a passkey bound to what it widens. */
  profile_targets_passkey_needed:
    'Letting paste rules use programs in your own profile needs your passkey for that change: update the Ferretry app or fy, then turn it on again. Nothing was changed.',
  /** The paste rules it would widen changed since it was staged, so the proof would not cover them. */
  profile_targets_changed:
    'The paste rules this would widen changed since it was staged, so nothing was changed. Turn it on again to see the new list.',
  /** A stager already has the most stages waiting: the new one is refused, nothing waiting is dropped. */
  paste_rule_stages_full: 'Too many paste rules waiting; approve or drop one first.',
} as const satisfies Record<(typeof PASTE_RULE_ERROR_CODES)[keyof typeof PASTE_RULE_ERROR_CODES], string>;

/** One paste a ferret plans, said before it starts. `why` is the agent's own words, shown as such. */
export const CopyPlanItemSchema = z.strictObject({
  from: CopyRouteFromSchema,
  to: CopyRouteToSchema,
  why: z
    .string()
    .trim()
    .min(1)
    .max(COPY_PLAN_WHY_MAX_CHARS)
    .regex(/^[^\p{Cc}\p{Cf}]*$/u),
});

const CopyPlanStateSchema = z.enum(['pending', 'approved', 'declined', 'expired']);

/**
 * A FERRET'S PLAN of pastes, on one card: the owner ticks the ones it allows, and each becomes a rule for THIS
 * session that allows one paste, until the plan's expiry. Nothing in it is a value.
 */
export const CopyPlanSchema = z.strictObject({
  id: CopyPlanIdSchema,
  sessionId: boundedLine(128),
  agendaItemId: boundedLine(16),
  items: z.array(CopyPlanItemSchema).min(1).max(COPY_PLAN_MAX_ITEMS),
  state: CopyPlanStateSchema,
  raisedAt: InstantSchema,
  expiresAt: InstantSchema,
  /** The items the owner allowed, by index. */
  approved: z
    .array(
      z
        .number()
        .int()
        .min(0)
        .max(COPY_PLAN_MAX_ITEMS - 1),
    )
    .max(COPY_PLAN_MAX_ITEMS)
    .optional(),
});
export type CopyPlan = z.infer<typeof CopyPlanSchema>;

/** `GET /v1/copy-plans`: the plans still waiting. */
const CopyPlanListSchema = z.strictObject({ plans: z.array(CopyPlanSchema).max(100) });
export type CopyPlanList = z.infer<typeof CopyPlanListSchema>;

/** `POST /v1/sessions/:sessionId/copy-plans/:planId/approve`: which items, by index. An empty list declines. */
export const CopyPlanApproveSchema = z.strictObject({
  items: z
    .array(
      z
        .number()
        .int()
        .min(0)
        .max(COPY_PLAN_MAX_ITEMS - 1),
    )
    .max(COPY_PLAN_MAX_ITEMS),
});

// ─── the agent's tool calls (`secure_copy`, `secure_list`, `secure_discard`, `secure_paste`) ──────────────────────────

/** `secure_discard`: let go of a copy now. */
export const SecureDiscardInputSchema = z.strictObject({ handle: CopyHandleSchema });

/** `secure_list` takes nothing. */
export const SecureListInputSchema = z.strictObject({});

/**
 * `secure_paste`: where a copy goes. A terminal the agent opened (the daemon observes what reads it), one field of a page
 * the agent opened (a snapshot's ref or a selector; the daemon observes the field and the page's origin), or the secret
 * store under a name (the daemon observes whether the name already holds a value).
 */
export const SecurePasteInputSchema = z.strictObject({
  handle: CopyHandleSchema,
  to: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('terminal'), name: SurfaceKeySchema }),
    z
      .strictObject({
        kind: z.literal('browser'),
        name: SurfaceKeySchema,
        ref: BrowserRefSchema.optional(),
        selector: boundedLine(512).optional(),
      })
      .superRefine((to, context) => {
        if ((to.ref === undefined) === (to.selector === undefined))
          context.addIssue({ code: 'custom', message: 'name the field by ref or by selector, exactly one' });
      }),
    z.strictObject({
      kind: z.literal('secret'),
      /** Absent: the name suggested from where the copy came from (`suggestedSecretName`); a command copy has none. */
      name: SecretNameSchema.optional(),
      /** Absent: the ferret's project if it has one, else the machine. Which project is never the ferret's word. */
      scope: SecretScopeSchema.optional(),
    }),
    /**
     * Save the copy onto an ACCOUNT, with the owner's one Save (W2-4b). With `account`: a sealed extra field on that
     * account (`field`, default "API key"); an account that is not one the ferret's project uses is refused. Without it: a
     * NEW account of kind "API key" (`name`, default the copy's source host) whose only host is the copy's source host.
     * The host is the DAEMON's, never the ferret's word.
     */
    z
      .strictObject({
        kind: z.literal('account'),
        account: AccountIdSchema.optional(),
        field: boundedLine(40).optional(),
        name: boundedLine(80).optional(),
      })
      .superRefine((to, context) => {
        if (to.account !== undefined && to.name !== undefined)
          context.addIssue({ code: 'custom', message: 'a name is for a new account: leave it out with an account' });
      }),
  ]),
  /** What the paste is for, shown to the owner as the agent's words. */
  prompt: z.string().trim().min(1).max(INPUT_PROMPT_MAX_LENGTH),
  submit: InputSubmitModeSchema.optional(),
  expiresInSeconds: z.number().int().min(30).max(INPUT_MAX_EXPIRY_SECONDS).optional(),
});

// ─── a copy saved onto an account (W2-4b) ─────────────────────────────────────────────────────────────────────────────

/** Where the owner's Save stands. `changed`: the account or its field moved since the card was drawn, so nothing was written. */
const COPY_SAVE_STATES = ['pending', 'saved', 'declined', 'expired', 'changed', 'gone'] as const;
const CopySaveStateSchema = z.enum(COPY_SAVE_STATES);

/**
 * What the owner's Save card is drawn from: the facts the DAEMON recorded, never the ferret's words and never a value.
 * `field.replaces` is amber on the card: the field holds a value now and the save replaces it.
 */
export const CopySaveViewSchema = z.strictObject({
  id: CopySaveIdSchema,
  ferret: boundedLine(128),
  handle: CopyHandleSchema,
  state: CopySaveStateSchema,
  /** The host the copy was read on (`host[:port]`), when it came from a page. */
  from: boundedLine(256).optional(),
  length: NonNegativeIntegerSchema,
  account: z.strictObject({ id: AccountIdSchema.optional(), label: boundedLine(80), isNew: z.boolean() }),
  field: z.strictObject({ label: boundedLine(40), replaces: z.boolean() }),
  /** The browser profile the ferret's project signs in from (its home profile, else the machine's default). */
  profile: boundedLine(32),
  /**
   * What the OWNER may change on the card: the accounts of the ferret's project a copy can land on (the ferret's account is
   * only a suggestion), each with the sealed fields it already holds, and whether a new account may be made. Empty without
   * `secrets.use`, which leaves account names out.
   */
  choices: z.strictObject({
    accounts: z
      .array(
        z.strictObject({
          id: AccountIdSchema,
          label: boundedLine(80),
          /** Every field label the account holds, plain or sealed (never a value): an overwrite is shown for either. */
          fields: z.array(boundedLine(40)).readonly(),
          /** The account revision this card was drawn from; Save names it back and a different one is refused. */
          revision: boundedLine(64),
        }),
      )
      .readonly(),
    canCreate: z.boolean(),
  }),
  raisedAt: InstantSchema,
  expiresAt: InstantSchema,
});
export type CopySaveView = z.infer<typeof CopySaveViewSchema>;

/**
 * `POST /v1/copy-saves/:saveId/save`: the owner's Save, with what they changed on the card. `{}` keeps what the ferret asked.
 * `account` is one of the card's choices, or `'new'` for a new API key account named `name`; `field` is the label.
 */
export const SaveCopyRequestSchema = z.strictObject({
  account: z.union([AccountIdSchema, z.literal('new')]).optional(),
  field: boundedLine(40).optional(),
  name: boundedLine(80).optional(),
  /**
   * The revision of the existing account the card showed (`choices.accounts[].revision`). An existing destination REQUIRES
   * both `account` and `seen`: a Save without them, or with a different revision, is refused and the ask stays pending.
   */
  seen: boundedLine(64).optional(),
});
export type SaveCopyRequest = z.infer<typeof SaveCopyRequestSchema>;

/** `GET /v1/copy-saves`: the saves still waiting for the owner, oldest first. Owner only. */
export const CopySaveListSchema = z.strictObject({ saves: z.array(CopySaveViewSchema).readonly() });
export type CopySaveList = z.infer<typeof CopySaveListSchema>;
