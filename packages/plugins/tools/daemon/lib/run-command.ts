import { milliseconds } from '@ferretry/std';
import { isDeepStrictEqual } from 'node:util';
import type { Clock, SpawnPort } from '@ferretry/kernel/contract';
import {
  DEFAULT_RUN_MS,
  installLabel,
  MAX_RUN_MS,
  MAX_RUN_OUTPUT_BYTES,
  runRefusal,
  SECRET_TAIL_BYTES,
  type ToolCommand,
  type ToolCommandResult,
  type ToolPackage,
  projectFlakes,
} from '../../contract/index.ts';
import type { EnvironmentOpened, InstallFiles, PackageFiles, ToolPrograms } from './ports.ts';
import type { CheckedRun } from './tool-acts/check.ts';

export interface ToolRunDeps {
  readonly clock: Pick<Clock, 'nowMs'>;
  readonly packages: Pick<PackageFiles, 'read'>;
  readonly installs: Pick<InstallFiles, 'all'>;
  readonly programs: ToolPrograms;
  /** The kernel's Vault opens an install's `${secret:NAME}` pointers for ONE child; what comes back is an opaque handle, never a value. */
  readonly environment: (env: Readonly<Record<string, string>>) => Promise<EnvironmentOpened>;
  readonly spawn: Pick<SpawnPort, 'run'>;
  /** Lets the kernel start exactly this program until the returned call is made. */
  readonly permit: (program: string) => () => void;
  /** The Vault's mask for a text: every secret value it holds is replaced. A throw means nothing may be shown. */
  readonly mask: (text: string) => Promise<string>;
  /**
   * The check of a ferret's command of a tool with a login (point 129): the sentence that refuses it, or `undefined`. Asked only for a run a
   * FERRET made (a person's own run, the daemon's reads and a time-left check have no ferret), and before the install's secrets are opened.
   */
  readonly acts?: { readonly check: (run: CheckedRun) => Promise<string | undefined> };
  /** The daemon's log: names only. */
  readonly log: (line: string) => void;
}

const refused = (sentence: string): ToolCommandResult => ({ ran: false, refused: sentence });

/**
 * THE SHARED PIECE (REG-W4b): runs a command of ONE install of a tool with that install's `${secret:}` slots in that child's
 * environment, and nowhere else. Callers: the wrapper on a ferret's path (through `fy tool run`) and the time-left runner.
 *
 * - Argv only: `argv[0]` is a program of the tool's pinned flake, started directly. No shell is ever involved.
 * - Use, never read: the install's pointers go to the Vault, which hands the kernel an opaque handle; the kernel opens it
 *   as the child starts. This function never holds a value, and nothing it returns can carry one: output is masked (and a
 *   cut stream loses its last {@link SECRET_TAIL_BYTES} so a value cut in two is not shown half).
 * - Every refusal is a sentence that names a tool, an install or a secret NAME, never a value.
 * - Nothing is started until every check has passed: the install, its sign-in, its slots, the program, the secrets.
 */
