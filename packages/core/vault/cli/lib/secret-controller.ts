import {
  keyOfRow,
  MAX_SECRET_VALUE_LENGTH,
  scopedKey,
  MIN_SECRET_VALUE_LENGTH,
  SECRET_USE_DEFAULT_TIMEOUT_MS,
  type PutSecretLimitsBody,
  type SecretLimitsResult,
  type SecretList,
  SecretNameSchema,
  type SecretSummary,
  SecretTargetSchema,
  type SecretTarget,
  type SecretUseRequest,
  type SecretUseResult,
} from '../../contract/index.ts';
import { renderLimitsResult, renderSecretLimits, renderSecretList } from './secret-render.ts';

/** Where a secret VALUE comes from when one is being stored: typed hidden at a terminal, or piped. Never argv. */
export interface SecretValueSource {
  /** `name` only words the question put to a person at a terminal; the value is the answer. */
  read(name: string): Promise<string>;
}

/**
 * The daemon calls `fy secret …` needs: `GET /v1/secrets`, `POST /v1/secrets`, `DELETE /v1/secrets/:name` and
 * `POST /v1/secrets/use`. THERE IS NO `get`: no route could answer one, so no verb could ask.
 */
export interface SecretGateway {
  list(): Promise<SecretList>;
  put(name: string, value: string, target?: SecretTarget): Promise<SecretSummary>;
  remove(name: string, target?: SecretTarget): Promise<void>;
  keep(name: string, ferret: string): Promise<void>;
  setLimits(name: string, body: PutSecretLimitsBody, target?: SecretTarget): Promise<SecretLimitsResult>;
  use(request: SecretUseRequest): Promise<SecretUseResult>;
}

/**
 * The terminal. `raw` is separate from `success` on purpose: `use` relays a child's own output, which must reach the
 * caller byte for byte — an agent piping `fy secret use -- curl …` into `jq` gets exactly what `curl` wrote, minus any
 * masked value.
 */
export interface SecretOutput {
  success(message: string): void;
  error(message: string): void;
  setExitCode(code: number): void;
  raw(stream: 'stdout' | 'stderr', text: string): void;
}

/** What `fy secret use` accepts beyond the command itself. */
export interface SecretUseOptions {
  /** Secrets to put in the child's environment, by name. */
  readonly with?: readonly string[];
  readonly cwd?: string;
  readonly timeout?: string;
  readonly json?: boolean;
}

/** What `fy secret limits` was asked: lists replace, `any…` clears one list to any (a widening, held for the owner). */
export interface SecretLimitsOptions {
  readonly host?: readonly string[];
  readonly program?: readonly string[];
  readonly anyHost?: boolean;
  readonly anyProgram?: boolean;
  readonly json?: boolean;
  /** Whose limits: a project's or a ferret's own secret; absent means the machine's. */
  readonly scope?: SecretTarget;
}

export interface SecretListOptions {
  readonly json?: boolean;
}

/**
 * The exit code a use reports when the child never ran or was killed. Distinct from any status the program could have
 * chosen, so a caller can tell "it failed" from "ferretry stopped it".
 */
const SECRET_USE_UNFINISHED_EXIT = 125;

function secretName(value: string): string {
  const parsed = SecretNameSchema.safeParse(value.trim());
  if (!parsed.success)
    throw new Error(`"${value}" is not a usable secret name — use uppercase letters, digits and underscores`);
  return parsed.data;
}

/** A scope as typed, parsed: an id that could not be a project's or a ferret's is refused here, before any call. */
function scopeTarget(scope: SecretTarget): SecretTarget {
  const parsed = SecretTargetSchema.safeParse(scope);
  if (!parsed.success) throw new Error(`"${'id' in scope ? scope.id : ''}" is not a usable project or ferret id`);
  return parsed.data;
}

/** " (project <id>)" for a narrower scope, nothing for the machine. */
const describeScope = (target: SecretTarget | undefined): string =>
  target === undefined || target.scope === 'machine' ? '' : ` (${target.scope} ${target.id})`;

function milliseconds(value: string | undefined): number {
  if (value === undefined) return SECRET_USE_DEFAULT_TIMEOUT_MS;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error('--timeout must be a positive whole millisecond');
  return parsed;
}

/**
 * Drives `fy secret …`.
 *
 * THE VERB THAT MATTERS IS `use`. A person or an agent names a secret; the daemon runs the command with the value in
 * the CHILD's environment and answers the child's output with every known value masked. This process never holds the
 * credential, so nothing it writes — a transcript, a log, a screen a person is watching — can contain one.
 *
 * THERE IS NO `get`, and there is no flag that produces one. If you want one for debugging, the thing to do is
 * `fy secret use -- your-program`, not to add a read.
 *
 * BE HONEST ABOUT THE LIMIT. Masking finds the literal value. A command deliberately written to transform it first —
 * `sh -c 'echo $KEY | base64'` — defeats that, and nothing here pretends otherwise. This stops accidents and casual
 * reading; it is not a defence against an agent that is trying to exfiltrate a credential it has been allowed to use.
 */
export class SecretController {
  constructor(
    private readonly gateway: SecretGateway,
    private readonly out: SecretOutput,
    private readonly values: SecretValueSource,
    /**
     * Where a use runs when the caller named no `--cwd`: the directory the CLI was invoked in. OPTIONAL because a caller
     * that supplied neither is refused rather than run somewhere it did not choose.
     */
    private readonly defaultCwd: string | undefined = undefined,
  ) {}

