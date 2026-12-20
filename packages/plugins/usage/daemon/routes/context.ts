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
import {
  type AnalyticsPricingRate,
  type SessionSpend,
  CONTEXT_FOLD_STATE,
  ContextScopeSchema,
  ferretReach,
} from '../../contract/index.ts';
import { CONTEXT_LIMITS, ContextAnalyzer } from '../lib/context/analyzer.ts';
import { FoldReads, type FoldReadsDeps } from '../lib/context/fold-reads.ts';
import { SessionSpendReader } from '../lib/context/session-spend.ts';
import { StateFoldStore } from '../adapters/context/fold-store.ts';
import { ContextRetention } from '../lib/context/retention.ts';

/**
 * `GET /v1/ferrets/:ferretId/context?scope=pack|self[&fresh=1]`: the Context view's numbers (`contract/context.ts`).
 *
 * The owner and a person read any ferret's; a FERRET reads its own lineage only (itself and its helpers: the same `mayTouch`
 * rule Ferrets applies to every per-ferret read), the caller being the standing Gate admitted, never a header or a query
 * value. `fresh=1` ignores the cache and reads the transcripts again.
 */
export function contextHandler(
  analyzer: Pick<ContextAnalyzer, 'analyze'>,
  ferrets: Pick<FerretsApi, 'mayTouch'>,
): RouteHandler {
  return async call => {
    const id = decodeParameter(call.params.get('ferretId') ?? '');
    if (id === undefined || id === '')
      throw new ApiError(400, 'the ferret id in the path is not usable', 'invalid_ferret_id');
    const scope = ContextScopeSchema.safeParse(queryValue(call.request, 'scope') ?? 'pack');
    if (!scope.success) throw new ApiError(400, 'scope is "pack" or "self"', 'invalid_query');
    const caller = ferretOf(call);
    const mayRead = ferretReach(caller, (from, ferret) => ferrets.mayTouch(from as FerretId, ferret as FerretId));
    if (!mayRead(id)) throw new ApiError(403, 'a ferret reads the context of its own lineage only', 'forbidden');
    return jsonResponse(
      await analyzer.analyze(id as FerretId, scope.data, { fresh: queryValue(call.request, 'fresh') === '1', mayRead }),
    );
  };
}

/**
 * The Context view's one route over what Usage already holds: Conversation's context read, Ferrets' lineage, the rate catalog
 * and a fold cache in Usage's state folder. One line of `daemon/index.ts` calls this and spreads `routes`.
 */
export function buildContext(deps: {
  readonly kernel: Pick<KernelPorts, 'state' | 'clock'>;
  readonly ferrets: Pick<FerretsApi, 'get' | 'list' | 'mayTouch' | 'retentionStanding'>;
  readonly conversation: Pick<ConversationApi, 'events'>;
  readonly rates: () => Promise<readonly AnalyticsPricingRate[]>;
}): {
  readonly handler: RouteHandler;
  readonly sessionSpend: (sessions: readonly string[]) => Promise<ReadonlyMap<string, SessionSpend>>;
  readonly sweep: (signal?: AbortSignal) => Promise<void>;
} {
  const { kernel, ferrets, conversation } = deps;
  const nowMs = (): number => kernel.clock.nowMs();
  const yieldToLoop = async (): Promise<void> => await kernel.clock.sleep(milliseconds(0));
  const forgotten: ((ferret: string) => void)[] = [];
  const retention = new ContextRetention({
    standing: async ferret => await ferrets.retentionStanding(ferret as FerretId),
    list: async () => await kernel.state.list(CONTEXT_FOLD_STATE),
    info: async ferret => {
      const record = await ferrets.get(ferret as FerretId);
      return record === undefined
        ? undefined
        : { live: record.state !== 'stopped', createdAt: Date.parse(record.createdAt) };
    },
    remove: async ferret => await kernel.state.remove(CONTEXT_FOLD_STATE, ferret),
    discard: ferret => {
      for (const forget of forgotten) forget(ferret);
    },
    yieldToLoop,
  });
  const disk = new StateFoldStore(kernel.state, async ferret => {
    await retention.check(ferret);
  });
  const store = {
    read: async (ferret: string) => await disk.read(ferret),
    write: async (ferret: string, fold: Parameters<typeof disk.write>[1]) =>
      await retention.write(ferret, async () => await disk.write(ferret, fold)),
  };
  // Conversation's read is additive: a build without it has no per-turn numbers and says so.
  const events: FoldReadsDeps['events'] = async (ferret, options) => {
    if (conversation.events === undefined)
      throw new ApiError(503, 'Conversation offers no per-turn transcript read on this daemon.', 'plugin_unavailable');
    return await conversation.events(ferret, options);
  };
  // ONE reader of folds for the view of every caller and for the background reader of session spend: one fold per
  // ferret, so the two can only ever show the same number.
  const reads = new FoldReads({
    events,
    store,
    standing: async ferret => await retention.check(ferret),
    duringRead: async (ferret, work) => await retention.read(ferret, work),
    nowMs,
    yieldToLoop,
    pageBytes: CONTEXT_LIMITS.pageBytes,
  });
  const analyzer = new ContextAnalyzer(
    {
      pin: ferrets => retention.hold(ferrets),
      events,
      store,
      get: async ferret => await ferrets.get(ferret),
      list: async () => await ferrets.list(),
      rates: deps.rates,
      nowMs,
      yieldToLoop,
    },
    reads,
  );
  const spend = new SessionSpendReader({
    pin: sessions => retention.hold(sessions),
    reads,
    list: async () => await ferrets.list(),
    rates: deps.rates,
    nowMs,
    yieldToLoop,
  });
  forgotten.push(
    ferret => reads.forget(ferret),
    ferret => spend.forget(ferret),
  );
  return {
    handler: contextHandler(analyzer, ferrets),
    sweep: async signal => await retention.sweep(signal),
    sessionSpend: async sessions => {
      const allowed: string[] = [];
      const refused = new Map<string, SessionSpend>();
      const unique = [...new Set(sessions)];
      for (let start = 0; start < unique.length; start += 32) {
        await Promise.all(
          unique.slice(start, start + 32).map(async ferret => {
            const standing = await retention.check(ferret);
            if (standing === 'present') allowed.push(ferret);
            else
              refused.set(ferret, {
                status: 'unreadable',
                note:
                  standing === 'gone'
                    ? 'This ferret was deleted or is unknown, so its usage figures are unavailable.'
                    : 'Committed retention standing is unavailable; no cached usage figures are shown.',
              });
          }),
        );
      }
      return new Map([...spend.spend(allowed), ...refused]);
    },
  };
}
