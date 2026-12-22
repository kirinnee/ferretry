/**
 * A `git` that is a table: the kernel's spawn answers each command from a script instead of starting one, over the same file
 * roots a real run uses (files, no process). What git REALLY prints is proved in `tests/integration/`; a unit test uses this to
 * prove what the move does with each answer (and each refusal) git can give.
 */
import type { KernelPorts } from '@ferretry/kernel/contract';
import { realKernel } from './real-git.ts';

export interface Answer {
  readonly exitCode?: number;
  readonly stdout?: string | Uint8Array;
  readonly stderr?: string;
  readonly stdoutTruncated?: boolean;
  readonly stderrTruncated?: boolean;
  readonly timedOut?: boolean;
}
export interface Invocation {
  /** The subcommand and its arguments, without the hardening switches git is always given. */
  readonly args: readonly string[];
  readonly stdin: Uint8Array | string | undefined;
  readonly cwd: string | undefined;
  readonly env: Readonly<Record<string, string>> | undefined;
}

/** The command from a full argument list: past `--no-optional-locks` and every `-c name=value`. */
export function subcommand(args: readonly string[]): readonly string[] {
  let at = 0;
  while (at < args.length && (args[at] === '--no-optional-locks' || args[at] === '-c' ? true : false))
    at += args[at] === '-c' ? 2 : 1;
  return args.slice(at);
}

export function scriptedKernel(
  script: (invocation: Invocation) => Answer | undefined,
  options: { readonly worktrees?: string } = {},
): Pick<KernelPorts, 'roots' | 'spawn' | 'clock'> & { readonly runs: Invocation[] } {
  const real = realKernel(new Map(), options.worktrees);
  const runs: Invocation[] = [];
  return {
    ...real,
    runs,
    spawn: {
      ...real.spawn,
      runBytes: async (
        _program: string,
        args: readonly string[],
        spawnOptions?: {
          readonly stdin?: unknown;
          readonly cwd?: string | { readonly describe: string };
          readonly env?: unknown;
        },
      ) => {
        const invocation: Invocation = {
          args: subcommand(args),
          stdin: spawnOptions?.stdin as Uint8Array | string | undefined,
          cwd: typeof spawnOptions?.cwd === 'string' ? spawnOptions.cwd : spawnOptions?.cwd?.describe,
          env: spawnOptions?.env as Readonly<Record<string, string>> | undefined,
        };
        runs.push(invocation);
        const answer = script(invocation) ?? { exitCode: 1, stderr: `unscripted git ${invocation.args.join(' ')}` };
        const out =
          typeof answer.stdout === 'string'
            ? new TextEncoder().encode(answer.stdout)
            : (answer.stdout ?? new Uint8Array());
        return {
          exitCode: answer.exitCode ?? 0,
          stdout: out,
          stderr: answer.stderr ?? '',
          stdoutTruncated: answer.stdoutTruncated ?? false,
          stderrTruncated: answer.stderrTruncated ?? false,
          timedOut: answer.timedOut ?? false,
        };
      },
    },
  } as never;
}
