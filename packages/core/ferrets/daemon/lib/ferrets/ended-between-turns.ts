import type { FerretId } from '../../../contract/index.ts';
import { finishedItsTurn } from '../session/auto-resume/policy.ts';
import type { FerretsCore } from './core.ts';
import type { FerretSessionPort } from './service.ts';

/**
 * Where the journal of a ferret says its last end left it (the `from` of its latest `session.exited` event), as the session
 * files serve it. A structural slice beside the session port, so the lifecycle interface in service.ts does not grow.
 */
export interface SessionExitRead {
  exitedFrom?(ferret: FerretId): Promise<string | undefined>;
  resumedAt?(ferret: FerretId): Promise<string | undefined>;
  /** Whether a declared wait was still open at the last exit (the journal's witness: the registry no longer holds it). Throws when unreadable. */
  waitingAtEnd?(ferret: FerretId): Promise<boolean | undefined>;
}

/** Whether the ferret holds a declared wait that has not run out (no deadline is open); a registry that cannot be read counts as open. */
function hasOpenWait(core: FerretsCore, ferret: FerretId): boolean {
  try {
    const wait = core.registry.waitingOf(ferret);
    if (wait === undefined) return false;
    if (wait.until === undefined) return true;
    const until = Date.parse(wait.until);
    const now = Date.parse(core.ports.now());
    return !Number.isFinite(until) || !Number.isFinite(now) || until > now;
  } catch {
    return true;
  }
}

/** The instant of the ferret's latest `session.resumed` line (`FerretsApi.lastResumedAt`); `undefined` on any doubt. */
export async function lastResumedAt(core: FerretsCore, ferret: FerretId): Promise<string | undefined> {
  const session = core.ports.session as (FerretSessionPort & SessionExitRead) | undefined;
  return await session?.resumedAt?.(ferret).catch(() => undefined);
}

/**
 * Whether the ferret's turn was FINISHED when it ended: `true` when it sat at its prompt, `false` when it was somewhere else
 * (mid-turn, retrying, rate limited), `undefined` when that cannot be said (no journal read, no `session.exited`, a read that
 * fails). One rule with the core's boot pass (`finishedItsTurn`): a caller that brings the ferret back says nothing to one that
 * finished (`SAY_NOTHING`) and keeps today's text for every other answer.
 */
export async function endedBetweenTurns(core: FerretsCore, ferret: FerretId): Promise<boolean | undefined> {
  // A declared wait (`fy signal waiting`) ends the turn and leaves only `awaiting_user` in the journal, so the journal alone says
  // "finished" for a ferret that is waiting on something the restart may have killed. It is read BEFORE the journal: an open wait,
  // or a wait that cannot be read, is not finished: today's text is typed.
  if (hasOpenWait(core, ferret)) return false;
  // The daemon's session files serve both halves (`SessionFiles.port`); a port without the read answers nothing.
  const session = core.ports.session as (FerretSessionPort & SessionExitRead) | undefined;
  // A ferret found dead is settled first, and settling takes its wait out of the registry: the journal still has it. An open wait at
  // the last exit, or a read of it that fails, is not finished.
  const waited = await session?.waitingAtEnd?.(ferret).then(
    answer => answer,
    () => true,
  );
  if (waited === true) return false;
  const from = await session?.exitedFrom?.(ferret).catch(() => undefined);
  return from === undefined ? undefined : finishedItsTurn(from);
}
