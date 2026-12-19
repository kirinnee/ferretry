import { spawn } from 'node:child_process';
import type { Launched } from '../lib/hello.ts';
import type { HostedKind } from '../lib/kinds.ts';
import { planLaunch, scopeCommand, type LaunchPlan } from '../lib/launch.ts';

/** How long the proof may take before the scope is judged not to work. */
const PROBE_TIMEOUT_MS = 10_000;

/** Runs `argv` with exactly `environment` and answers its exit code (`undefined`: it did not start, or timed out). */
export type RunProbe = (
  argv: readonly string[],
  environment: Readonly<Record<string, string>>,
) => Promise<number | undefined>;

/** The real probe: starts the program with exactly that environment, ends it after `timeoutMs`. */
export const probeRunner =
  (timeoutMs: number): RunProbe =>
  (argv, environment) =>
    new Promise(resolve => {
      const [program, ...args] = argv;
      const child = spawn(program as string, args, { env: { ...environment }, stdio: 'ignore' });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve(undefined);
      }, timeoutMs);
      child.once('error', () => {
        clearTimeout(timer);
        resolve(undefined);
      });
      child.once('exit', code => {
        clearTimeout(timer);
        resolve(code ?? undefined);
      });
    });

export interface ScopePlannerOptions {
  readonly kind: HostedKind;
  readonly product: string;
  readonly platform: NodeJS.Platform;
  readonly executable: readonly string[];
  /** The sealed base environment, plus (Linux) the two names that reach the user's manager. */
  readonly environment: Readonly<Record<string, string>>;
  readonly probe?: RunProbe;
}

/**
 * The plan for each start. On Linux the exact scope (same slice, same four properties) is run around `true` FIRST, the
 * way a ferret's is: a manager that went away, or one that refuses a property, means the process runs unconfined and
 * the plan says so, instead of a start that fails with no process at all. Elsewhere there is nothing to probe.
 */
export function scopePlanner(options: ScopePlannerOptions): (launched: Launched) => Promise<LaunchPlan> {
  const probe = options.probe ?? probeRunner(PROBE_TIMEOUT_MS);
  return async launched => {
    const userManager =
      options.platform === 'linux' && (await probe([...scopeCommand(options), 'true'], options.environment)) === 0;
    return planLaunch({
      kind: options.kind,
      launched,
      executable: options.executable,
      product: options.product,
      platform: options.platform,
      userManager,
      environment: options.environment,
    });
  };
}
