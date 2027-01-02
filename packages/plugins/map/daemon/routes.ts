import { ferretOf } from '@ferretry/core-gate/contract';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { ApiError, type CallContext, type FerretId } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { MapEndpoints } from '../contract/index.ts';
import type { MapActs } from './lib/acts.ts';
import { MapRefusal } from './lib/book.ts';
import { PARTS_AT_MOST } from './lib/parts.ts';

export interface MapRoutesPorts {
  readonly ferrets: Pick<FerretsApi, 'resolve' | 'mayTouch'>;
  /** A new build, all of its parts. */
  readonly parts: (ferret: FerretId) => Promise<readonly string[]>;
  /** The parts of the build that the commands of one compaction share. */
  readonly heldParts: (ferret: FerretId) => Promise<readonly string[]>;
  readonly acts: MapActs;
}

/** A ferret reads its own map and its helpers', a person any; only the ferret itself writes on it. */
export function mapRoutes({ ferrets, parts, heldParts, acts }: MapRoutesPorts) {
  const named = async (reference: string): Promise<FerretId> => {
    const address = await ferrets.resolve(reference);
    if (address.kind === 'ambiguous') throw new ApiError(409, address.message, 'ambiguous_ferret');
    if (address.kind === 'unknown') throw new ApiError(404, 'there is no such ferret', 'not_found');
    return address.id;
  };
  const read = async (call: CallContext, reference: string): Promise<FerretId> => {
    const ferret = await named(reference);
    const caller = ferretOf(call);
    // One answer for "not yours" and "not there": nobody learns from it who exists.
    if (caller !== undefined && caller !== ferret && !ferrets.mayTouch(caller, ferret))
      throw new ApiError(404, 'there is no such ferret', 'not_found');
    return ferret;
  };
  const own = async (call: CallContext, reference: string): Promise<FerretId> => {
    const caller = ferretOf(call);
    if (caller === undefined || (await named(reference)) !== caller)
      throw new ApiError(403, 'a ferret writes on its own map only', 'own_map_only');
    return caller;
  };
  return serveEndpoints(
    MapEndpoints,
    {
      read: async ({ call, params }) => ({ parts: [...(await parts(await read(call, params.ferret)))] }),
      part: async ({ call, params }) => {
        const part = Number(params.part);
        if (!Number.isInteger(part) || part < 1 || part > PARTS_AT_MOST)
          throw new ApiError(400, `a part is a number from 1 to ${PARTS_AT_MOST}`, 'invalid_part');
        const text = (await heldParts(await read(call, params.ferret)))[part - 1];
        return text === undefined ? {} : { text };
      },
      next: async ({ call, params, body }) =>
        await acts.next(await own(call, params.ferret), params.id, body.text),
      add: async ({ call, params, body }) => ({ id: await acts.add(await own(call, params.ferret), body.text) }),
      done: async ({ call, params }) => ({ closed: [...(await acts.done(await own(call, params.ferret), params.id))] }),
    },
    error => (error instanceof MapRefusal ? new ApiError(422, error.message, 'map_refused') : error),
  );
}
