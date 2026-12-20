/**
 * The tool PACKAGE manifest (`tool.yaml` in a package folder, REG-W4a): what a tool is, before anyone installs it. A tool is a
 * locked Nix flake, a skill on how to use it, how it signs in, the secrets it needs, when its sign-in runs out, and whether
 * it renews itself. Pure: no IO, no other plugin's contract.
 */
import { KEBAB_NAME } from '@ferretry/std';
import { z } from 'zod';

/** A tool's or an install's name: lower-case words joined by dashes, so it is one safe file and folder name. */
export const TOOL_NAME_MAX = 48;
export const ToolNameSchema = z.string().max(TOOL_NAME_MAX).regex(KEBAB_NAME, 'lower-case words joined by dashes');
export const InstallNameSchema = z.string().max(TOOL_NAME_MAX).regex(KEBAB_NAME, 'lower-case words joined by dashes');

/** The name of a secret an install maps: an environment variable's spelling. */
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/u;

/**
 * Variables that make a program run other code or move where it looks (docs: "Plain settings are checked"). A tool may not
 * DECLARE one as a secret slot: the value would reach the tool's own process as a loader, not as a credential.
 */
const CODE_RUNNING_PREFIXES = ['LD_', 'DYLD_', 'FY_', 'BASH_FUNC_'] as const;
const CODE_RUNNING_NAMES: ReadonlySet<string> = new Set([
  'PATH',
  'HOME',
  'SHELL',
  'ENV',
  'BASH_ENV',
  'IFS',
  'NODE_OPTIONS',
  'NODE_PATH',
  'PYTHONPATH',
  'PYTHONSTARTUP',
  'PYTHONHOME',
  'RUBYOPT',
  'RUBYLIB',
  'PERL5OPT',
  'PERL5LIB',
  'JAVA_TOOL_OPTIONS',
  'CLASSPATH',
  'GIT_SSH_COMMAND',
]);
export const runsCode = (name: string): boolean =>
  CODE_RUNNING_NAMES.has(name) || CODE_RUNNING_PREFIXES.some(prefix => name.startsWith(prefix));

export const SecretNameSchema = z
  .string()
  .regex(SECRET_NAME, 'an upper-case name such as AWS_PROFILE')
  .refine(name => !runsCode(name), {
    message: 'this name makes a program run other code, so it cannot be a secret slot',
  });

/** How the tool is reached: any flake address, locked by the hash of what it resolves to. */
export const FlakeSchema = z.strictObject({
  /** `github:owner/repo`, `path:…`, `git+https://…`, a registry name: whatever `nix` accepts as a flake reference. */
  ref: z
    .string()
    .min(1)
    .max(512)
    .refine(ref => !/[\s\p{Cc}]/u.test(ref) && !ref.startsWith('-'), {
      message: 'a flake reference has no space or control character and does not start with a dash',
    }),
  /** The lock: the SRI hash (`sha256-…`) of the locked flake's content. An unlocked flake can change under you. */
  lock: z.string().regex(/^sha256-[A-Za-z0-9+/]{43}=$/u, 'an SRI hash such as sha256-<44 characters>'),
});

export const SETUP_KINDS = ['oauth', 'token', 'none'] as const;
export const SetupSchema = z.strictObject({
  kind: z.enum(SETUP_KINDS),
  /** One sentence for the person: how this tool signs in. */
  describe: z.string().trim().min(1).max(500).optional(),
});

export const PackageSecretSchema = z.strictObject({
  name: SecretNameSchema,
  describe: z.string().trim().min(1).max(300),
  required: z.boolean(),
});

/** `90m`, `12h` or `30d`: how long a sign-in lasts. */
export const EVERY = /^([1-9][0-9]{0,5})(m|h|d)$/u;
export const EveryTextSchema = z.string().regex(EVERY, 'a length such as 90m, 12h or 30d');
export const ExpiryRuleSchema = z.union([z.literal('never'), z.strictObject({ every: EveryTextSchema })]);
export type ExpiryRule = z.infer<typeof ExpiryRuleSchema>;

const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
/** The milliseconds an `every` text names, or `undefined` for text that is not one. */
export function everyMs(text: string): number | undefined {
  const match = EVERY.exec(text);
  return match === null ? undefined : Number(match[1]) * UNIT_MS[match[2] as keyof typeof UNIT_MS];
}

