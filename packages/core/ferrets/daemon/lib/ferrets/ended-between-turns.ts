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
  // The daemon's session files serve both halves (`SessionFiles.port`); a port without the read answers nothing.
  const session = core.ports.session as (FerretSessionPort & SessionExitRead) | undefined;
  const from = await session?.exitedFrom?.(ferret).catch(() => undefined);
  return from === undefined ? undefined : finishedItsTurn(from);
}
