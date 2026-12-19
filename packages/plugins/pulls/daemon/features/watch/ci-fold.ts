import type { CiState } from '../../../contract/index.ts';

/** One check run or workflow run, as far as the fold needs it. */
export interface CiSignal {
  readonly status?: string | null | undefined;
  readonly conclusion?: string | null | undefined;
}

const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);
const PASSED = new Set(['success', 'neutral', 'skipped', 'stale']);
const WAITING = new Set(['queued', 'waiting', 'pending', 'requested']);

/**
 * One word for a commit's CI from every check run and workflow run it has. Worst first: a failure shows at once even
 * while other runs go on (that is the moment to tell), then running, queued, cancelled, passing. `action_required` (a
 * run waiting for somebody to approve it) counts as queued, not as a failure. No runs at all reads `none`.
 */
export function foldCi(signals: readonly CiSignal[]): CiState {
  if (signals.length === 0) return 'none';
  let failed = false;
  let running = false;
  let queued = false;
  let cancelled = false;
  for (const signal of signals) {
    const status = signal.status ?? '';
    const conclusion = signal.conclusion ?? '';
    if (status === 'in_progress') running = true;
    else if (WAITING.has(status)) queued = true;
    else if (FAILED.has(conclusion)) failed = true;
    else if (conclusion === 'cancelled') cancelled = true;
    else if (conclusion === 'action_required') queued = true;
    else if (!PASSED.has(conclusion)) queued = true;
  }
  if (failed) return 'failing';
  if (running) return 'running';
  if (queued) return 'queued';
  if (cancelled) return 'cancelled';
  return 'passing';
}

/** What one check or run shows on a PR page, as far as a fingerprint needs it. */
export interface CheckFace extends CiSignal {
  readonly id?: number | undefined;
  readonly name?: string | null | undefined;
}

/**
 * A short, stable fingerprint of the per-check data a PR page draws (each check's name, state and result, in a fixed order).
 * It moves when ONE check moves even if the folded word (`running`) does not, so the page is told to read again.
 */
export function fingerprintChecks(checks: readonly CheckFace[]): string {
  const lines = checks.map(
    check => `${check.id ?? ''}|${check.name ?? ''}|${check.status ?? ''}|${check.conclusion ?? ''}`,
  );
  let hash = 0x811c9dc5;
  for (const char of lines.sort().join('\n')) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return `${checks.length}:${hash.toString(16)}`;
}

/** Whether a run is queued or running now (it keeps a repository hot). */
export const isActiveSignal = (signal: CiSignal): boolean =>
  signal.status === 'in_progress' || WAITING.has(signal.status ?? '');
