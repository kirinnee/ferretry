import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import { ferretOf } from '@ferretry/core-gate/contract';
import {
  ApiError,
  conditionalTag,
  decodeParameter,
  jsonResponse,
  type KernelPorts,
  queryValue,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { CallMeterApi } from '@ferretry/plugin-terminals/contract';
import { milliseconds } from '@ferretry/std';
import { type AnalyticsPricingRate, ferretReach } from '../../contract/index.ts';
import type { FoldReads, FoldReadsDeps } from '../lib/context/fold-reads.ts';
import type { TimeWindow } from '../lib/time/assemble.ts';
import { TimeFoldCache } from '../lib/time/cache.ts';
import { TimeAnalyzer } from '../lib/time/analyzer.ts';
import { TimeBetweenReader } from '../lib/time/between.ts';
import { TimeCallsAnalyzer } from '../lib/time/calls-analyzer.ts';
import { TimePackAnalyzer } from '../lib/time/pack.ts';
import { TimePackCallsAnalyzer } from '../lib/time/pack-calls.ts';

/** A window edge: whole milliseconds from the start of the timeline. Anything else is no window. */
const edge = (value: string | undefined, name: string): number | undefined => {
  if (value === undefined || value === '') return undefined;
  const parsed = /^\d{1,15}$/u.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(parsed))
    throw new ApiError(400, `${name} is a whole number of milliseconds from the start`, 'invalid_query');
  return parsed;
};

/** `?breakdown=1`: the exact sum by what the ferret did is the biggest part of an answer, so it is sent only to a page that draws it. */
const wanted = (call: Parameters<RouteHandler>[0]): boolean => queryValue(call.request, 'breakdown') === '1';

/** The ferret the path names and what the caller may read: the standing Gate admitted it, never a header or a query value. */
function askedFor(
  call: Parameters<RouteHandler>[0],
  ferrets: Pick<FerretsApi, 'mayTouch'>,
): { readonly id: FerretId; readonly mayRead: (ferret: string) => boolean } {
  const id = decodeParameter(call.params.get('ferretId') ?? '');
  if (id === undefined || id === '')
    throw new ApiError(400, 'the ferret id in the path is not usable', 'invalid_ferret_id');
  const mayRead = ferretReach(ferretOf(call), (from, ferret) => ferrets.mayTouch(from as FerretId, ferret as FerretId));
  if (!mayRead(id)) throw new ApiError(403, 'a ferret reads the time of its own lineage only', 'forbidden');
  return { id: id as FerretId, mayRead };
}

/**
 * `GET /v1/ferrets/:ferretId/time?from=&to=&breakdown=1`: one ferret's timeline (`contract/time.ts`). `from` and `to` are millisecond offsets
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
    const { id } = askedFor(call, ferrets);
    const window: TimeWindow = {
      from: edge(queryValue(call.request, 'from'), 'from'),
      to: edge(queryValue(call.request, 'to'), 'to'),
    };
    if (window.from !== undefined && window.to !== undefined && window.from >= window.to)
      throw new ApiError(400, 'from must be before to', 'invalid_query');
    return jsonResponse(await analyzer.analyze(id, window, { breakdown: wanted(call) }));
  };
}

/**
 * `GET /v1/ferrets/:ferretId/time/pack`: a lead and everything under it (`contract/time-pack.ts`). The same row and the same reach as
 * Time: every ferret of the answer passes the caller's `mayTouch`, so a ferret never sees its lead, a sibling or a count of them.
 */
export function timePackHandler(
  analyzer: Pick<TimePackAnalyzer, 'analyze'> & Partial<Pick<TimePackAnalyzer, 'tag' | 'whole'>>,
  ferrets: Pick<FerretsApi, 'mayTouch'>,
): RouteHandler {
  return async call => {
    const { id, mayRead } = askedFor(call, ferrets);
    const options = { breakdown: wanted(call) };
    // The reach was checked above, before any tag is compared. The tag is made before the answer is, and rides only a whole one.
    const tag = await analyzer.tag?.(id, mayRead, options);
    const named = tag === undefined ? undefined : conditionalTag(call.request, tag);
    if (named?.held === true) return { status: 304, headers: new Map([['etag', named.etag]]), body: '' };
    const answer = await analyzer.analyze(id, mayRead, options);
    // Only an answer whose every lane and cost was read to its end carries the tag: a cost that could not be read is said, not tagged.
    return jsonResponse(
      answer,
      200,
      named === undefined || analyzer.whole?.(answer) !== true ? {} : { etag: named.etag },
    );
  };
}

