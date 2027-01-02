/**
 * USE, NEVER READ — the primitive the whole subsystem exists for.
 *
 * An agent asks this daemon to run a command with a secret available to it. The daemon resolves the
 * reference, puts the value in the environment of the CHILD it spawns, and hands back that child's
 * output with every known value masked. The agent writes the reference and nothing else, so its own
 * conversation — the transcript, the history, the screen a person is watching — contains a name and
 * never a credential.
 *
 * WHY THAT IS STRONGER THAN INJECTING INTO THE AGENT. An agent handed a secret in its own environment
 * can read it, because it needs it; "the agent cannot see it" was then simply false, and only
 * redaction kept the transcript clean. Moving the value into a child the agent never inhabits means
 * there is nothing in the agent to echo in the first place.
 *
 * THE RESIDUAL HOLE, STATED PLAINLY. The child's output is scrubbed, so `-- sh -c 'echo $KEY'`
 * returns a mask. An agent that TRANSFORMS the value first — `echo $KEY | base64`, reversed, one
 * character per line — produces text that shares no substring with the secret, and nothing here can
 * recognise it. So:
 *
 *   PROTECTS AGAINST: secrets landing in transcripts and shell history, a person reading one off a
 *   screen, a value written into a configuration file or copied with one, an agent or tool printing
 *   one incidentally.
 *
 *   DOES NOT PROTECT AGAINST: an agent that is actively trying to exfiltrate a secret it has been
 *   given permission to use.
 *
 * That is the same boundary `sudo` has, and it is a genuinely useful one — but anybody who believes
 * the stronger version will hand an untrusted agent a production credential, so it is written here,
 * in the protocol, in the CLI help and on the screen.
 */

import {
  MAX_SECRET_USE_OUTPUT_BYTES,
  optionalSecretReferenceOf,
  secretReferencePattern,
  secretReferencesIn,
  type SecretScope,
  type SecretName,
  type SecretUseCommand,
  type SecretUseBoundary,
  type SecretUseResult,
} from '../../../contract/index.ts';
import { parseTerminalName, TERMINAL_NAME_ENV } from '@ferretry/core-ferrets/contract';
import { isAbsolute } from 'node:path';
import type { ChildEnvironments } from './child-environments.ts';
import { earnedRecipes, resolveChildEnvironment } from './policy.ts';
import type { SecretChildRunner } from './types.ts';
import { MaskSourceUnavailableError } from './mask-source.ts';
import { namedMasks, NO_REDACTION, type Scrub, type TextRedactor } from './redaction.ts';
import { lookupFor, resolveSecret, type SecretCaller } from './resolve.ts';
import type { SecretVault } from './vault.ts';
import {
  admitUse,
  IGNORE_REFUSALS,
  type LimitRefusals,
  NO_LIMITS,
  NO_PROOF,
  type ProgramProof,
  type SecretLimitsSource,
} from './limits.ts';
import { secretsNamedBy } from './reach.ts';

/** Why a use was refused before anything ran. */
import type { SecretUseRefusal } from '../../../contract/index.ts';

export type { SecretUseRefusal };

export class SecretUseError extends Error {
  constructor(
    readonly refusal: SecretUseRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'SecretUseError';
  }
}

/** The operator's reusable env recipes, whose values may hold `${secret:NAME}` references. */
export interface SecretRecipes {
  read(): Promise<Readonly<Record<string, string>>>;
}

/** No recipes configured: every child gets exactly the secrets its own request named. */
export const NO_RECIPES: SecretRecipes = { read: async () => ({}) };

/** What limits a use: each secret's own program limit, how a program is proven, and where a refusal is recorded. */
export interface UseLimits {
  readonly limits: SecretLimitsSource;
  readonly proof: ProgramProof;
  readonly refusals: LimitRefusals;
}

/** No limits, nothing to prove: every secret behaves as it did before limits existed. */
const NO_USE_LIMITS: UseLimits = { limits: NO_LIMITS, proof: NO_PROOF, refusals: IGNORE_REFUSALS };

/**
 * What a run of a PROVEN program may set besides the secrets it asked for: locale and terminal presentation, nothing
 * else. Proving which file runs says nothing once the caller can make it load other code (a loader library, a shell's
 * `BASH_ENV`, `NODE_OPTIONS`, `PYTHONPATH`, a different `PATH` for a `#!/usr/bin/env` script), and the list of such
 * variables never ends, so the environment is an ALLOWLIST: every other caller-set key refuses the run.
 */
const SAFE_VARIABLE = /^(?:LANG|LC_[A-Z_]+|TZ|TERM|NO_COLOR|COLUMNS|LINES)$/u;

