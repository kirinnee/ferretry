/**
 * THE FIGURES WATCH, WIRED TO THE ROUTES. The watch (figures-watch.ts) is pure; this builds it, adds the one job that runs it, and
 * hands the routes what they need of it: `follow` for the routes of ONE ferret (Context, Time, Pack, Calls), `followCost` for the
 * cost card, `followAll` for Insights, and `afterIngest` for the ingest pass. Interest is recorded only AFTER a read was allowed and
 * the ferret was found (a refused ferret or a made-up id throws before), so nobody can make the daemon look at what it should not.
 */
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import { decodeParameter, type KernelPorts, queryValue, type RouteHandler } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { FiguresChanged } from '../../../contract/index.ts';
import { FiguresWatch } from './figures-watch.ts';

/** How often the ferrets a page is looking at are looked at (nothing at all while no page is). */
const LIVE_TICK = milliseconds(1_000);

export interface LiveWiring {
  /** A route of one ferret (`:ferretId`): a read that succeeds is interest in that ferret and its helpers. */
  readonly follow: (handler: RouteHandler) => RouteHandler;
  /** The cost route: `?under=` names one ferret (id or name); none names every running ferret. */
  readonly followCost: (handler: RouteHandler) => RouteHandler;
  /** A route that adds up every running ferret (Insights). */
  readonly followAll: (handler: RouteHandler) => RouteHandler;
  /** An ingest pass ended: a session newly in the index moves what Insights adds up, with no ferret's file moving. */
  readonly afterIngest: (pass: { readonly ingested: number }) => void;
}

/** A read that was allowed: an answer, or "nothing changed" (the reach is checked before any tag is compared). */
const allowed = (status: number): boolean => (status >= 200 && status < 300) || status === 304;

export function wireLive(deps: {
  readonly kernel: Pick<KernelPorts, 'events' | 'jobs'>;
  readonly nowMs: () => number;
  readonly ferrets: Pick<FerretsApi, 'list' | 'resolve'>;
  /** Where a ferret's transcript is (file name and size), from one look at it. */
  readonly mark: (ferret: FerretId) => Promise<string | undefined>;
  /** A ferret moved: the figure held for it is stale. */
  readonly moved?: (ferret: FerretId) => void;
}): LiveWiring {
  const { kernel, ferrets } = deps;
  const watch = new FiguresWatch({
    nowMs: deps.nowMs,
    ferrets: async () => await ferrets.list(),
    mark: deps.mark,
    announce: () => kernel.events.publish(FiguresChanged, {}),
    ...(deps.moved === undefined ? {} : { moved: deps.moved }),
  });
  kernel.jobs.add({ id: 'usage-live', schedule: { every: LIVE_TICK }, run: async () => await watch.tick() });
  return {
    follow: handler => async call => {
      const answer = await handler(call);
      const named = decodeParameter(call.params.get('ferretId') ?? '');
      if (named !== undefined && named !== '' && allowed(answer.status)) watch.touch(named);
      return answer;
    },
    followCost: handler => async call => {
      const answer = await handler(call);
      if (allowed(answer.status)) {
        const reference = queryValue(call.request, 'under');
        const address = reference === undefined ? undefined : await ferrets.resolve(reference);
        if (address === undefined) watch.touchAll();
        else if (address.kind === 'ferret') watch.touch(address.id);
      }
      return answer;
    },
    followAll: handler => async call => {
      const answer = await handler(call);
      if (allowed(answer.status)) watch.touchAll();
      return answer;
    },
    afterIngest: pass => {
      if (pass.ingested > 0) watch.noteMoved();
    },
  };
}