  async list(options: SecretListOptions): Promise<void> {
    const list = await this.gateway.list();
    this.out.success(options.json === true ? JSON.stringify(list, null, 2) : renderSecretList(list));
  }

  /**
   * Stores a value read from stdin.
   *
   * THE VALUE IS NEVER AN ARGUMENT. `fy secret set TOKEN sk-live-…` would put the credential in the shell history of
   * whoever typed it and in `/proc/<pid>/cmdline` for every account on the machine, which is precisely the disclosure
   * this store exists to stop — so that spelling does not exist (S1, S33). The value comes in on stdin through
   * {@link SecretValueSource}, and nothing printed here echoes it: the answer is the name and an instant.
   */
  async set(name: string, scope?: SecretTarget): Promise<void> {
    const target = scope === undefined ? undefined : scopeTarget(scope);
    const parsed = secretName(name);
    const value = await this.values.read(parsed);
    if (value.length < MIN_SECRET_VALUE_LENGTH)
      throw new Error(
        `a secret must be at least ${MIN_SECRET_VALUE_LENGTH} characters — shorter values cannot be masked out of output safely`,
      );
    if (value.length > MAX_SECRET_VALUE_LENGTH)
      throw new Error(`a secret must be at most ${MAX_SECRET_VALUE_LENGTH} characters`);
    const summary = await this.gateway.put(parsed, value, target);
    this.out.success(`${summary.name}${describeScope(target)} stored (${summary.updatedAt})`);
  }

  /**
   * Shows a secret's limits, or sets them. A list left out is left alone; empty lists mean any. Narrowing applies at once;
   * a widening is written but HELD for the owner, and the answer says so and how to confirm it.
   */
  async limits(name: string, options: SecretLimitsOptions): Promise<void> {
    const parsed = secretName(name);
    const target = options.scope === undefined ? undefined : scopeTarget(options.scope);
    const key = target === undefined ? parsed : scopedKey(target, parsed);
    const hosts = options.anyHost === true ? [] : options.host;
    const programs = options.anyProgram === true ? [] : options.program;
    if (hosts === undefined && programs === undefined) {
      const shown = (await this.gateway.list()).limits?.find(entry => keyOfRow(entry) === key);
      if (shown === undefined) throw new Error(`no secret named ${parsed}${describeScope(target)}`);
      this.out.success(options.json === true ? JSON.stringify(shown, null, 2) : renderSecretLimits(shown));
      return;
    }
    const result = await this.gateway.setLimits(
      parsed,
      {
        ...(hosts === undefined ? {} : { hosts: [...hosts] }),
        ...(programs === undefined ? {} : { programs: [...programs] }),
      },
      target,
    );
    this.out.success(options.json === true ? JSON.stringify(result, null, 2) : renderLimitsResult(result));
  }

  async remove(name: string, scope?: SecretTarget): Promise<void> {
    const parsed = secretName(name);
    const target = scope === undefined ? undefined : scopeTarget(scope);
    await this.gateway.remove(parsed, target);
    this.out.success(`${parsed}${describeScope(target)} removed`);
  }

  /** Keeps a ferret's secret past the ferret's end. Nothing is read: the owner's word about the entry. */
  async keep(name: string, ferret: string): Promise<void> {
    const parsed = secretName(name);
    const target = scopeTarget({ scope: 'ferret', id: ferret });
    await this.gateway.keep(parsed, ferret);
    this.out.success(`${parsed}${describeScope(target)} kept`);
  }

  /**
   * Runs a command with secrets available to it, and relays what it wrote. The child's streams go through verbatim, so
   * this is a drop-in for the command it wraps, and the child's exit code becomes ours so a script can branch on it.
   */
  async use(command: readonly string[], options: SecretUseOptions): Promise<void> {
    if (command.length === 0) throw new Error('nothing to run — put the command after `--`');
    const cwd = (options.cwd ?? this.defaultCwd ?? '').trim();
    if (cwd === '') throw new Error('no working directory — pass --cwd <absolute path>');
    const result = await this.gateway.use({
      command: [...command],
      cwd,
      secrets: (options.with ?? []).map(secretName),
      timeoutMs: milliseconds(options.timeout),
    });
    if (options.json === true) {
      this.out.success(JSON.stringify(result, null, 2));
      return;
    }
    this.report(result);
  }

  private report(result: SecretUseResult): void {
    if (result.stdout !== '') this.out.raw('stdout', result.stdout);
    if (result.stderr !== '') this.out.raw('stderr', result.stderr);
    if (result.truncated) this.out.error('(output was truncated by the daemon)');
    if (result.outcome === 'timeout') {
      this.out.error('the command did not finish in time and was stopped');
      this.out.setExitCode(SECRET_USE_UNFINISHED_EXIT);
      return;
    }
    if (result.outcome === 'spawn_failed') {
      this.out.error('the command could not be started');
      this.out.setExitCode(SECRET_USE_UNFINISHED_EXIT);
      return;
    }
    this.out.setExitCode(result.exitCode ?? SECRET_USE_UNFINISHED_EXIT);
  }
}
