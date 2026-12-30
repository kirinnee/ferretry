/**
 * Runtimes' configuration files (§9.2): `runtimes.yaml` (the default runtime), `runtimes/<name>.yaml`,
 * `profiles/<name>.yaml` and `model-sets/<name>.yaml`. Schemas are today's (`RuntimeSchema`, `ProfileFileSchema`,
 * `ModelSetComponentSchema`, the machine's `defaultRuntime`), with the words of §1: a runtime names a **login**, not a
 * credential. Every file is strict; a raw secret never belongs in one (the kernel's config layer refuses it).
 */
import { RUNTIME_CHANNELS } from '@ferretry/core-ferrets/contract';
import { OWN_ACCOUNT_TOOLS } from '@ferretry/plugin-logins/contract';
import type { LooseningPlace } from '@ferretry/kernel/contract';
import { InstantSchema, ITEM_NAME_PATTERN, NonEmptyStringSchema } from '@ferretry/std';
import { z } from 'zod';
import { loginOfRuntimeName } from './derived-name.ts';
import { RuntimeLabelSchema } from './label.ts';
import { BrowserFirewallFailureSchema, BrowserPortsSettingSchema } from './wire/shared.ts';

/**
 * The name of an item in a collection: ASCII letters and digits in words joined by single dashes. It is the one rule
 * for a profile's, a runtime's and a layer's name, and MCP, Skills, Claude Code and Codex name their items by the very
 * same value: it is declared once, in `@ferretry/std`, and Runtimes re-exports it so its own callers keep one import.
 */
export { ITEM_NAME_PATTERN };

/** A runtime's name: letters, digits and dashes, none at either end (R1). It is the CLI word a person types. */
export const RuntimeNameSchema = z.string().max(64).regex(ITEM_NAME_PATTERN, {
  message: 'use only letters, digits and dashes, starting and ending with a letter or digit',
});

/** A login's id as a runtime names it (Logins owns the grammar: lowercase letters, digits, dashes). */
export const LoginRefSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/u, 'a login id uses only lowercase letters, digits and dashes');

/**
 * A `harness:` word in a runtime or instructions file, as written. ANY non-empty word parses: a typo (`gemni`) must LOAD, so
 * that one file is set aside by name with the shared refusal sentence (`unsupportedHarnessSentence`) and no earlier copy
 * of it stays in effect. Rejecting the word here made the kernel keep the file's last good version, so a runtime edited
 * to a typo went on launching on its old harness. Which words Runtimes has behaviour for is `harness-kind.ts`'s to say.
 */
export const HarnessWordSchema = NonEmptyStringSchema;

/**
 * THE MARK OF AN OWN ACCOUNT: a runtime on one says `harness: kiro-account`, and is Kiro everywhere else. A version that does not know own
 * accounts knows no such tool either, so it REFUSES the runtime by name; with `harness: kiro` it would start it on this computer's own
 * sign-in without a word, and another person's account would pay.
 */
const OWN_ACCOUNT_MARK = '-account';
export const ownAccountWord = (tool: (typeof OWN_ACCOUNT_TOOLS)[number]): string => `${tool}${OWN_ACCOUNT_MARK}`;
/** The tool a marked word stands for; `undefined` for every other word. */
export const toolOfOwnAccountWord = (word: string | undefined): (typeof OWN_ACCOUNT_TOOLS)[number] | undefined =>
  OWN_ACCOUNT_TOOLS.find(tool => word === ownAccountWord(tool));

/** A component's or profile's name: one path segment. */
export const ItemNameSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(value => !/[/\\]/u.test(value) && !value.includes('..') && value.trim() === value, {
    message: 'a name is one word or phrase with no slash',
  });

/** The six component kinds a profile layer may name, as the configuration spells them. */
export const COMPONENT_KINDS = ['instructions', 'mcp', 'skills', 'settings', 'hooks', 'modelSets'] as const;
export type LayerComponentKind = (typeof COMPONENT_KINDS)[number];
export const PROFILE_LAYER_PREFIX = 'profile' as const;

const LAYER_KINDS: readonly string[] = [...COMPONENT_KINDS, PROFILE_LAYER_PREFIX];

