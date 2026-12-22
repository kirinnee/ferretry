import { ApiError } from '@ferretry/kernel/contract';
import type { TerminalErrorCode } from '../../../../contract/index.ts';
import { SessionAttachError, type SessionAttachFailure } from '../../session/attach/index.ts';
import { SessionConsoleError } from '../../session/console/index.ts';
import { SessionProcessError, type SessionProcessFailure } from '../../session/processes/service.ts';
import { TerminalPolicyError } from '../../terminal/policy.ts';

/**
 * Every refusal this plugin's domain raises, as the status and code a client reads: ONE place, because the routes share
 * their failures (the processes and the Console both prove the pane the way an attach does). Anything not named here comes
 * back as it was, so a genuine bug still becomes a 500 rather than being blamed on the caller.
 */

/**
 * A terminal refusal, in the protocol's own vocabulary.
 *
 * The service and the tmux runtime raise their own error classes, and both live in `src/adapters`
 * where a route may not look. The composition root translates them into this once, so the routes answer
 * `capacity` with 409 instead of turning a full terminal list into a 500 about tmux.
 */
export class TerminalMountError extends Error {
  constructor(
    readonly code: TerminalErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'TerminalMountError';
  }
}

/**
 * `capacity` is a CONFLICT rather than a bad request — the request was well-formed and the fleet's current terminal count
 * is what refused it — so a client can tell "close one and retry" apart from "you asked wrongly". `upstream_failed` is 502:
 * tmux answered, and it answered with a failure, which is not the caller's fault and not a bug in the daemon either.
 */
const TERMINAL_ERROR_STATUS: Readonly<Record<TerminalErrorCode, number>> = {
  bad_request: 400,
  forbidden: 403,
  not_found: 404,
  capacity: 409,
  conflict: 409,
  unavailable: 503,
  upstream_failed: 502,
};

export const ATTACH_REFUSALS: Readonly<
  Record<SessionAttachFailure, { readonly status: number; readonly code: string }>
> = {
  missing_registration: { status: 409, code: 'attach_registration_missing' },
  pane_unavailable: { status: 409, code: 'attach_pane_unavailable' },
  identity_mismatch: { status: 409, code: 'attach_identity_mismatch' },
  // Multiple or malformed durable records are damaged state, not a transiently absent pane.
  ambiguous_registration: { status: 500, code: 'attach_registration_ambiguous' },
  invalid_registration: { status: 500, code: 'attach_registration_invalid' },
};

const PROCESS_REFUSALS: Readonly<Record<SessionProcessFailure, { readonly status: number; readonly code: string }>> = {
  not_found: { status: 404, code: 'process_not_found' },
  changed: { status: 409, code: 'process_changed' },
  not_stoppable: { status: 409, code: 'process_not_stoppable' },
};

/**
 * The refusal a client reads for an error a handler raised, or the error itself. A policy refusal is always about the values
 * in the request — a title of control characters, a size that is not a number — so it is the caller's mistake wherever it
 * is raised.
 */
export function restate(error: unknown): unknown {
  if (error instanceof TerminalMountError)
    return new ApiError(TERMINAL_ERROR_STATUS[error.code], error.message, error.code);
  if (error instanceof TerminalPolicyError) return new ApiError(400, error.message, 'bad_request');
  if (error instanceof SessionAttachError) {
    const refusal = ATTACH_REFUSALS[error.failure];
    return new ApiError(refusal.status, error.message, refusal.code);
  }
  if (error instanceof SessionProcessError) {
    const refusal = PROCESS_REFUSALS[error.failure];
    return new ApiError(refusal.status, error.message, refusal.code);
  }
  if (error instanceof SessionConsoleError) return new ApiError(409, error.message, 'console_input_failed');
  return error;
}
