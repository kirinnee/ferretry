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
import { milliseconds } from '@ferretry/std';
import { type AnalyticsPricingRate, type SessionSpend, ContextScopeSchema, ferretReach } from '../../contract/index.ts';
import { CONTEXT_LIMITS, ContextAnalyzer } from '../lib/context/analyzer.ts';
import { type LiveWiring, wireLive } from '../lib/live/wiring.ts';
import { type FoldStore, FoldReads, type FoldReadsDeps, generationKey } from '../lib/context/fold-reads.ts';
import { UNKNOWN_LOGIN } from '../lib/context/fold-state.ts';
import type { MeterRead } from '../lib/budget/meter.ts';
import type { WholeSpend } from '../lib/analytics/spend-fold.ts';
import { SessionSpendReader } from '../lib/context/session-spend.ts';
import type { TurnUsage } from '@ferretry/core-ferrets/contract';
import { priceCall } from '../lib/context/call-cost.ts';
import { modelResolver, usagePageOf } from '../lib/context/usage-page.ts';
import { INDEX_FOLD_LIMITS, MemoryFoldCache } from '../lib/context/fold-cache.ts';
import type { PackFigures } from '../lib/context/median-pack.ts';
import { costHandler, generationsOf } from './cost.ts';

/** How long a tool's usage report is kept for every reader that asks (see `reportOf`). */
const REPORT_KEEP_MS = 60_000;

/**
 * `GET /v1/ferrets/:ferretId/context?scope=pack|self[&fresh=1]`: the Context view's numbers (`contract/context.ts`).
 *
 * The owner and a person read any ferret's; a FERRET reads its own lineage only (itself and its helpers: the same `mayTouch`
 * rule Ferrets applies to every per-ferret read), the caller being the standing Gate admitted, never a header or a query
 * value. `fresh=1` ignores the cache and reads the transcripts again.
 */
export function contextHandler(
  analyzer: Pick<ContextAnalyzer, 'analyze'> & Partial<Pick<ContextAnalyzer, 'tag'>>,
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
    const options = { fresh: queryValue(call.request, 'fresh') === '1', mayRead };
    // The reach is checked above, before any tag is compared: a refusal stays a refusal. A tag names the answer for THIS reach
    // (the ferrets it may read are in it), is made before the answer is, and rides only an answer that is whole.
    const tag = await analyzer.tag?.(id as FerretId, scope.data, options);
    const named = tag === undefined ? undefined : conditionalTag(call.request, tag);
    if (named?.held === true) return { status: 304, headers: new Map([['etag', named.etag]]), body: '' };
    const answer = await analyzer.analyze(id as FerretId, scope.data, options);
    return jsonResponse(answer, 200, named === undefined || answer.partial !== null ? {} : { etag: named.etag });
  };
}

/**
 * The Context view's one route over what Usage already holds: Conversation's context read, Ferrets' lineage, the rate catalog
 * and a bounded in-memory fold cache. One line of `daemon/index.ts` calls this and spreads `routes`.
 */
