import type { FerretEndCause, FerretRecord, ResumeOptions } from '../../../contract/index.ts';

/**
 * The end causes of today's `failed` phase (the Warden's `FAILED_ENDS`, the same five): an end NOBODY CHOSE (the
 * terminal vanished, a signal, a non-zero exit) or a launch that never ran. Only the daemon itself writes one, never a
 * caller's stop, and the auto-resume and the Warden read the first four as a death still owed a revive. A stop of a
 * ferret stopped for one of these is written over it, as today's stop of a `failed` session went through.
 * `login_ended` is in this set only so that such a stop is written over it too; it is NOT a death owed a revive.
 */
export const FAILED_ENDS: ReadonlySet<FerretEndCause['kind']> = new Set([
  'tmux_crashed',
  'terminal_gone',
  'signal',
  'agent_crashed',
  'start_failed',
  'login_ended',
]);

/** Why a held (daemon-origin) launch will not revive a ferret that ended on purpose. */
export const ENDED_ON_PURPOSE =
  'this ferret was stopped on purpose or finished its work, so only a deliberate resume revives it';

/** An end somebody chose: the owner's stop, or the ferret's own `signal done`. A crash, a lost terminal and the rest were nobody's choice. */
export function endedOnPurpose(record: FerretRecord): boolean {
  return record.state === 'stopped' && (record.cause?.kind === 'stopped' || record.cause?.kind === 'completed');
}

/** Tells a resume's caller what was typed for its message; a caller's own failure there never changes the resume. */
export function tellCarried(
  carried: ResumeOptions['onCarried'],
  typed: { readonly text: string; readonly turn: number; readonly file: string },
): void {
  try {
    carried?.(typed);
  } catch {
    // The caller's bookkeeping; the pointer is typed all the same.
  }
}
