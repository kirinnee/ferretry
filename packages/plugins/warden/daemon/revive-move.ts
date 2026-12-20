import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { PackFleetFacts } from './lib/foreign.ts';
import {
  chooseFailoverTarget,
  type MoveTargetInput,
  triedLine,
  type WardenAutoMoveService,
  type WardenMoveAttempt,
  type WardenRevivePorts,
} from './lib/index.ts';

/** What the revive's move asks of the rest of the Warden. */
export interface ReviveMoveDeps {
  /** The harness a ferret runs, as its record names it; `undefined` when it cannot be told. */
  harnessOf(sessionId: string): Promise<MoveTargetInput['source']['harness'] | undefined>;
  /** The fleet's facts as `fy recommend` reads them. Throws when they cannot be read: no login is chosen blind. */
  facts(): Promise<PackFleetFacts>;
  /** The mover, once it exists. */
  mover(): Pick<WardenAutoMoveService, 'failover'> | undefined;
}

/**
 * The revive's "another login, please" (`moveLogin`): a ferret's third death in a row on `from`. The mover PROPOSES a login (its
 * lock, its fail-closed hold read, its hourly cap and the owner's approval all apply); this module only says WHAT KIND of "no"
 * it was, because the revive treats them differently:
 *
 * - `none` — the ranking itself found no login that could take the ferret, and nothing was asked. The ONE answer that lets the
 *   ferret be started again where it was.
 * - `held` — everything else that stops the proposal: the owner holds the ferret, an approval is already open (before a
 *   restart, say), whether one was asked could not be read, the facts could not be read, the cap, or the ask was refused. An
 *   approval may be outstanding, so the ferret is not started on the login it keeps dying on.
 */
export function reviveMoveLogin(deps: ReviveMoveDeps): NonNullable<WardenRevivePorts['moveLogin']> {
  return async (sessionId, from, config, nowMs, because): Promise<WardenMoveAttempt> => {
    const harness = await deps.harnessOf(sessionId);
    const mover = deps.mover();
    if (mover === undefined || harness === undefined)
      return { kind: 'held', reason: 'nothing can check which login is ready' };
    let facts: PackFleetFacts;
    try {
      facts = await deps.facts();
    } catch (error) {
      return { kind: 'held', reason: `the logins could not be read (${errorText(error)})` };
    }
    const choice = chooseFailoverTarget({
      source: { agent: from, harness },
      named: '',
      facts,
      targets: config.autoMove.targets,
      minHeadroomPercent: config.autoMove.minHeadroomPercent,
    });
    if (choice.kind === 'none') return { kind: 'none', reason: `no login could take it. ${triedLine(choice.tried)}` };
    try {
      const { agent } = await mover.failover(
        { sessionId, source: { agent: from, harness }, named: '', because },
        config,
        nowMs,
      );
      return { kind: 'proposed', agent };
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
