import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import { ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, type KernelPorts, queryValue } from '@ferretry/kernel/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { milliseconds } from '@ferretry/std';
import {
  type AnalyticsPricingRate,
  type ContextAnalysis,
  ferretReach,
  type LiveCost,
  type SessionSpend,
} from '../../../contract/index.ts';
import { CONTEXT_LIMITS, contextAnalyzer } from './answer.ts';
import { buildLiveCost, liveCostScope, SPEND_LIMITS, SessionSpendReader } from './cost.ts';
import { UNKNOWN_LOGIN } from './fold.ts';
import type { PackFigures } from './packs.ts';
import { FoldReads, type FoldReadsDeps, generationKey, MemoryFoldCache } from './reads.ts';

export { indexedPacks, type PackFigures } from './packs.ts';

const FERRET_ONLY = 'a ferret reads the %s of its own lineage only';

/**
 * The Context view's two routes and the session spend over what Usage already holds: Conversation's context read, Ferrets'
 * lineage, the rate catalog and a bounded in-memory fold cache. The two handlers are rows' handlers (`serveEndpoints`): the owner
 * and a person read any ferret's numbers, a FERRET its own lineage only (the standing Gate admitted, never a header or a query).
 */
export function buildContext(deps: {
  readonly kernel: Pick<KernelPorts, 'clock'>;
  readonly ferrets: Pick<
    FerretsApi,
    'get' | 'list' | 'mayTouch' | 'launchRecord' | 'summary' | 'loginTimeline' | 'resolve'
  >;
  readonly conversation: Pick<ConversationApi, 'events'>;
  readonly rates: () => Promise<readonly AnalyticsPricingRate[]>;
  /** The machine's last ended packs, the one holding the ferret left out. */
  readonly packs?: (ferret: FerretId) => readonly PackFigures[];
}): {
  /** `GET /v1/ferrets/:ferretId/context?scope=pack|self[&fresh=1]`; `fresh=1` reads the transcripts again. */
  readonly handler: (given: { call: CallContext; params: { ferretId: string } }) => Promise<ContextAnalysis>;
  /** `GET /v1/usage/cost[?under=<ferret id or callsign>]`: the rolling cost of live sessions, from the same cached folds. */
  readonly cost: (given: { call: CallContext }) => Promise<LiveCost>;
  readonly sessionSpend: (sessions: readonly string[]) => Promise<ReadonlyMap<string, SessionSpend>>;
} {
  const { kernel, ferrets, conversation } = deps;
  const nowMs = (): number => kernel.clock.nowMs();
  const yieldToLoop = async (): Promise<void> => await kernel.clock.sleep(milliseconds(0));
  const reachOf = (call: CallContext): { caller: string | undefined; mayRead: (ferret: string) => boolean } => {
    const caller = ferretOf(call);
    return {
      caller,
      mayRead: ferretReach(caller, (from, ferret) => ferrets.mayTouch(from as FerretId, ferret as FerretId)),
    };
  };
  // Conversation's read is additive: a build without it has no per-turn numbers and says so.
  const events: FoldReadsDeps['events'] = async (ferret, options) => {
    if (conversation.events === undefined)
      throw new ApiError(503, 'Conversation offers no per-turn transcript read on this daemon.', 'plugin_unavailable');
    return await conversation.events(ferret, options);
  };
  // Who each call ran on: the SIGN-IN the ferret started on, then each change (login ids, never the runtime names a move
  // records). A Ferrets that keeps none, or cannot read it, books its calls to an explicit unknown login.
  const logins: NonNullable<FoldReadsDeps['logins']> = async ferret => {
    const timeline = await ferrets.loginTimeline?.(ferret);
    if (timeline === undefined) return undefined;
    return {
      first: timeline.first,
      transcripts: timeline.transcripts,
      launches: timeline.launches,
      moves: timeline.changes
        .map(change => ({ at: Date.parse(change.at), to: change.login ?? UNKNOWN_LOGIN }))
        .filter(move => Number.isFinite(move.at)),
    };
  };
  // ONE reader of folds for every caller and for the background spend reader: one fold per ferret, so they can only agree.
  const reads = new FoldReads({
    events,
    store: new MemoryFoldCache(),
    logins,
    nowMs,
    yieldToLoop,
    pageBytes: CONTEXT_LIMITS.pageBytes,
  });
  const analyze = contextAnalyzer({
    reads,
    get: async ferret => await ferrets.get(ferret),
    list: async () => await ferrets.list(),
    rates: deps.rates,
    launchRecord: ferrets.launchRecord === undefined ? undefined : async ferret => await ferrets.launchRecord?.(ferret),
    packs: deps.packs,
    resultBytes: async ferret => {
      const text = await ferrets.summary(ferret);
      return text === undefined ? undefined : Buffer.byteLength(text, 'utf8');
    },
    nowMs,
  });
  const spend = new SessionSpendReader({
    reads,
    list: async () => await ferrets.list(),
    rates: deps.rates,
    nowMs,
    yieldToLoop,
  });
  // What a cached figure must have been read under: the generation of the ferret's launch evidence now.
  const generations = async (ids: readonly string[]): Promise<ReadonlyMap<string, string>> => {
    const out = new Map<string, string>();
    for (const id of ids) {
      const generation = await logins(id as FerretId).then(generationKey, () => undefined);
      if (generation !== undefined) out.set(id, generation);
    }
    return out;
  };

  return {
    async handler({ call, params }) {
      const scope = queryValue(call.request, 'scope') ?? 'pack';
      if (scope !== 'pack' && scope !== 'self') throw new ApiError(400, 'scope is "pack" or "self"', 'invalid_query');
      const { mayRead } = reachOf(call);
      if (!mayRead(params.ferretId))
        throw new ApiError(403, 'a ferret reads the context of its own lineage only', 'forbidden');
      return await analyze(params.ferretId as FerretId, scope, {
        fresh: queryValue(call.request, 'fresh') === '1',
        mayRead,
      });
    },

    async cost({ call }) {
      const reference = queryValue(call.request, 'under');
      if (reference === '') throw new ApiError(400, 'under names a ferret', 'invalid_query');
      const { caller, mayRead } = reachOf(call);
      // `under` is an id OR a callsign, resolved by the ONE rule Ferrets applies to every reference BEFORE the lineage check and
      // the cap: a name matched against ids alone would be an empty scope that reads as a measured $0.
      let under: string | undefined;
      if (reference !== undefined) {
        const address = await ferrets.resolve(reference);
        if (address.kind === 'ambiguous') throw new ApiError(409, address.message, 'ambiguous_name');
        // A ferret asking after a name that is nobody's is told what it is told of one outside its lineage: its reach is the answer.
        if (address.kind === 'unknown') {
          if (caller !== undefined) throw new ApiError(403, FERRET_ONLY.replace('%s', 'cost'), 'forbidden');
          throw new ApiError(404, `no ferret is called "${reference}"`, 'unknown_ferret');
        }
        under = address.id as string;
        if (!mayRead(under)) throw new ApiError(403, FERRET_ONLY.replace('%s', 'cost'), 'forbidden');
      }
      const all = (await ferrets.list()).filter(ferret => mayRead(ferret.id));
      // The scope first, THEN the cap: a ferret asked for by name is never cut by older ferrets outside its scope.
      const asked = liveCostScope({ ferrets: all, mayRead, under }).slice(0, SPEND_LIMITS.kept);
      const ids = asked.map(ferret => ferret.id as string);
      return buildLiveCost({
        ferrets: all,
        askLimit: SPEND_LIMITS.kept,
        spend: spend.spend(ids, await generations(ids)),
        windowsOf: session => spend.windowsOf(session),
        nowMs: nowMs(),
        mayRead,
        under,
      });
    },

    sessionSpend: async sessions => spend.spend(sessions, await generations(sessions)),
  };
}