export async function runToolCommand(
  deps: ToolRunDeps,
  command: ToolCommand,
  expectedPackage?: ToolPackage,
): Promise<ToolCommandResult> {
  const [program, ...args] = command.argv;
  const entry = deps.installs.all().get(command.project)?.tools[command.tool];
  const names = Object.keys(entry?.installs ?? {});
  if (entry === undefined || names.length === 0)
    return refused(
      `${command.tool} is not installed in this project: add it with \`fy tool add\`, or ask the owner to`,
    );
  const found = command.install ?? entry.default ?? (names.length === 1 ? names[0] : undefined);
  if (found === undefined)
    return refused(
      `${command.tool} has more than one install here (${names.join(', ')}): name one, or choose with \`fy tool use\``,
    );
  const snapshot = structuredClone(entry);
  const install = snapshot.installs[found];
  const label = installLabel(command.tool, found);
  if (install === undefined) return refused(`${label} is not installed in this project`);
  const pkg = (await deps.packages.read(command.tool, snapshot.packageRevision))?.package;
  const deadline = command.renewal?.deadlineMs;
  if (deadline !== undefined && deps.clock.nowMs() >= deadline)
    return refused(`${label} reached its renewal deadline; no program was started`);
  if (pkg === undefined) return refused(`no tool ${command.tool} is stored: remove ${label} and add it again`);
  if (
    !isDeepStrictEqual(snapshot, deps.installs.all().get(command.project)?.tools[command.tool]) ||
    (expectedPackage !== undefined && !isDeepStrictEqual(expectedPackage, pkg)) ||
    (command.renewal !== undefined &&
      (command.renewal.packageRevision !== snapshot.packageRevision ||
        !isDeepStrictEqual(command.renewal.expiry, pkg.expiry) ||
        command.renewal.selfMaintaining !== pkg.selfMaintaining ||
        !isDeepStrictEqual(command.argv, pkg.timeLeft?.command)))
  )
    return refused(`${label} changed while this run was prepared; run it again`);

  const why = runRefusal(label, program ?? '', args, install.secrets);
  if (why !== undefined) return refused(why);
  if (install.signIn === 'needed')
    return refused(
      `${label} waits for sign-in. Do not raise an agenda item for it: ask the person with the secret_request tool (one card of secret rows, each in the scope project: the value goes straight to the Vault under that name and you never see it) for the secrets of this install. Their names come from the install (${secretNames(install.secrets) || 'it names none: tell the person it waits for sign-in'}), never from you. Not yet: storing them does not end the wait, because nothing turns this install to signed in except installing it again (the person does that, or with --skip-sign-in).`,
    );

  if (
    deps.acts !== undefined &&
    command.ferret !== undefined &&
    command.quiet !== true &&
    command.renewal === undefined
  ) {
    const no = await deps.acts.check({
      project: command.project,
      tool: command.tool,
      install: found,
      ferret: command.ferret,
      program: program ?? '',
      args,
      ...(typeof command.cwd === 'string' ? { cwd: command.cwd } : {}),
    });
    if (no !== undefined) return refused(`${label}: ${no}`.slice(0, 900));
  }

  const opened = await deps.environment(install.secrets);
  if (!opened.ok) {
    const missing = [...new Set(opened.unknown)];
    const unknown = missing.length === 0 ? 'a secret' : missing.join(', ');
    return refused(
      `${label} needs ${missing.length > 1 ? 'the secrets' : 'the secret'} ${unknown}, which the secret store does not hold or the owner has not confirmed: ask the person with the secret_request tool (secret rows, scope project, these names: the value goes straight to the Vault and you never see it), or they run \`fy secret set <NAME>\``,
    );
  }

  // A build runs in the background (at the install, at boot); a run never waits for one, so its request is never held past the listener's idle limit.
  // After an update the version before keeps running until the new one has built, and for good if it never does.
  const flakes = projectFlakes(pkg, snapshot);
  let flake = flakes.current;
  let located = deps.programs.locate(flake, program as string);
  if (!located.ok && flakes.before !== undefined) {
    const before = deps.programs.locate(flakes.before, program as string);
    if (before.ok) {
      deps.log(`Tools: ${label} still runs the version before its update, which has not built`);
      flake = flakes.before;
      located = before;
    }
  }
  if (!located.ok)
    return refused(
      located.state === 'building'
        ? `${label} is still building (${command.tool} is built once, in the background): try again shortly`
        : `${label} could not be built: ${located.sentence}; it is being built again, so try again shortly`,
    );

  // Preparation consumes the same absolute budget as the child. Do not restore a relative timeout after Vault or IO.
  const remaining = deadline === undefined ? Infinity : deadline - deps.clock.nowMs();
  if (remaining <= 0) return refused(`${label} reached its renewal deadline; no program was started`);
  const timeout = Math.min(Math.max(command.timeoutMs ?? DEFAULT_RUN_MS, 1_000), MAX_RUN_MS, remaining);
  const release = deps.permit(located.path);
  let result: Awaited<ReturnType<ToolRunDeps['spawn']['run']>>;
  try {
    result = await deps.spawn.run(located.path, args, {
      env: opened.env,
      sealed: true,
      timeout: milliseconds(timeout),
      maxBytes: MAX_RUN_OUTPUT_BYTES,
      allowTruncated: true,
      ...(command.cwd === undefined ? {} : { cwd: command.cwd }),
    });
  } catch {
    // Its built path may be gone (a nix garbage collection): forget it, so the next run builds the flake again.
    deps.programs.forget(flake);
    return refused(
      `${label} could not be started: ${program ?? 'its program'} did not run from the tool's flake; it will be built again on the next run`,
    );
  } finally {
    release();
  }

  const cut = result.truncated === true;
  const clip = (text: string): string => (cut ? text.slice(0, Math.max(0, text.length - SECRET_TAIL_BYTES)) : text);
  let stdout: string;
  let stderr: string;
  try {
    [stdout, stderr] = [await deps.mask(clip(result.stdout)), await deps.mask(clip(result.stderr))];
  } catch {
    return refused(`${label} ran, but its output could not be checked for secrets, so none of it is shown`);
  }
  deps.log(
    command.quiet === true || command.ferret === undefined
      ? `Tools: ran ${label} (exit ${String(result.exitCode)})`
      : `Tools: ferret ${command.ferret} ran ${label} (exit ${String(result.exitCode)})`,
  );
  return { ran: true, exitCode: result.exitCode, signal: result.signal, stdout, stderr, truncated: cut };
}

/** The names the install's secret pointers stand for: what a card for the person must be asked in, in order, each once. */
const secretNames = (secrets: Readonly<Record<string, string>>): string =>
  [...new Set(Object.values(secrets).map(reference => reference.replace(/^\$\{secret:|\}$/gu, '')))].join(', ');
