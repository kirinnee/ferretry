import { ApiError, jsonResponse, type CallContext, type RouteHandler } from '@ferretry/kernel/contract';
import { ferretOf, parseActor } from '@ferretry/core-gate/contract';
import { WardenAckBodySchema } from '../../contract/stops.ts';
import { parseBody } from '../lib/body.ts';
import type { StopLadderService } from '../lib/stop-ladder-service.ts';

/** A connector reads nothing and answers nothing here; a call with no credential is not a caller. */
function known(call: CallContext): void {
  if (
    call.credential === undefined ||
    call.credential.tokenClass === 'connector' ||
    parseActor(call.actor ?? '').kind === 'connector'
  )
    throw new ApiError(403, 'Only the owner or a ferret that was asked can answer a stop.', 'owner_only');
}

/**
 * `fy warden ack` and `fy warden stops`. A ferret answers what was asked of it (its login says who it is, never its words);
 * the owner answers any. The ladder, not this file, decides what each caller may take (`stop-points.ts` `ackStops`).
 */
export function stopRoutes(ladder: Pick<StopLadderService, 'ack' | 'list'>): Readonly<Record<string, RouteHandler>> {
  return {
    'POST /v1/warden/stops/ack': async call => {
      known(call);
      const { numbers, outcome, words, amountUsd } = await parseBody(call.request, WardenAckBodySchema, {
        maxBytes: 4096,
      });
      const ferret = ferretOf(call);
      return jsonResponse(
        await ladder.ack(
          { numbers, outcome, words, ...(amountUsd === undefined ? {} : { amountUsd }) },
          ferret === undefined ? { kind: 'owner' } : { kind: 'ferret', id: ferret },
        ),
      );
    },
    'GET /v1/warden/stops': async call => {
      known(call);
      if (ferretOf(call) !== undefined) throw new ApiError(403, 'Only the owner reads the open points.', 'owner_only');
      return jsonResponse({ stops: await ladder.list() });
    },
  };
}