/** A locale or terminal VALUE: no `/`, because glibc reads a `LANG`/`LC_*` value that starts with one as a directory the caller wrote. */
const SAFE_TEXT = /^[A-Za-z0-9_.@:+-]*$/u;
const SAFE_NUMBER = /^[0-9]*$/u;
const safeValue = (key: string, value: string): boolean =>
  (key === 'COLUMNS' || key === 'LINES' ? SAFE_NUMBER : SAFE_TEXT).test(value);

/** Keys that are never allowed, not even by name or carrying a reference: they make a program load code. */
const INJECTION_VARIABLE =
  /^(?:ENV|BASH_ENV|BASH_FUNC_.*|LD_.*|DYLD_.*|GCONV_PATH|LOCPATH|NLSPATH|GLIBC_TUNABLES|NODE_OPTIONS|NODE_PATH|PYTHON.*|PERL.*|RUBY.*|HOME)$/u;

/** Whether a value is nothing but REQUIRED `${secret:NAME}` references (an optional `${secret?:NAME}` is never expanded by a use). */
const onlyRequiredReferences = (value: string): boolean =>
  secretReferencesIn(value).length > 0 && value.replace(secretReferencePattern(), '') === '';

/**
 * Every key of `env` a PROVEN program may NOT be given, failing closed. `requested` is exactly the names the run lists in
 * `secrets` (the ones that must exist and are exported). Allowed, and never an injection variable: a requested secret by
 * name, a variable carrying only required references, or a locale/terminal variable with a safe value. Any optional
 * `${secret?:…}` refuses (it names nothing real, so it would only vouch for a key), and `PATH` is never the caller's:
 * the child inherits the daemon's own, the one the program was proven against. NAMES only, never a value.
 */
function unsafeVariables(env: Readonly<Record<string, string>>, requested: ReadonlySet<string>): readonly string[] {
  const allowed = (key: string, value: string): boolean =>
    key !== 'PATH' &&
    !INJECTION_VARIABLE.test(key) &&
    optionalSecretReferenceOf(value) === undefined &&
    (requested.has(key) || (SAFE_VARIABLE.test(key) && safeValue(key, value)) || onlyRequiredReferences(value));
  return Object.entries(env)
    .filter(([key, value]) => !allowed(key, value))
    .map(([key]) => key);
}

/**
 * Runs one command with secrets in its environment and returns its scrubbed output.
 *
 * Every string that leaves here has been through `redactOutput`, INCLUDING the case where the
 * command's whole purpose was to print the value. That is the attack the integration tier tests by
 * name, because it is the one a person will actually try.
 */
export class SecretUseService {
  constructor(
    private readonly vault: SecretVault,
    private readonly runner: SecretChildRunner,
    /** Mints the opaque handle the child's environment travels in (lead decision 9). */
    private readonly environments: ChildEnvironments,
    private readonly recipes: SecretRecipes = NO_RECIPES,
    private readonly masks?: TextRedactor,
    private readonly limited: UseLimits = NO_USE_LIMITS,
    /** What a ferret's command is called, so a start in it is that ferret's (docs/pack-mode.md); a name, never a credential. */
    private readonly nameOf?: (ferret: string) => string,
  ) {}

  /** Opens the masks for one run; an unavailable declared source is a typed refusal, not a raw failure. */
  private async openMasks<T>(work: (scrub: Scrub) => Promise<T>): Promise<T> {
    try {
      return await (this.masks ?? NO_REDACTION).scoped(work);
    } catch (error) {
      if (error instanceof MaskSourceUnavailableError)
        throw new SecretUseError('masks_unavailable', 'the values to mask could not be opened, so nothing was run');
      throw error;
    }
  }