/** A layer reference as written: `<kind>/<name>` for a component, `profile/<name>` for a base profile. */
export const LayerReferenceSchema = z.string().check(ctx => {
  const separator = ctx.value.indexOf('/');
  const kind = separator < 0 ? '' : ctx.value.slice(0, separator);
  const name = separator < 0 ? '' : ctx.value.slice(separator + 1);
  if (!LAYER_KINDS.includes(kind) || !ItemNameSchema.safeParse(name).success)
    ctx.issues.push({
      code: 'custom',
      message: `"${ctx.value}" is not a layer — write <kind>/<name> with kind one of ${COMPONENT_KINDS.join(', ')}, or profile/<name>`,
      input: ctx.value,
    });
});

/** `auto`, or a token count at or above the floor (docs/compact-at.md). */
export const COMPACT_AT_MIN_TOKENS = 100_000;
export const CompactAtSchema = z.union([
  z.literal('auto'),
  z
    .number()
    .int()
    .min(COMPACT_AT_MIN_TOKENS, `Compact memory at ${COMPACT_AT_MIN_TOKENS / 1000}k tokens or more.`),
]);

/**
 * `disabled:` on a runtime file (docs/disabling.md). `until` is an instant or a calendar date (the START of that day
 * in UTC); once it has passed the block is gone with no edit.
 */
export const DisabledConfigSchema = z.strictObject({
  reason: z.string().trim().min(1).max(200).optional(),
  until: z
    .string()
    .refine(value => InstantSchema.safeParse(value).success || z.iso.date().safeParse(value).success, {
      message: 'write "until" as a date (2026-11-01) or a time (2026-11-01T09:00:00Z)',
    })
    .optional(),
});
export type DisabledConfig = z.infer<typeof DisabledConfigSchema>;

/**
 * `config/runtimes.yaml`: the one runtime a start uses when nobody names one, the auto-resume switch and the machine's
 * two loopback-port settings (`browserPorts`, `browserFirewallFailure`) that Browsers and Logins read through
 * `machineBrowserPorts()`.
 */
export const RuntimesFileSchema = z.strictObject({
  defaultRuntime: RuntimeNameSchema.optional(),
  /**
   * "Auto-resume after restart" (today's machine.yaml `autoResume`): when the daemon boots it resumes the
   * ferrets that were running when the host went down. Left out = on, as today. Not a held loosening, as today.
   */
  autoResume: z.boolean().optional(),
  /**
   * "Browser ports" (today's machine.yaml `browserPorts`): `random` (left out), `per-user` or three explicit ports. Read when
   * the browser or the login window STARTS. Not a loosening: it changes which loopback ports are used, not what an agent may do.
   */
  browserPorts: BrowserPortsSettingSchema.optional(),
  /**
   * "When the loopback firewall check fails" (today's machine.yaml `browserFirewallFailure`): `warn` (left out) or `refuse`.
   * Not a loosening: it can only make a start stricter.
   */
  browserFirewallFailure: BrowserFirewallFailureSchema.optional(),
  /**
   * Logins whose runtime the owner removed: nothing is derived for them again until a runtime is added on one.
   * Left out or empty = Ferretry derives a runtime for every ready login with none, as before.
   */
  withoutRuntime: z.array(LoginRefSchema).optional(),
});
export type RuntimesFile = z.infer<typeof RuntimesFileSchema>;

/** `config/runtimes/<name>.yaml`: one login and one profile, launched under the file's name (R1). */
export const RuntimeFileSchema = z.strictObject({
  login: LoginRefSchema,
  profile: ItemNameSchema,
  /** For a login that drives both harnesses: which one this runtime runs. Left out: the profile's, else the login's. */
  harness: HarnessWordSchema.optional(),
  /** The shell item this runtime enters (Q18): a ferret enters a shell only when its runtime names one. */
  shell: ItemNameSchema.optional(),
  disabled: DisabledConfigSchema.optional(),
  compactAt: CompactAtSchema.optional(),
  /**
   * How this runtime's ferrets are talked to: `default` (left out) lets the harness choose, `typed` keys words into the pane,
   * `protocol` uses the harness's own streaming protocol. A protocol the harness does not stream is never used (contract/channel.ts).
   * Not a loosening: same login, same spend, same approvals.
   */
  channel: z.enum(RUNTIME_CHANNELS).optional(),
  /** The name shown for this runtime, as the owner typed it. The file name stays its id. */
  label: RuntimeLabelSchema.optional(),
  /** Set when the owner typed this runtime's name (not one an import or the app made); it is then shown as typed. */
  namedByOwner: z.literal(true).optional(),
  /** The source's origin key for this runtime, set by Clone: how a repeat copy finds it again. */
  clonedFromKey: NonEmptyStringSchema.optional(),
});
export type RuntimeFile = z.infer<typeof RuntimeFileSchema>;