/**
 * `GET /v1/ferrets/:ferretId/time/calls`: the slow and heavy calls of one ferret (`contract/time-calls.ts`). The caller's reach is
 * checked HERE, before the call meter is asked: the meter's port does not check who asks.
 */
export function timeCallsHandler(
  analyzer: Pick<TimeCallsAnalyzer, 'analyze'>,
  ferrets: Pick<FerretsApi, 'mayTouch'>,
): RouteHandler {
  return async call => jsonResponse(await analyzer.analyze(askedFor(call, ferrets).id));
}

/**
 * `GET /v1/ferrets/:ferretId/time/pack/calls`: what ran inside the shell commands of a lead and everything under it, added up
 * (`contract/time-pack-calls.ts`). The same reach as the pack: every ferret of the answer passes the caller's `mayTouch`, and the meter
 * is asked only for ferrets the caller may read.
 */
export function timePackCallsHandler(
  analyzer: Pick<TimePackCallsAnalyzer, 'analyze'>,
  ferrets: Pick<FerretsApi, 'mayTouch'>,
): RouteHandler {
  return async call => {
    const { id, mayRead } = askedFor(call, ferrets);
    return jsonResponse(await analyzer.analyze(id, mayRead));
  };
}

/** The Time view's one route over what Usage already holds: Conversation's event read, Ferrets, the rates and Context's folds. */
export function buildTime(deps: {
  readonly kernel: Pick<KernelPorts, 'clock'>;
  readonly ferrets: Pick<FerretsApi, 'get' | 'list' | 'mayTouch'>;
  readonly conversation: Pick<ConversationApi, 'events'>;
  readonly rates: () => Promise<readonly AnalyticsPricingRate[]>;
  readonly costs: Pick<FoldReads, 'read' | 'onInvalidated'>;
  /** The call meter of Terminals, when that plugin is on and this daemon runs one. */
  readonly meter?: () => CallMeterApi | undefined;
}): {
  readonly time: RouteHandler;
  readonly pack: RouteHandler;
  readonly calls: RouteHandler;
  readonly packCalls: RouteHandler;
  readonly between: TimeBetweenReader;
} {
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
    list: async () => await ferrets.list(),
    rates: deps.rates,
    nowMs: () => kernel.clock.nowMs(),
    yieldToLoop: async () => await kernel.clock.sleep(milliseconds(0)),
  });
  const pack = new TimePackAnalyzer({
    analyzer,
    onInvalidated: listener => deps.costs.onInvalidated(listener),
    get: async ferret => await ferrets.get(ferret),
    list: async () => await ferrets.list(),
    rates: deps.rates,
    nowMs: () => kernel.clock.nowMs(),
  });
  const calls = new TimeCallsAnalyzer({
    analyzer,
    get: async ferret => await ferrets.get(ferret),
    meter: deps.meter ?? (() => undefined),
    nowMs: () => kernel.clock.nowMs(),
  });
  const packCalls = new TimePackCallsAnalyzer({
    analyzer,
    get: async ferret => await ferrets.get(ferret),
    list: async () => await ferrets.list(),
    meter: deps.meter ?? (() => undefined),
    nowMs: () => kernel.clock.nowMs(),
    yieldToLoop: async () => await kernel.clock.sleep(milliseconds(0)),
  });
  return {
    time: timeHandler(analyzer, ferrets),
    pack: timePackHandler(pack, ferrets),
    calls: timeCallsHandler(calls, ferrets),
    packCalls: timePackCallsHandler(packCalls, ferrets),
    between: new TimeBetweenReader({
      analyzer,
      get: async ferret => await ferrets.get(ferret),
      nowMs: () => kernel.clock.nowMs(),
    }),
  };
}