  /** `caller` is who asked (a ferret and its project), so a name resolves in that caller's own scopes only. */
  async run(
    request: SecretUseCommand,
    caller: SecretCaller = {},
    noted?: (name: string, scope: SecretScope) => void,
    boundary?: SecretUseBoundary,
    /** The terminal it was typed in, where no ferret is known: for the starts in the command, and for nothing else. */
    terminal?: string,
  ): Promise<SecretUseResult> {
    // A relative directory would run the child wherever this daemon happens to be, which is its own
    // state home. Refused rather than resolved: guessing here means running the caller's command
    // somewhere they did not name.
    if (!isAbsolute(request.cwd)) throw new SecretUseError('invalid_cwd', 'cwd must be an absolute path');
    const values = await this.vault.values();
    // EACH RESOLVED SECRET'S OWN LIMIT, before anything spawns. Every name the run asks for (listed, or referenced in its
    // env) is resolved for THIS caller first, by the one resolver, and it is the secret that won (a ferret's, a project's
    // or the machine's) whose limits are asked: a narrower same-named secret never borrows the wider one's limits, and
    // one that names programs makes the command PROVEN (the canonical file it will run, never the argv string), which is
    // then what runs. A name that resolves to nothing has no limits to ask, and fails as unknown further on. A refusal
    // names the secret, the program and the rule.
    const resolved: string[] = [];
    for (const name of secretsNamedBy(request)) {
      const found = resolveSecret(name, caller, values);
      if (found.kind === 'resolved') resolved.push(found.key);
    }
    const admission = await admitUse(
      this.limited.limits,
      this.limited.proof,
      this.limited.refusals,
      resolved,
      request.command[0] ?? '',
    );
    if (admission.kind === 'refused') throw new SecretUseError('secret_limited', admission.why);
    const command =
      admission.proven === undefined ? request.command : [admission.proven.path, ...request.command.slice(1)];
    const named: readonly SecretName[] = request.secrets;
    const asked = {
      ...(boundary === undefined ? earnedRecipes(await this.recipes.read(), named) : {}),
      ...request.env,
    };
    // A PROVEN program is only the program the owner listed while the caller cannot make it run other code: the run's
    // environment (the recipes merged in first, so one cannot smuggle a variable in either) is an allowlist, and PATH is
    // always the daemon's own (the one the program was proven against), never the caller's.
    const unsafe = admission.proven === undefined ? [] : unsafeVariables(asked, new Set<string>(request.secrets));
    if (unsafe.length > 0) {
      const why = `${unsafe.join(', ')} cannot be set for a program-limited secret: only the secrets asked for, required secret references and plain locale variables may be, because anything else can make the program run code the caller chose, so nothing was run`;
      for (const secret of admission.limited ?? [])
        this.limited.refusals.refused({ secret, kind: 'program', target: unsafe[0] ?? '', why });
      throw new SecretUseError('secret_limited', why);
    }
    const environment = resolveChildEnvironment(named, asked, lookupFor(values, caller, noted));
    const typedIn = terminal !== undefined && parseTerminalName(terminal) !== undefined ? terminal : undefined;
    const name = caller.ferret === undefined ? typedIn : this.nameOf?.(caller.ferret);
    const its: Readonly<Record<string, string>> =
      boundary !== undefined || name === undefined ? {} : { [TERMINAL_NAME_ENV]: name };
    // Keep the injected snapshot even if the vault rotates during the child. It joins current,
    // contributed and typed values BEFORE any of them can rewrite the original output.
    const injected = [
      ...namedMasks(values),
      ...namedMasks(
        new Map(
          (boundary?.secretVariables ?? []).flatMap(key =>
            environment[key] === undefined ? [] : [[key as SecretName, environment[key]]],
          ),
        ),
      ),
      ...(boundary?.masks ?? []).map((value, index) => ({ name: `helper-${String(index)}`, value })),
    ];
    // The masks open BEFORE anything spawns, and this one snapshot masks the output afterwards. A declared mask
    // provider that cannot open refuses here (S19) — after a spawn the command's side effects would be done and its
    // output lost, and every retry would run it again.
    const { outcome, masked } = await this.openMasks(async scrub => {
      // The identity proven above is rechecked at the last moment before it runs.
      if (admission.proven !== undefined && !(await admission.proven.verify()))
        throw new SecretUseError('secret_limited', 'the program changed after it was proven, so nothing was run');
      if (boundary !== undefined && !(await boundary.verify()))
        throw new SecretUseError('secret_limited', 'the credential use is no longer authorized, so nothing was run');
      const outcome = await this.runner.run({
        ...(boundary === undefined ? {} : { boundary }),
        command,
        cwd: request.cwd,
        env: this.environments.mint({ ...environment, ...its }),
        ...(environment.PATH === undefined ? {} : { path: environment.PATH }),
        timeoutMs: request.timeoutMs,
        maxOutputBytes: MAX_SECRET_USE_OUTPUT_BYTES,
      });
      // A value the vault rotated DURING the child is not in the snapshot taken before it, so the vault's own current
      // values join the injected ones; the contributed and typed values come from the snapshot, never a second open.
      // That read is best-effort: the child has already run, so a vault that fails now must not throw away its output
      // (a retry would run it again). The injected snapshot and the open lease still hold every pre-run value.
      const current = await this.vault.values().then(
        rotated => namedMasks(rotated),
        () => [],
      );
      const during = [...injected, ...current];
      return {
        outcome,
        masked: {
          stdout: await scrub.textAsync(outcome.stdout, outcome.truncated, during),
          stderr: await scrub.textAsync(outcome.stderr, outcome.truncated, during),
        },
      };
    });
    return {
      outcome: outcome.outcome,
      ...(outcome.exitCode === undefined ? {} : { exitCode: outcome.exitCode }),
      stdout: masked.stdout,
      stderr: masked.stderr,
      truncated: outcome.truncated,
      used: named,
    };
  }
}
