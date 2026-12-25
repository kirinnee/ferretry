/**
 * The end-outside rows, answered. Who may call each is checked HERE first, because a route declares only "a person" or "any":
 *
 * - `POST /v1/ferrets/:ferretId/end-outside` is that FERRET's own, exactly: its own credential, the same id as the path. Not a lead
 *   for a helper, not a helper for its lead (`mayTouch` would allow both), and never a person: a person answers cards, a ferret asks.
 * - the card list and both answers are a PERSON's: a ferret credential is refused whatever the manifest says.
 */
import { ferretOf, isFerretCall } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { TerminalsEndpoints } from '../../../contract/index.ts';
import { rowsOf } from '../runtime/mounts/rows.ts';
import { actorOf } from './audit.ts';
import type { CleanUpPassService } from './pass-service.ts';
import type { EndOutsideService } from './service.ts';

export function onlyFerret(call: CallContext, ferret: string): void {
  const caller = ferretOf(call);
  if (caller === undefined || caller !== ferret)
    throw new ApiError(403, 'only a ferret itself may ask to end processes outside its own group', 'forbidden');
}

export function onlyPerson(call: CallContext): void {
  if (isFerretCall(call) || ferretOf(call) !== undefined)
    throw new ApiError(403, 'only a person answers these requests', 'forbidden');
}

export function endOutsideRouteHandlers(service: Pick<EndOutsideService, 'ask' | 'list' | 'answer' | 'status'>) {
  return serveEndpoints(
    rowsOf(TerminalsEndpoints, 'endOutside', 'endStatus', 'endRequests', 'answerEnd', 'answerEndOwn'),
    {
      endStatus: async ({ call, params }) => {
        onlyFerret(call, params.ferretId);
        return await service.status(params.ferretId);
      },
      endOutside: async ({ call, params, body }) => {
        onlyFerret(call, params.ferretId);
        return await service.ask(params.ferretId, body, actorOf(call));
      },
      endRequests: async ({ call }) => {
        onlyPerson(call);
        return await service.list();
      },
      answerEnd: async ({ call, params, body }) => {
        onlyPerson(call);
        return await service.answer('fleet', params.ask, body, actorOf(call));
      },
      answerEndOwn: async ({ call, params, body }) => {
        onlyPerson(call);
        return await service.answer('terminal', params.ask, body, actorOf(call));
      },
    },
  );
}

/**
 * The clean-up pass rows. Only a PERSON gives, reads or takes back a pass: a ferret credential is refused whatever the manifest says
 * (a ferret never gives itself leave, and a lead does not give its helper one).
 */
export function passRouteHandlers(service: Pick<CleanUpPassService, 'view' | 'give' | 'takeBack'>) {
  return serveEndpoints(rowsOf(TerminalsEndpoints, 'cleanUpPass', 'giveCleanUpPass', 'takeBackCleanUpPass'), {
    cleanUpPass: async ({ call, params }) => {
      onlyPerson(call);
      return await service.view(params.ferretId);
    },
    giveCleanUpPass: async ({ call, params, body }) => {
      onlyPerson(call);
      return await service.give(params.ferretId, body, actorOf(call));
    },
    takeBackCleanUpPass: async ({ call, params }) => {
      onlyPerson(call);
      return await service.takeBack(params.ferretId, actorOf(call));
    },
  });
}
