/**
 * Running a tool (REG-W4b). A run is the tool's own program started by the daemon with ONE install's secret slots as
 * environment variables, in that one child only: the ferret's shell never holds a value (docs/secrets.md: use, never read).
 * This file holds the wire of `POST /v1/tools/run`, the shared {@link ToolCommand} every caller of a run uses (the wrapper on
 * a ferret's path today, the time-left runner of W1-20b next), and the rules that refuse a run before anything starts.
 */
import type { SpawnOptions } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { SECRET_REFERENCE } from './install.ts';
import { type ExpiryRule, InstallNameSchema, runsCode, ToolNameSchema } from './package.ts';

export const MAX_RUN_ARGS = 64;
export const MAX_RUN_ARG_LENGTH = 8 * 1024;
/**
 * A run's own time when its caller names none, and the most a caller may ask for. The most stays UNDER the daemon's loopback
 * listener idle timeout (255 s, `packages/core/kernel/host/listener.ts`): a run answers inside one HTTP request, and a request
 * held longer than that comes back to the caller as a connection reset with its output lost.
 */
export const DEFAULT_RUN_MS = 120_000;
export const MAX_RUN_MS = 240_000;
/** The most of each stream a run keeps. */
export const MAX_RUN_OUTPUT_BYTES = 4 * 1024 * 1024;
/** The longest secret the store keeps: a cut stream loses this much of its end so a value cut in half is never shown. */
export const SECRET_TAIL_BYTES = 16 * 1024;

/** A program of the tool's flake, by name: one plain file name, never a path. */
export const PROGRAM_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/u;

/** `fy tool run <tool>[:<install>] -- <args>`: what the CLI sends. The folder says which project's installs apply. */
export const ToolRunRequestSchema = z.strictObject({
  tool: ToolNameSchema,
  /** Absent: the project's default install of the tool. */
  install: InstallNameSchema.optional(),
  /** The tool's own arguments, byte for byte. */
  argv: z.array(z.string().max(MAX_RUN_ARG_LENGTH)).max(MAX_RUN_ARGS).readonly(),
  /** Absolute: the folder the caller stands in. */
  cwd: z.string().min(1).max(4096).startsWith('/'),
});
export type ToolRunRequest = z.infer<typeof ToolRunRequestSchema>;

/** A refusal is a 200 with the sentence to print: the same shape `fy gh` has. `exitCode` is `null` when a signal ended the tool (its time ran out). */
export const ToolRunAnswerSchema = z.union([
  z.strictObject({ refused: z.string().min(1).max(1000) }),
  z.strictObject({
    exitCode: z.number().int().nullable(),
    stdout: z.string(),
    stderr: z.string(),
    truncated: z.boolean().optional(),
  }),
]);
export type ToolRunAnswer = z.infer<typeof ToolRunAnswerSchema>;

/**
 * THE SHARED PIECE: run a command of one install of a tool with that install's `${secret:}` slots in the child's environment.
 * Argv only (no shell). The values are opened by the kernel when the child starts; nothing here ever holds one.
 */
export interface ToolCommand {
  /** The project's id: installs are per project. */
  readonly project: string;
  readonly tool: string;
  /** Absent: the project's default install of the tool. */
  readonly install?: string;
  /** `argv[0]` is a program of the tool's flake (a plain name such as `aws`); the rest are its arguments. */
  readonly argv: readonly string[];
  /** A fenced folder to start in. Absent: the daemon's own. */
  readonly cwd?: SpawnOptions['cwd'];
  /** Default {@link DEFAULT_RUN_MS}; never more than {@link MAX_RUN_MS}. */
  readonly timeoutMs?: number;
  /** A background run (the time-left check): the ferret that asked, if any, is not named in the daemon's log. */
  readonly quiet?: boolean;
  /** A renewal read must still name the selected revision and its rule; argv must be that revision's time-left command. */
  readonly renewal?: {
    /** Absolute clock milliseconds: preparation and the child must fit before this renewal read ends. */
    readonly deadlineMs?: number;
    readonly packageRevision?: string;
    readonly expiry: ExpiryRule;
    readonly selfMaintaining: boolean;
  };
  /** The ferret that asked, for the daemon's log line. Ignored when {@link quiet}. */
  readonly ferret?: string;
}

/** What a command came to. Output is masked and cut. A refusal is a sentence that names no value. */
export type ToolCommandResult =
  | {
      readonly ran: true;
      /** `null` when a signal ended it. */
      readonly exitCode: number | null;
      readonly signal: string | null;
      readonly stdout: string;
      readonly stderr: string;
      readonly truncated: boolean;
    }
  | { readonly ran: false; readonly refused: string };

