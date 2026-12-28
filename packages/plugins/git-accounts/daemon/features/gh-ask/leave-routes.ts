import { ferretOf, OWNER_ONLY_CODE } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { GhLeaveEndpoints } from '../../../contract/index.ts';
import { actorOf } from '../../routes.ts';
import type { GhAsk } from './ask.ts';

/** What ferrets may do on GitHub without asking right now, and "Take back". A ferret gives its own back with `gh ask back`. */
export function ghLeaveRoutes(asking: Pick<GhAsk, 'standings' | 'takeBack'>) {
  const personOnly = (call: CallContext): void => {
    if (ferretOf(call) !== undefined)
      throw new ApiError(403, 'Only the person can read or take back what they allowed.', OWNER_ONLY_CODE);
  };
  const answer = async () => ({
    leaves: (await asking.standings()).map(({ ask, ferret, name, leave, until }) => ({
      ask,
      ferret,
      ...(name === undefined ? {} : { name }),
      row: leave.row,
      repo: leave.repo,
      until: new Date(until).toISOString(),
    })),
  });
  return serveEndpoints(GhLeaveEndpoints, {
    leaves: async ({ call }) => {
      personOnly(call);
      return await answer();
    },
    takeBack: async ({ call, params }) => {
      personOnly(call);
      await asking.takeBack(params.ask, actorOf(call));
      return await answer();
    },
  });
}
