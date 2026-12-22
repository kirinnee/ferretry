import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, jsonResponse, type LoopPort, type RouteHandler } from '@ferretry/kernel/contract';
import type { TerminalsApi } from '@ferretry/plugin-terminals/contract';
import { SystemViewSchema } from '../../contract/index.ts';
import { buildSystem } from '../lib/system/build.ts';
import type { SystemHistory } from '../lib/system/history.ts';

export interface SystemDeps {
  readonly nowMs: () => number;
  readonly loop: Pick<LoopPort, 'pressure' | 'machineHold' | 'machineStrain' | 'machineHealth'>;
  /** Terminals as it is now; absent when that plugin is off. */
  readonly terminals: () => Pick<TerminalsApi, 'ferretMemory'> | undefined;
  readonly ferrets: Pick<FerretsApi, 'list' | 'waitingRestarts' | 'rosterComplete'>;
  /** The last hour the daemon kept in memory. */
  readonly history: Pick<SystemHistory, 'rows'>;
}

/** A source that throws or is missing is "not known" in the answer, never a failed page. */
const attempt = async <T>(read: () => T | Promise<T> | undefined): Promise<T | undefined> => {
  try {
    return await read();
  } catch {
    return undefined;
  }
};

/**
 * `GET /v1/usage/system`: the machine and the ferrets' memory as the daemon already holds them (`contract/system.ts`). It reads
 * what the kernel, the limits watcher and the restart queue keep in memory, and no file per ferret. A PERSON's: the answer names
 * every ferret and the machine's totals, so a ferret is refused here as well as by the manifest's `caller: 'person'`.
 */
export function systemHandler(deps: SystemDeps): RouteHandler {
  return async call => {
    if (ferretOf(call) !== undefined)
      throw new ApiError(403, 'machine totals and other ferrets’ names are not for a ferret', 'forbidden');
    const [memory, restarts, list, complete] = await Promise.all([
      attempt(() => deps.terminals()?.ferretMemory?.()),
      attempt(() => deps.ferrets.waitingRestarts?.()),
      attempt(() => deps.ferrets.list()),
      attempt(() => deps.ferrets.rosterComplete?.()),
    ]);
    // A list that is empty or partial while the records load is not the roster: only a complete one is read as the ferrets.
    const ferrets = (complete === true ? list : undefined)?.map(ferret => ({
      id: ferret.id as string,
      name: ferret.name,
      running: ferret.state !== 'stopped',
    }));
    const view = buildSystem({
      nowMs: deps.nowMs(),
      pressure: deps.loop.pressure?.(),
      hold: deps.loop.machineHold?.(),
      strain: deps.loop.machineStrain?.(),
      health: deps.loop.machineHealth?.(),
      memory,
      restarts,
      ferrets,
      rosterLoading: complete === false,
      history: deps.history.rows(),
    });
    return jsonResponse(SystemViewSchema.parse(view));
  };
}