export function buildContext(deps: {
  readonly kernel: Pick<KernelPorts, 'clock' | 'events' | 'jobs'>;
  readonly ferrets: Pick<
    FerretsApi,
    | 'get'
    | 'list'
    | 'mayTouch'
    | 'launchRecord'
    | 'summary'
    | 'loginTimeline'
    | 'resolve'
    | 'turnUsage'
    | 'ingestEvidence'
    | 'displayModel'
  >;
  readonly conversation: Pick<ConversationApi, 'events'>;
  readonly rates: () => Promise<readonly AnalyticsPricingRate[]>;
  /** The machine's last ended packs, the one holding the ferret left out. */
  readonly packs?: (ferret: FerretId) => readonly PackFigures[];
}): {
  readonly handler: RouteHandler;
  /** `GET /v1/usage/cost`: the rolling cost of live sessions, from the same cached folds. */
  readonly cost: RouteHandler;
  /** Who is looking: the routes follow it, the ingest pass tells it (`lib/live/wiring.ts`). */
  readonly live: LiveWiring;
  /** Context's one reader of folds: Time takes its cost from the same fold, so both pages show the same number. */
  readonly reads: FoldReads;
  /**
   * The same reader (same events, same launch history, same bite) over a store of its OWN: for a background walk of many
   * sessions that must not push what somebody is looking at out of the shared cache.
   */
  readonly readsOver: (store: FoldStore) => FoldReads;
  readonly sessionSpend: (sessions: readonly string[]) => Promise<ReadonlyMap<string, SessionSpend>>;
  /** What the background reader holds for each of these ferrets, for the budget meter (memory only; it queues what is missing). */
  readonly spendCells: (sessions: readonly string[]) => Promise<ReadonlyMap<string, MeterRead>>;
  /** What a finished ferret spent, read to its end by the same fold as every other number (the Insights index asks this). */
  readonly readWhole: (session: string, catalog: readonly AnalyticsPricingRate[]) => Promise<WholeSpend>;
  /**
   * The same figures as last read, asking for NO read, with what a finished read also states (the model, read to its end, a tool's
   * report): what a poll that must never cause a transcript read uses, and what makes a running row by the rule of an ended one.
   */
  readonly peekWhole: (sessions: readonly string[]) => Promise<ReadonlyMap<string, WholeSpend>>;
} {
  const { kernel, ferrets, conversation } = deps;
  const nowMs = (): number => kernel.clock.nowMs();
  const yieldToLoop = async (): Promise<void> => await kernel.clock.sleep(milliseconds(0));
  const store = new MemoryFoldCache();
  // A tool's usage report costs a process of its own (OpenCode starts one per read), and every reader asks: the budget every 10 s, the
  // pages, the index. ONE place keeps a ferret's report for 60 s for all of them, two asks at the same moment share one read, and it is
  // dropped when the ferret's state changes (it ended, it went to work) so that the last word of a ferret is always read.
  const toolReports = new Set<string>();
  const reports = new Map<
    string,
    { readonly at: number; readonly state: string; readonly turns: Promise<readonly TurnUsage[] | undefined> }
  >();
  const reportOf = async (ferret: FerretId): Promise<readonly TurnUsage[] | undefined> => {
    const summary = await ferrets.get(ferret).catch(() => undefined);
    const state = summary === undefined ? 'unknown' : `${String(summary.state)}@${String(summary.stateAt)}`;
    const now = nowMs();
    const held = reports.get(ferret);
    if (held !== undefined && held.state === state && now - held.at < REPORT_KEEP_MS) return await held.turns;
    for (const [key, other] of reports) if (now - other.at >= REPORT_KEEP_MS) reports.delete(key);
    const turns = ferrets.turnUsage(ferret).catch(() => undefined);
    const entry = { at: now, state, turns };
    reports.set(ferret, entry);
    // A report that could not be read is not kept: the next ask reads again.
    void turns.then(got => {
      if (got === undefined && reports.get(ferret) === entry) reports.delete(ferret);
    });
    return await turns;
  };
  // Conversation's read is additive: a build without it has no per-turn numbers and says so.
  const events: FoldReadsDeps['events'] = async (ferret, options) => {
    if (conversation.events === undefined)
      throw new ApiError(503, 'Conversation offers no per-turn transcript read on this daemon.', 'plugin_unavailable');
    const page = await conversation.events(ferret, options);
    // A tool that keeps no transcript bytes ('unsupported': OpenCode, Copilot, Kiro, dsh, the Ferretry harness) reports what it
    // spent through its harness: that report is read as the page, so the fold counts it like every other (see usagePageOf).
    // A tool that reports nothing (no reader, a reader that fails, or a report with no turn in it: Kiro's pane, or a ferret before its
    // first turn) stays unreadable, and its login says 'at least': an empty report is not proof that nothing was spent.
    if (page.ok || page.error.code !== 'unsupported') return page;
    const turns = await reportOf(ferret as FerretId);
    if (turns === undefined || turns.length === 0) return page;
    const catalog = await deps.rates();
    const priced = (model: string): boolean =>
      'micros' in
      priceCall(
        {
          model,
          at: Date.parse(String(turns[0]?.at)),
          input: 0,
          cacheRead: 0,
          cacheWrite: 0,
          cacheWrite5m: undefined,
          cacheWrite1h: undefined,
          output: 0,
          reasoning: undefined,
        },
        catalog,
      );
    // No model named: the one the ferret was SELECTED with, else the one it reports running (never the word `default`).
    const selected = (await ferrets.ingestEvidence?.(ferret as FerretId).catch(() => undefined))?.selectedModel;
    const running = selected ?? (await ferrets.displayModel?.(ferret as FerretId).catch(() => undefined));
    const fallback = running === undefined || running === null || running === 'default' ? undefined : running;
    toolReports.add(ferret);
    return usagePageOf(turns, options, modelResolver(priced, fallback));
  };
  // Who each call ran on: the SIGN-IN the ferret started on, then each change (Ferrets' `loginTimeline`: login ids, never the
  // runtime names a move records, which can share a login or differ from it). A Ferrets that keeps none, or cannot read it,
  // books its calls to an explicit unknown login; so does a login its history cannot establish.
  const logins: NonNullable<FoldReadsDeps['logins']> = async ferret => {
    const timeline = ferrets.loginTimeline === undefined ? undefined : await ferrets.loginTimeline(ferret);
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
  // ONE reader of folds for the view of every caller and for the background reader of session spend: one fold per
  // ferret, so the two can only ever show the same number.
  const readerOver = (over: FoldStore): FoldReads =>
    new FoldReads({ events, store: over, logins, nowMs, yieldToLoop, pageBytes: CONTEXT_LIMITS.pageBytes });
  const reads = readerOver(store);
  const analyzer = new ContextAnalyzer(
    {
      events,
      store,
      get: async ferret => await ferrets.get(ferret),
      list: async () => await ferrets.list(),
      rates: deps.rates,
      launchRecord:
        ferrets.launchRecord === undefined ? undefined : async ferret => await ferrets.launchRecord?.(ferret),
      packs: deps.packs,
      resultBytes: async ferret => {
        const text = await ferrets.summary(ferret);
        return text === undefined ? undefined : Buffer.byteLength(text, 'utf8');
      },
      nowMs,
      yieldToLoop,
    },
    reads,
  );
  // What a cached figure must have been read under: the generation of the ferret's launch evidence now.
  const generationOf = async (ferret: string): Promise<string | undefined> =>
    generationKey(await logins(ferret as FerretId));
  // Both readers are told which ferrets are a tool's report: a running row (read from `spend`) and an ended one (from `indexSpend`)
  // then state the same turns, and a report's one made-up turn is never shown for a ferret that is still running.
  const spend = new SessionSpendReader({
    reads,
    list: async () => await ferrets.list(),
    rates: deps.rates,
    nowMs,
    yieldToLoop,
    toolReport: ferret => toolReports.has(ferret),
  });
  const indexSpend = new SessionSpendReader({
    reads: readerOver(new MemoryFoldCache(INDEX_FOLD_LIMITS)),
    list: async () => await ferrets.list(),
    rates: deps.rates,
    nowMs,
    yieldToLoop,
    toolReport: ferret => toolReports.has(ferret),
  });
  let indexTail: Promise<unknown> = Promise.resolve();
  return {
    handler: contextHandler(analyzer, ferrets),
    cost: costHandler(ferrets, spend, nowMs, generationOf),
    live: wireLive({
      kernel: deps.kernel,
      nowMs,
      ferrets,
      mark: ferret => reads.mark(ferret),
      moved: ferret => spend.stale(ferret),
    }),
    reads,
    readsOver: readerOver,
    sessionSpend: async sessions => spend.spend(sessions, await generationsOf(sessions, generationOf)),
    // The Insights index reads finished ferrets through a reader, a cache and a queue of its OWN, one ferret at a time: a recount of
    // thousands never shares a cache entry or a queue with the budget's reads of the running ones.
    readWhole: async (session, catalog) => {
      const run = indexTail.then(async () => await indexSpend.readWhole(session, catalog));
      indexTail = run.catch(() => undefined);
      return await run;
    },
    spendCells: async sessions => {
      const read = spend.spend(sessions, await generationsOf(sessions, generationOf));
      return new Map(
        sessions.map((session): [string, MeterRead] => {
          const status = read.get(session)?.status;
          const cells = spend.windowsOf(session);
          return [
            session,
            cells !== undefined && (status === 'read' || status === 'partial')
              ? { status, cells, readAtMs: spend.readAtOf(session), toEnd: spend.reachedEndOf(session) }
              : { status: 'unread' },
          ];
        }),
      );
    },
    peekWhole: async sessions => spend.peekWhole(sessions, await generationsOf(sessions, generationOf)),
  };
}