/** A rule as a person reads it: "never expires", "every 12 h". */
export function expiryWords(rule: ExpiryRule): string {
  return rule === 'never' ? 'never expires' : `every ${rule.every.replace(/(m|h|d)$/u, ' $1')}`;
}

/** A path inside the package folder: plain segments, no climbing. */
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/u;
export const plainRelativePath = (path: string): boolean =>
  path.split('/').length <= 8 && path.split('/').every(part => SEGMENT.test(part) && part !== '..');

export const ToolPackageSchema = z
  .strictObject({
    name: ToolNameSchema,
    title: z.string().trim().min(1).max(80).optional(),
    describe: z.string().trim().min(1).max(500).optional(),
    flake: FlakeSchema,
    /** The program the flake's `bin/` holds that this tool is run as, and the name of the wrapper on a ferret's path. Default: the tool's name. */
    bin: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/u, 'a plain program name such as aws')
      .optional(),
    /** The folder, inside the package, that holds the skill (`SKILL.md` and what it points at). */
    skill: z.string().max(200).refine(plainRelativePath, { message: 'a plain folder path inside the package' }),
    setup: SetupSchema,
    secrets: z.array(PackageSecretSchema).max(32),
    expiry: ExpiryRuleSchema,
    /** A command Ferretry runs every minute, in the tool's flake, that prints the seconds left (a number, nothing else). */
    timeLeft: z.strictObject({ command: z.array(z.string().min(1).max(512)).min(1).max(32) }).optional(),
    /** The tool renews itself (the Argo CLI): Ferretry only watches it. */
    selfMaintaining: z.boolean(),
  })
  .superRefine((value, context) => {
    const seen = new Set<string>();
    for (const [index, secret] of value.secrets.entries()) {
      if (seen.has(secret.name))
        context.addIssue({
          code: 'custom',
          path: ['secrets', index, 'name'],
          message: `${secret.name} is listed twice`,
        });
      seen.add(secret.name);
    }
  });
export type ToolPackage = z.infer<typeof ToolPackageSchema>;

/** The program a tool is run as: its `bin`, else its name. */
export const binOf = (pkg: Pick<ToolPackage, 'name' | 'bin'>): string => pkg.bin ?? pkg.name;

/** One file of a package's skill folder, as it travels (text only: a skill is read by a ferret). */
export const SkillFileSchema = z.strictObject({
  path: z.string().max(400).refine(plainRelativePath, { message: 'a plain path inside the skill folder' }),
  content: z.string(),
});
export type SkillFile = z.infer<typeof SkillFileSchema>;

export const SKILL_ENTRY_FILE = 'SKILL.md';
export const MAX_SKILL_FILES = 100;
export const MAX_SKILL_FILE_BYTES = 128 * 1024;
export const MAX_SKILL_BYTES = 1024 * 1024;

/** What a skill folder lacks or breaks, in a sentence, or `undefined` when it can be stored. */
export function skillRefusal(files: readonly SkillFile[]): string | undefined {
  if (files.length === 0 || files.length > MAX_SKILL_FILES)
    return `a skill holds 1 to ${String(MAX_SKILL_FILES)} files`;
  const seen = new Set<string>();
  let total = 0;
  for (const file of files) {
    const key = file.path.toLowerCase();
    if (seen.has(key)) return `"${file.path}" is given twice (paths that differ only in case count as one)`;
    seen.add(key);
    const bytes = new TextEncoder().encode(file.content).byteLength;
    if (bytes > MAX_SKILL_FILE_BYTES) return `"${file.path}" is larger than ${String(MAX_SKILL_FILE_BYTES / 1024)} KiB`;
    total += bytes;
  }
  for (const key of seen) {
    const parts = key.split('/');
    for (let depth = 1; depth < parts.length; depth += 1)
      if (seen.has(parts.slice(0, depth).join('/'))) return `"${key}" sits inside a file`;
  }
  if (total > MAX_SKILL_BYTES) return `the skill is larger than ${String(MAX_SKILL_BYTES / 1024)} KiB`;
  if (!files.some(file => file.path === SKILL_ENTRY_FILE)) return `the skill has no ${SKILL_ENTRY_FILE}`;
  return undefined;
}