/** Programs that run whatever they are handed: a token given to one is a token handed over (design: "No secrets on a shell or language runner"). */
const RUNNERS: ReadonlySet<string> = new Set([
  'sh',
  'bash',
  'dash',
  'zsh',
  'fish',
  'ksh',
  'csh',
  'tcsh',
  'ash',
  'busybox',
  'env',
  'xargs',
  'nix',
  'nix-shell',
  'python',
  'node',
  'nodejs',
  'bun',
  'bunx',
  'deno',
  'ruby',
  'perl',
  'php',
  'lua',
  'luajit',
  'tclsh',
  'pwsh',
  'powershell',
  'osascript',
  'java',
  'jshell',
  'dotnet',
  'awk',
  'gawk',
  'npx',
  'npm',
  'pnpm',
  'yarn',
  'pip',
  'uv',
  'ssh',
]);
const RUNNER_FAMILIES = /^(python|pypy|ruby|perl|php|lua|node)[0-9.]*$/u;

/** Whether a program (a name or a path) is a shell or language runner. */
export const isRunner = (program: string): boolean => {
  const name = program.slice(program.lastIndexOf('/') + 1).toLowerCase();
  return RUNNERS.has(name) || RUNNER_FAMILIES.test(name);
};

/**
 * Commands that print a credential the tool derived (an STS or SSO session, an access token): the Vault masks only values it
 * holds, so these would reach the ferret's output unmasked. Argv words, in order (each next word anywhere after the previous
 * one, so a global option before or between them does not hide them: awscli and cobra take options anywhere); `also` is an argument that must be there too. BEST EFFORT: a
 * wrapper script, an alias or another spelling is not caught (design: "Known print commands are blocked").
 */
const PRINTS: Readonly<Record<string, readonly { readonly words: readonly string[]; readonly also?: string }[]>> = {
  aws: [
    { words: ['configure', 'export-credentials'] },
    { words: ['sts', 'get-session-token'] },
    { words: ['ecr', 'get-login-password'] },
    { words: ['sts', 'assume-role'] },
    { words: ['sts', 'get-federation-token'] },
    { words: ['sso', 'get-role-credentials'] },
    { words: ['eks', 'get-token'] },
    { words: ['ecr', 'get-authorization-token'] },
  ],
  gcloud: [
    // More specific spellings first: the first match names the command in the refusal.
    { words: ['auth', 'application-default', 'print-access-token'] },
    { words: ['auth', 'print-access-token'] },
    { words: ['auth', 'print-identity-token'] },
    { words: ['config', 'config-helper'] },
  ],
  gh: [
    { words: ['auth', 'token'] },
    { words: ['auth', 'status'], also: '--show-token' },
    { words: ['auth', 'status'], also: '-t' },
  ],
  az: [{ words: ['account', 'get-access-token'] }],
  kubectl: [{ words: ['config', 'view'], also: '--raw' }],
};

/** The known print command these arguments make, spelled as a person would type it, or `undefined`. */
export function printCommand(program: string, args: readonly string[]): string | undefined {
  const name = program.slice(program.lastIndexOf('/') + 1).toLowerCase();
  for (const known of PRINTS[name] ?? []) {
    let next = 0;
    for (const arg of args) if (arg === known.words[next]) next += 1;
    const flagged =
      known.also === undefined || args.some(arg => arg === known.also || arg.startsWith(`${known.also}=`));
    if (next === known.words.length && flagged)
      return [name, ...known.words, ...(known.also === undefined ? [] : [known.also])].join(' ');
  }
  return undefined;
}

/**
 * The sentence that refuses a run before anything starts, or `undefined`. `slots` are the install's secret slots and `pointers`
 * what they point at; a runner is refused only when the install has secrets to hand over.
 */
export function runRefusal(
  label: string,
  program: string,
  args: readonly string[],
  slots: Readonly<Record<string, string>>,
): string | undefined {
  if (!PROGRAM_NAME.test(program))
    return `${program === '' ? 'no program' : 'that program name'} is not a plain program name`;
  const prints = printCommand(program, args);
  if (prints !== undefined)
    return `${label}: \`${prints}\` prints a credential, and the Vault can mask only the secrets it holds, so Ferretry will not run it`;
  const names = Object.keys(slots);
  if (names.length === 0) return undefined;
  if (isRunner(program))
    return `${label} has secrets, and ${program} runs whatever it is given: a secret handed to a shell or language runner is handed to anything it runs, so Ferretry will not run it`;
  const loader = names.find(runsCode);
  if (loader !== undefined)
    return `${label} maps ${loader}, which makes a program run other code, so Ferretry will not set it`;
  const loose = names.find(name => !SECRET_REFERENCE.test(slots[name] ?? ''));
  if (loose !== undefined)
    return `${label} slot ${loose} is not a pointer into the secret store, so Ferretry will not run it`;
  return undefined;
}