/** `config/profiles/<name>.yaml`: an ordered stack of layers, OLDEST FIRST; a newer layer overrides an older one (P2). */
export const ProfileFileSchema = z.strictObject({
  contents: z.array(LayerReferenceSchema).default([]),
  compactAt: CompactAtSchema.optional(),
  clonedFromKey: NonEmptyStringSchema.optional(),
});
export type ProfileFile = z.infer<typeof ProfileFileSchema>;

/** `config/model-sets/<name>.yaml`: model ids and the one a runtime uses when nobody names one (K2, K8). */
export const ModelSetFileSchema = z
  .strictObject({
    models: z.array(NonEmptyStringSchema).min(1),
    default: NonEmptyStringSchema,
    clonedFrom: NonEmptyStringSchema.optional(),
    clonedFromDaemon: NonEmptyStringSchema.optional(),
    clonedFromKey: NonEmptyStringSchema.optional(),
  })
  .check(ctx => {
    const set = ctx.value;
    const seen = new Set<string>();
    set.models.forEach((model, index) => {
      if (seen.has(model))
        ctx.issues.push({
          code: 'custom',
          message: `model "${model}" is listed twice`,
          input: model,
          path: ['models', index],
        });
      seen.add(model);
    });
    if (!set.models.includes(set.default))
      ctx.issues.push({
        code: 'custom',
        message: `default "${set.default}" is not one of this model set's models (${set.models.join(', ')})`,
        input: set.default,
        path: ['default'],
      });
  });
export type ModelSetFile = z.infer<typeof ModelSetFileSchema>;

/**
 * `config/instructions/<name>.yaml`: an instructions component, the text a harness reads as its system guidance
 * (`CLAUDE.md` for Claude Code, `AGENTS.md` for Codex). No other plugin owns these files, so Runtimes does. The text is in
 * the file (`text`), not in a document beside it, so a read is one live read of one file. `harness` narrows it to one
 * harness (K3); absent, every harness gets it.
 */
export const INSTRUCTIONS_TEXT_LIMIT = 200_000;

/**
 * Whether a text holds a NUL or another control character other than tab, newline and carriage return: bytes no person
 * types into guidance, which a harness would read as part of the instructions or choke on.
 */
