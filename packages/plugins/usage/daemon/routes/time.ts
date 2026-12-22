import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import { ferretOf } from '@ferretry/core-gate/contract';
import {
  ApiError,
  decodeParameter,
  jsonResponse,
  type KernelPorts,
  queryValue,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { milliseconds } from '@ferretry/std';
import { type AnalyticsPricingRate, ferretReach } from '../../contract/index.ts';
import type { FoldReads, FoldReadsDeps } from '../lib/context/fold-reads.ts';
import type { TimeWindow } from '../lib/time/assemble.ts';
import { TimeFoldCache } from '../lib/time/cache.ts';
import { TimeAnalyzer } from '../lib/time/analyzer.ts';

/** A window edge: whole milliseconds from the start of the timeline. Anything else is no window. */
const edge = (value: string | undefined, name: string): number | undefined => {
  if (value === undefined || value === '') return undefined;
  const parsed = /^\d{1,15}$/u.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(parsed))
    throw new ApiError(400, `${name} is a whole number of milliseconds from the start`, 'invalid_query');
  return parsed;
};

/**
 * `GET /v1/ferrets/:ferretId/time?from=&to=`: one ferret's timeline (`contract/time.ts`). `from` and `to` are millisecond offsets
 * from its first event and cut the part drawn; the totals, the longest waits and the cost always cover all of it.
 *
 * The same reach as Context: a person reads any ferret's, and a FERRET reads its own lineage only (itself and its helpers,
 * Ferrets' `mayTouch`), the caller being the standing Gate admitted, never a header or a query value.
 */
export function timeHandler(
  analyzer: Pick<TimeAnalyzer, 'analyze'>,
  ferrets: Pick<FerretsApi, 'mayTouch'>,
): RouteHandler {
  return async call => {
    const id = decodeParameter(call.params.get('ferretId') ?? '');
    if (id === undefined || id === '')
      throw new ApiError(400, 'the ferret id in the path is not usable', 'invalid_ferret_id');
    const window: TimeWindow = {
      from: edge(queryValue(call.request, 'from'), 'from'),
      to: edge(queryValue(call.request, 'to'), 'to'),
    };
    if (window.from !== undefined && window.to !== undefined && window.from >= window.to)
      throw new ApiError(400, 'from must be before to', 'invalid_query');
    const mayRead = ferretReach(ferretOf(call), (from, ferret) =>
      ferrets.mayTouch(from as FerretId, ferret as FerretId),
    );
    if (!mayRead(id)) throw new ApiError(403, 'a ferret reads the time of its own lineage only', 'forbidden');
    return jsonResponse(await analyzer.analyze(id as FerretId, window));
  };
}

/** The Time view's one route over what Usage already holds: Conversation's event read, Ferrets, the rates and Context's folds. */
export function buildTime(deps: {
  readonly kernel: Pick<KernelPorts, 'clock'>;
  readonly ferrets: Pick<FerretsApi, 'get' | 'mayTouch'>;
  readonly conversation: Pick<ConversationApi, 'events'>;
  readonly rates: () => Promise<readonly AnalyticsPricingRate[]>;
  readonly costs: Pick<FoldReads, 'read'>;
}): RouteHandler {
  const { kernel, ferrets, conversation } = deps;
  const events: FoldReadsDeps['events'] = async (ferret, options) => {
    if (conversation.events === undefined)
      throw new ApiError(503, 'Conversation offers no transcript read on this daemon.', 'plugin_unavailable');
    return await conversation.events(ferret, options);
  };
  const analyzer = new TimeAnalyzer({
    events,
    costs: deps.costs,
    cache: new TimeFoldCache(),
    get: async ferret => await ferrets.get(ferret),
    rates: deps.rates,
    nowMs: () => kernel.clock.nowMs(),
    yieldToLoop: async () => await kernel.clock.sleep(milliseconds(0)),
  });
  return timeHandler(analyzer, ferrets);
}
