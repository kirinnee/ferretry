/**
 * How Ferrets runs Git (today's `adapters/git/runner.ts`, the pure half): the hardened arguments, the scrubbed
 * environment and the limits. The process itself is the kernel's (`kernel.spawn`); see `adapters/git/runner.ts`.
 */

import { ApiError } from '@ferretry/kernel/contract';
import { gitAdviceAnywhere } from '@ferretry/std';

export const DEFAULT_GIT_TIMEOUT_MS = 10_000;
export const DEFAULT_GIT_STDOUT_LIMIT = 1024 * 1024;
export const DEFAULT_GIT_STDERR_LIMIT = 64 * 1024;

// The hardened arguments and the scrubbed environment are owned by the shared tree index (`contract/tree-git.ts`,
// &F6061 U2): a ferret's file index and a project's must hold Git the same way, so there is one definition.
export { gitEnvironment, HARDENED_GIT_ARGUMENTS } from '../../../contract/tree-git.ts';

/**
 * Git could not be started because the program is not on this computer. A refusal the caller can read (409, the code
 * `git_not_installed`), not the bare 500 that hid the reason in the log. It is an `ApiError` so every route that lets a
 * git failure through answers with these words without each one learning about git. `advice` ends the sentence with the line of the
 * package manager that IS on the computer (`gitAdvice`); without one it names the commonest lines (`gitAdviceAnywhere`). The
 * lines come from the one table in `@ferretry/std`, and the answer is offered, never run.
 */
export class GitNotInstalledError extends ApiError {
  constructor(advice: string = gitAdviceAnywhere()) {
    super(409, `git is not on this computer, and this needs it. ${advice} Then run this again.`, 'git_not_installed');
    this.name = 'GitNotInstalledError';
  }
}

/**
 * Whether a spawn failure means the program itself is not there (Bun: `ENOENT`, "Executable not found in $PATH") and not a
 * missing working folder (also `ENOENT`, but from `posix_spawn`). Total: anything else is `false`.
 */
export function isProgramMissing(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, syscall, message } = error as { code?: unknown; syscall?: unknown; message?: unknown };
  if (typeof message === 'string' && message.startsWith('Executable not found')) return true;
  return code === 'ENOENT' && syscall === undefined;
}

export class GitProcessError extends Error {
  constructor(
    readonly code: 'invalid_limit' | 'spawn_failed',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'GitProcessError';
  }
}

export function checkedLimit(value: number | undefined, fallback: number, label: string): number {
  const limit = value ?? fallback;
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new GitProcessError('invalid_limit', `${label} must be a non-negative safe integer`);
  }
  return limit;
}