export const holdsControlCharacter = (text: string): boolean =>
  [...text].some(character => {
    const code = character.codePointAt(0) ?? 0;
    return (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f;
  });

export const InstructionsFileSchema = z.strictObject({
  description: z.string().optional(),
  text: z
    .string()
    .min(1)
    .max(INSTRUCTIONS_TEXT_LIMIT)
    .refine(
      text => !holdsControlCharacter(text),
      'the text holds a control character (NUL or another, besides tab and line breaks)',
    ),
  harness: HarnessWordSchema.optional(),
  clonedFrom: NonEmptyStringSchema.optional(),
  clonedFromDaemon: NonEmptyStringSchema.optional(),
  clonedFromKey: NonEmptyStringSchema.optional(),
});
export type InstructionsFile = z.infer<typeof InstructionsFileSchema>;

// ─── loosening (§7.2) ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Today's `runtimeLoosening` sentence, pure. A budget counts the spend of the runtimes on its login and stops their
 * ferrets, so moving a runtime off a budgeted login (re-pointed, or deleted: `after` undefined) takes its spend and its
 * running ferrets out of the budget's reach. `budgeted` is the lookup of Logins' budgets, supplied by the daemon half (a
 * contract here may not import Logins), so this stays pure.
 */
export function runtimeLoosening(
  name: string,
  before: Pick<RuntimeFile, 'login'> | undefined,
  after: Pick<RuntimeFile, 'login'> | undefined,
  budgeted: (login: string) => boolean,
): readonly string[] {
  if (before === undefined || !budgeted(before.login) || after?.login === before.login) return [];
  return [
    after === undefined
      ? `runtime "${name}" is removed from login "${before.login}", whose budget counts and stops it`
      : `runtime "${name}" moves off login "${before.login}", whose budget counts and stops it, to "${after.login}"`,
  ];
}

/** The folder of Logins' files, which this contract may not import: `LOGINS_CONFIG.collection` (a test holds the two together). */
const LOGIN_FILES = 'logins';

/** A first runtime file under the name of another login's own runtime. Three short sentences: the card shows each above its button. */
function takesALoginsName(after: RuntimeFile | undefined, place: LooseningPlace | undefined): readonly string[] {
  if (after === undefined || place?.name === undefined) return [];
  const owner = loginOfRuntimeName(place.name, place.names(LOGIN_FILES));
  return owner === undefined || owner === after.login
    ? []
    : [
        `runtime "${place.name}" would run on login "${after.login}" instead of "${owner}"`,
        `limits set on "${owner}" would no longer stop it`,
        'until you say yes, this file is not used',
      ];
}

/**
 * What an edit of `runtimes.yaml` loosens: a login newly in `withoutRuntime` loses the runtime Ferretry makes for it, which is held
 * like the removal of a runtime's file ({@link runtimeFileLoosens}). It cannot see whether the login has one now, so it fails closed.
 * Taking a login out of the list only gives a runtime back.
 */
export const runtimesFileLoosens = (
  before: RuntimesFile | undefined,
  after: RuntimesFile | undefined,
): readonly string[] =>
  (after?.withoutRuntime ?? [])
    .filter((login, index, all) => all.indexOf(login) === index && before?.withoutRuntime?.includes(login) !== true)
    .map(
      login =>
        `the runtime Ferretry makes for login "${login}" is taken away, which may leave a budget that counts and stops it`,
    );

/**
 * The `loosens` the kernel's config layer calls with (before, after) only. It cannot see a budget, so it FAILS CLOSED:
 * any change of login is reported as a possible loosening (the owner confirms it); the daemon half refines it with
 * {@link runtimeLoosening} and the real lookup. A new file's login loosens nothing (a runtime nobody had counted for
 * nothing), unless its NAME is the one Ferretry gives the runtime it makes for another login ({@link loginOfRuntimeName}): that
 * runtime needs no file, so its first file on another login is the same move, and every ferret set to run on it would follow.
 *
 * A shell newly entered (Q18, new in 5.0, so no rule of today's) is held too, on a new file as well: the shell's build then runs
 * with this runtime's login in its environment, which the owner approved for other runtimes only. Dropping the shell, or keeping
 * the same one, loosens nothing.
 *
 * A REMOVAL (`after` undefined: the kernel judges a removed file with that) is judged by `before` alone and never
 * throws. It is HELD like a re-point: today held a removed runtime off a budgeted login ({@link runtimeLoosening},
 * `before.login` only), this half cannot see budgets, and a removal that was admitted let an agent (or a caller with no
 * step-up) delete a runtime off a budgeted login and re-create the name on another, which a direct re-point would
 * have held. The judge still lets the OWNER's removal into effect; only a caller who may not loosen is held.
 */
export const runtimeFileLoosens = (
  before: RuntimeFile | undefined,
  after: RuntimeFile | undefined,
  place?: LooseningPlace,
): readonly string[] => [
  ...(before === undefined ? takesALoginsName(after, place) : []),
  // The same name, but another sign-in behind it: an own account and a key login are not one login.
  ...(before !== undefined &&
  after?.login === before.login &&
  toolOfOwnAccountWord(before.harness) !== toolOfOwnAccountWord(after.harness)
    ? [`a runtime moves to another sign-in called "${before.login}", so another account pays for it`]
    : []),
  ...(before === undefined || after?.login === before.login
    ? []
    : [
        ...(after === undefined
          ? [
              `a runtime is removed from login "${before.login}", which may leave a budget that counts and stops it`,
              `it stays on login "${before.login}" until you say yes`,
            ]
          : [
              `a runtime moves off login "${before.login}" to "${after.login}", so limits set on "${before.login}" would no longer stop it`,
            ]),
      ]),
  ...(after?.shell === undefined || after.shell === before?.shell
    ? []
    : [`a runtime now enters the shell "${after.shell}"`]),
];
