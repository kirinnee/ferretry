import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import { ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, jsonResponse, queryValue, type RouteHandler } from '@ferretry/kernel/contract';
import { ferretReach } from '../../contract/index.ts';
import { buildLiveCost, type LiveCostInput, liveCostScope } from '../lib/context/live-cost.ts';
import { SPEND_LIMITS, type SessionSpendReader } from '../lib/context/session-spend.ts';

/** The generation of each ferret's launch evidence now (what a cached figure must have been read under); none when unreadable. */
export async function generationsOf(
  ids: readonly string[],
  generationOf: ((ferret: string) => Promise<string | undefined>) | undefined,
): Promise<ReadonlyMap<string, string> | undefined> {
  if (generationOf === undefined) return undefined;
  const out = new Map<string, string>();
  for (const id of ids) {
    const generation = await generationOf(id).catch(() => undefined);
    if (generation !== undefined) out.set(id, generation);
  }
  return out;
}

/**
 * `GET /v1/usage/cost[?under=<ferret>]`: the rolling cost of live sessions (`contract/cost.ts`), answered from the cached folds
 * the background reader keeps, so it reads no transcript and returns at once; a session not read yet is named, not zero.
 *
 * The owner and a person read every session's; a FERRET reads its own lineage only (the same `mayTouch` rule as the Context
 * view), the caller being the standing Gate admitted. At most {@link SPEND_LIMITS.kept} sessions are asked for.
 */
export function costHandler(
  ferrets: Pick<FerretsApi, 'list' | 'mayTouch' | 'resolve'>,
  reader: Pick<SessionSpendReader, 'spend' | 'windowsOf'>,
  nowMs: () => number,
  generationOf?: (ferret: string) => Promise<string | undefined>,
): RouteHandler {
  return async call => {
    const reference = queryValue(call.request, 'under');
    if (reference !== undefined && reference === '') throw new ApiError(400, 'under names a ferret', 'invalid_query');
    const caller = ferretOf(call);
    const mayRead = ferretReach(caller, (from, ferret) => ferrets.mayTouch(from as FerretId, ferret as FerretId));
    // `under` is an id OR a callsign, resolved by the ONE rule Ferrets applies to every reference (an id wins, a live holder of a
    // name wins over a dormant one) BEFORE the lineage check and the cap: a name matched against ids alone would be an empty scope
    // that reads as a measured $0. A name two ferrets hold is refused, and one that names nobody is an error.
    let under: string | undefined;
    if (reference !== undefined) {
      const address = await ferrets.resolve(reference);
      if (address.kind === 'ambiguous') throw new ApiError(409, address.message, 'ambiguous_name');
      // A ferret asking after a name that is nobody's is told what it is told of one outside its lineage: its reach is the answer.
      if (address.kind === 'unknown') {
        if (caller !== undefined)
          throw new ApiError(403, 'a ferret reads the cost of its own lineage only', 'forbidden');
        throw new ApiError(404, `no ferret is called "${reference}"`, 'unknown_ferret');
      }
      under = address.id as string;
      if (!mayRead(under)) throw new ApiError(403, 'a ferret reads the cost of its own lineage only', 'forbidden');
    }
    const all = (await ferrets.list()).filter(ferret => mayRead(ferret.id));
    // The scope first, THEN the cap: a ferret asked for by name is never cut by older ferrets outside its scope.
    const asked = liveCostScope({ ferrets: all, mayRead, ...(under === undefined ? {} : { under }) }).slice(
      0,
      SPEND_LIMITS.kept,
    );
    const ids = asked.map(ferret => ferret.id as string);
    const input: LiveCostInput = {
      ferrets: all,
      askLimit: SPEND_LIMITS.kept,
      spend: reader.spend(ids, await generationsOf(ids, generationOf)),
      windowsOf: session => reader.windowsOf(session),
      nowMs: nowMs(),
      mayRead,
      ...(under === undefined ? {} : { under }),
    };
    return jsonResponse(buildLiveCost(input));
  };
}
