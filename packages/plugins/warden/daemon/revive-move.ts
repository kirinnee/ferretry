import type { FerretId } from '@ferretry/core-ferrets/contract';
import {
  type MoveTargetInput,
  NoMoveTargetError,
  type WardenAutoMoveService,
  type WardenMoveAttempt,
  type WardenRevivePorts,
} from './lib/index.ts';

/** What the revive's move asks of the rest of the Warden. */
export interface ReviveMoveDeps {
  /** The harness a ferret runs, as its record names it; `undefined` when it cannot be told. */
  harnessOf(sessionId: string): Promise<MoveTargetInput['source']['harness'] | undefined>;
  /** The mover, once it exists. */
  mover(): Pick<WardenAutoMoveService, 'failover' | 'goOn' | 'struckNow' | 'brokenNow'> | undefined;
}

/**
 * The revive's "another login, please" (`moveLogin`): a ferret's third death in a row on `from`. The mover PROPOSES a login, and
 * ALL of its guards run first (the ferret's identity, the owner's hold, an approval already open or unreadable, the hourly cap,
 * its lock); only then does it decide whether any login can take the ferret. This module only says WHAT KIND of "no" it was,
 * because the revive treats them differently:
 *
 * - `none` — the mover's own typed answer, `NoMoveTargetError`: every guard passed and no login can take the ferret, so
 *   nothing was asked. The ONE answer that lets the ferret be started again where it was.
 * - `held` — everything else: the owner holds the ferret, an approval is already open (before a restart, say) or cannot be
 *   read, the ferret is no longer on that login, the logins could not be read, the cap, the ask was refused, the harness or the
 *   mover is unknown. An approval may be outstanding, so the ferret is not started on the login it keeps dying on.
 */
export function reviveMoveLogin(deps: ReviveMoveDeps): NonNullable<WardenRevivePorts['moveLogin']> {
  return async (sessionId, from, config, nowMs, because): Promise<WardenMoveAttempt> => {
    const harness = await deps.harnessOf(sessionId);
    const mover = deps.mover();
    if (mover === undefined || harness === undefined)
      return { kind: 'held', reason: 'nothing can check which login is ready' };
    try {
      const { agent } = await mover.failover(
        { sessionId, source: { agent: from, harness }, named: '', because },
        config,
        nowMs,
      );
      return { kind: 'proposed', agent };
    } catch (error) {
      if (error instanceof NoMoveTargetError) return { kind: 'none', reason: error.message };
      return { kind: 'held', reason: errorText(error) };
    }
  };
}

/**
 * The revive's "go on to another login" (`goOn`): a ferret that died on a login the Warden struck off. The mover moves it by
 * itself; any answer but a move or "not struck off" says the ferret is not to be started on that login.
 */
export function reviveGoOn(deps: Pick<ReviveMoveDeps, 'mover'>): NonNullable<WardenRevivePorts['goOn']> {
  return async (view, config, nowMs) => {
    const mover = deps.mover();
    if (mover === undefined || typeof mover.goOn !== 'function') return { kind: 'not_struck' };
    try {
      return await mover.goOn(view, config, nowMs);
    } catch (error) {
      return { kind: 'held', reason: errorText(error) };
    }
  };
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A ferret's harness through the Ferrets summary: what the mover moves within. */
export const harnessOfFerret =
  (
    get: (id: FerretId) => Promise<{ readonly harness: string } | undefined>,
    family: (key: string) => MoveTargetInput['source']['harness'] | undefined,
  ) =>
  async (sessionId: string): Promise<MoveTargetInput['source']['harness'] | undefined> => {
    const summary = await get(sessionId as FerretId).catch(() => undefined);
    return summary === undefined ? undefined : family(summary.harness);
  };

/** Whether the login a ferret stands on is struck off now, with automatic moves on or off. Total: unreadable is "no". */
export function reviveLoginBroken(deps: Pick<ReviveMoveDeps, 'mover'>): NonNullable<WardenRevivePorts['loginBroken']> {
  return async (view, nowMs) => {
    const mover = deps.mover();
    if (mover === undefined || typeof mover.brokenNow !== 'function') return false;
    return await mover.brokenNow(view, nowMs).catch(() => false);
  };
}

/** Whether the login a ferret stands on is struck off now (its wait for another login is no age). Total: unreadable is "no". */
export function reviveLoginStruck(deps: Pick<ReviveMoveDeps, 'mover'>): NonNullable<WardenRevivePorts['loginStruck']> {
  return async (view, config, nowMs) => {
    const mover = deps.mover();
    if (mover === undefined || typeof mover.struckNow !== 'function') return false;
    return await mover.struckNow(view, config, nowMs).catch(() => false);
  };
}
