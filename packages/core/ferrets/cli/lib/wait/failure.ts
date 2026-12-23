import { classifyUnreachable, KERNEL_REFUSALS } from '@ferretry/kernel/contract';

/**
 * What a failed look of `fy wait` says about the machine, when it says anything:
 * - `away`: the daemon was not there to answer (refused, dropped, still starting, no address yet), a look that ran out
 *   of time, or a 503 (it is up but not serving: a start that is not finished, admission closed). Told once the helper
 *   was read, a wait keeps looking.
 * - `updated`: the client found another build than the one it had already seen match, and sent nothing.
 * - `unavailable` / `unresponsive`: the older transport names.
 * Every other answer (401, 403, 404, 409, 500, a refusal of the client's guard) is the caller's to see.
 */
export type WaitFailure = 'unavailable' | 'unresponsive' | 'away' | 'updated';

export function waitFailureOf(error: unknown): WaitFailure | undefined {
  if (!(error instanceof Error)) return undefined;
  const fields = error as { status?: unknown; exitCode?: unknown; timedOut?: unknown; code?: unknown; name: string };
  if (fields.code === KERNEL_REFUSALS.machineUpdated.code) return 'updated';
  if (typeof fields.status === 'number') return fields.status === 503 ? 'away' : undefined;
  if (classifyUnreachable(error) !== undefined || fields.name === 'TimeoutError') return 'away';
  if (typeof fields.exitCode === 'number') return undefined;
  if (fields.timedOut === true) return 'unresponsive';
  return /Transport/.test(fields.name) ? 'unavailable' : undefined;
}
