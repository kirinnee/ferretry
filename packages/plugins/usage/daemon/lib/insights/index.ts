import { createHash } from 'node:crypto';
import type { FerretEndCause, FerretSummary, FerretsApi, TurnUsage } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { AnalyticsPricingRate, AnalyticsRawSession } from '../../../contract/index.ts';
import { catalogFingerprint } from '../pricing/catalog.ts';
import { type Price, type Pricer, pricerOf } from '../pricing/pricer.ts';
import type { IndexRead } from './query.ts';
import { zonedDay, zonedWeek } from './zone.ts';

/** How a turn ended, as the daemon heard it. */
export type TurnOutcome = 'completed' | 'interrupted' | 'failed';

type Cells = Readonly<Record<string, string | number | null>>;

export interface StoredRow {
  readonly raw: AnalyticsRawSession;
  readonly finishedAt: string;
  /** Why there is no token count, when the transcript could not be read. */
  readonly usageRefusal: string | null;
  /** The rate the session was priced at, kept so that its cost can be explained and carried over a version change. */
  readonly pricing: Cells;
  readonly signature: string;
  readonly ingestedAt: string;
}

export interface InsightsTable {
  known(): ReadonlyMap<string, { readonly signature: string; readonly hasUsage: boolean; readonly carried: boolean }>;
  rows(): readonly { readonly raw: AnalyticsRawSession; readonly finishedAt: string }[];
  status(): {
    readonly schemaVersion: number;
    readonly sessions: number;
    readonly tokenSessions: number;
    readonly refused: number;
    readonly lastIngestedAt: string | null;
  };
  /** What a stored session was priced at; `undefined` when it has no price. */
  price(id: string): { readonly micros: number; readonly model: string | null; readonly pricing: Cells } | undefined;
  save(rows: readonly StoredRow[], forget: readonly string[]): void;
}

/** Part of every signature: moving it reads every transcript again. */
const SIGNATURE_VERSION = 5;
const READS_PER_PASS = 200;
const READS_AT_ONCE = 2;
/** A transcript that could not be read is not read again for this long, while nothing about it changed. */
const REFUSAL_RETRY_MS = 15 * 60_000;

const ENDED: Readonly<Record<FerretEndCause['kind'], 'completed' | 'stopped' | 'failed'>> = {
  completed: 'completed',
  stopped: 'stopped',
  clean_exit: 'stopped',
  login_ended: 'stopped',
  tmux_crashed: 'failed',
  terminal_gone: 'failed',
  signal: 'failed',
  agent_crashed: 'failed',
  start_failed: 'failed',
};
const HEARD = { completed: 'completed', interrupted: 'stopped', failed: 'failed' } as const;

/** The record's own cause is the evidence; the last turn's outcome is used only for a record without one. */
const statusOf = ({ cause }: FerretSummary, heard: TurnOutcome | undefined) =>
  cause === undefined ? HEARD[heard ?? 'interrupted'] : ENDED[cause.kind];

const count = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

function signatureOf(ferret: FerretSummary, status: string, catalog: string): string {
  const { id, createdAt, stateAt, login, model, harness, role, name, folder, parent, purpose } = ferret;
  // The nulls stand where facts only the ferret's own documents hold used to be: moving one re-reads every transcript.
  const what = [id, createdAt, stateAt, status, login, model, null, harness, role, name, folder, parent];
  const parts = [SIGNATURE_VERSION, catalog, ...what, null, null, null, ...(purpose === undefined ? [] : [purpose])];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

type Fold =
  | { readonly refusal: string }
  | {
      readonly model: string | null;
      readonly input: number;
      readonly output: number;
      readonly cacheRead: number;
      readonly cacheWrite: number;
    };

/** A session's turns added up. A count that cannot be trusted refuses the whole session: a wrong total looks like a fact. */
function fold(turns: readonly TurnUsage[] | undefined, pricer: Pricer): Fold {
  if (turns === undefined) return { refusal: 'transcript_unresolved' };
  if (turns.length === 0) return { refusal: 'no_usage_evidence' };
  const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const models = new Set<string>();
  for (const { model, inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0 } of turns) {
    if ([inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens].some(value => count(value) === null))
      return { refusal: 'ambiguous_token_accounting' };
    total.input += inputTokens;
    total.output += outputTokens;
    total.cacheRead += cacheReadTokens;
    total.cacheWrite += cacheWriteTokens;
    const identity = pricer.identify(model);
    if (identity !== null) models.add(identity.modelId);
  }
  if (!Object.values(total).every(Number.isSafeInteger)) return { refusal: 'ambiguous_token_accounting' };
  // Two models have two prices, and the turns' own split is gone once they are added up.
  const [only = null] = models.size === 1 ? [...models] : [];
  return { model: only, ...total };
}

function pricingCells(price: Price | undefined): Cells {
  if (price === undefined) return {};
  const { identity } = price;
  const named: Cells = {
    pricing_kind: price.kind,
    pricing_identity_raw: identity?.raw ?? null,
    pricing_identity_model_id: identity?.modelId ?? null,
    pricing_identity_variant: identity?.variant ?? null,
    pricing_identity_context_window: identity?.contextWindow ?? null,
    pricing_identity_revision: identity?.revision ?? null,
  };
  if (price.kind === 'unpriced') return { ...named, pricing_reason: price.reason };
  const { source, rates, ...rate } = price.rate;
  return {
    ...named,
    pricing_key: rate.pricingKey,
    pricing_provider: rate.provider,
    pricing_currency: rate.currency,
    pricing_rate_unit: 'million_tokens',
    pricing_source_kind: source.kind,
    pricing_source_provider:
      source.kind === 'provider_sync' ? source.provider : source.kind === 'model_catalog' ? source.catalog : null,
    pricing_source_url: source.kind === 'manual' ? null : source.sourceUrl,
    pricing_last_synced_at: rate.lastSyncedAt,
    pricing_verified_at: rate.verifiedAt,
    pricing_valid_from: rate.validFrom,
    pricing_valid_through: rate.validThrough,
    rate_input: rates.input,
    rate_cached_read: rates.cachedInput,
    rate_cache_write: rates.cacheWrite,
    rate_cache_write_5m: rates.cacheWrite5m,
    rate_cache_write_1h: rates.cacheWrite1h,
    rate_reasoning: rates.reasoning,
    rate_output: rates.output,
  };
}

/** One row per ended ferret, read from its transcript once and kept. */
export function insightsIndex(deps: {
  readonly clock: Pick<KernelPorts['clock'], 'now' | 'nowMs'>;
  readonly table: InsightsTable;
  readonly ferrets: Pick<FerretsApi, 'list' | 'turnUsage' | 'ingestEvidence'>;
  readonly rates: () => Promise<readonly AnalyticsPricingRate[]>;
  /** Asked when more sessions wait than one pass reads. */
  readonly moreWaiting: () => void;
}) {
  const { clock, table, ferrets } = deps;
  const heard = new Map<string, TurnOutcome>();
  const refused = new Map<string, { readonly signature: string; readonly atMs: number }>();
  let pricer: Pricer | undefined;
  let refreshing = false;

  const readRow = async (
    ferret: FerretSummary,
    status: ReturnType<typeof statusOf>,
    signature: string,
    prices: Pricer,
  ): Promise<StoredRow> => {
    // Its own documents say what no transcript does, and for a ferret from an older version they are all there is.
    const said = await ferrets.ingestEvidence?.(ferret.id).catch(() => undefined);
    const turns = await ferrets.turnUsage(ferret.id).catch(() => undefined);
    const used = fold(turns, prices);
    const counts = 'refusal' in used ? undefined : used;
    const price = counts === undefined ? undefined : prices.price({ ...counts, at: Date.parse(ferret.createdAt) });
    const selected = prices.identify(said?.selectedModel ?? ferret.model);
    const startedAt = Date.parse(said?.startedAt ?? '');
    const percent = said?.contextEndPercent ?? -1;
    const tokens =
      counts === undefined ? null : count(counts.input + counts.cacheRead + counts.cacheWrite + counts.output);
    return {
      raw: {
        id: ferret.id,
        agent: ferret.login ?? null,
        model: selected?.modelId ?? null,
        contextWindow: count(said?.contextWindow) ?? selected?.contextWindow ?? null,
        harness: ferret.harness,
        mode: ferret.role,
        status,
        label: ferret.name,
        cwd: ferret.folder ?? null,
        parent: ferret.parent ?? null,
        purpose: ferret.purpose ?? null,
        day: zonedDay(ferret.createdAt, 'UTC'),
        week: zonedWeek(ferret.createdAt, 'UTC'),
        createdAt: ferret.createdAt,
        pricingModel: price?.identity?.modelId ?? null,
        equivalentApiCostUsdMicros: price?.kind === 'priced' ? price.micros : null,
        tokens,
        inputTokens: tokens === null ? null : (counts?.input ?? null),
        outputTokens: tokens === null ? null : (counts?.output ?? null),
        cachedInputTokens: tokens === null ? null : (counts?.cacheRead ?? null),
        cacheWriteInputTokens: tokens === null ? null : (counts?.cacheWrite ?? null),
        // No harness reports these for a whole session.
        cacheWrite5mInputTokens: null,
        cacheWrite1hInputTokens: null,
        reasoningTokens: null,
        activeDurationMs: null,
        timeToFirstOutputMs: null,
        turns: turns === undefined || turns.length === 0 ? count(said?.turns) : turns.length,
        durationMs: Math.max(
          0,
          Date.parse(ferret.stateAt) - (Number.isFinite(startedAt) ? startedAt : Date.parse(ferret.createdAt)),
        ),
        contextEndPercent: percent >= 0 && percent <= 100 ? percent : null,
        machine: null,
        stalled: false,
        failed: status === 'failed',
        completed: status === 'completed',
      },
      finishedAt: ferret.stateAt,
      usageRefusal: 'refusal' in used ? used.refusal : null,
      pricing: pricingCells(price),
      signature,
      ingestedAt: clock.now(),
    };
  };

  /** A row from an older version keeps the price it was given then; `undefined` keeps that row whole. */
  const overCarried = (row: StoredRow): StoredRow | undefined => {
    if (row.usageRefusal !== null) return undefined;
    const then = table.price(row.raw.id);
    if (then === undefined) return row;
    return {
      ...row,
      raw: { ...row.raw, equivalentApiCostUsdMicros: then.micros, pricingModel: then.model },
      pricing: then.pricing,
    };
  };

  const pass = async (): Promise<void> => {
    const rates = await deps.rates();
    const prices = pricerOf(rates);
    pricer = prices;
    const catalog = catalogFingerprint(rates);
    const known = table.known();
    const ended = (await ferrets.list())
      .filter(ferret => ferret.state === 'stopped')
      .map(ferret => {
        const status = statusOf(ferret, heard.get(ferret.id));
        return { ferret, status, signature: signatureOf(ferret, status, catalog) };
      });
    const present = new Set<string>(ended.map(({ ferret }) => ferret.id));
    const nowMs = clock.nowMs();
    const due = ended.filter(({ ferret, signature }) => {
      const stored = known.get(ferret.id);
      if (stored?.signature === signature && stored.hasUsage) return false;
      const last = refused.get(ferret.id);
      return stored === undefined || last?.signature !== signature || nowMs - last.atMs >= REFUSAL_RETRY_MS;
    });

    const rows: StoredRow[] = [];
    const reading = due.slice(0, READS_PER_PASS);
    for (let at = 0; at < reading.length; at += READS_AT_ONCE) {
      const read = await Promise.all(
        reading
          .slice(at, at + READS_AT_ONCE)
          .map(({ ferret, status, signature }) => readRow(ferret, status, signature, prices)),
      );
      for (const row of read) {
        const kept = known.get(row.raw.id)?.carried === true ? overCarried(row) : row;
        if (kept !== undefined) rows.push(kept);
        // A ferret whose harness is off answers again as soon as it is on, so only a read that happened waits.
        if (row.usageRefusal === null || row.usageRefusal === 'transcript_unresolved') refused.delete(row.raw.id);
        else refused.set(row.raw.id, { signature: row.signature, atMs: nowMs });
      }
    }
    table.save(
      rows,
      [...known.keys()].filter(id => !present.has(id)),
    );
    if (due.length > reading.length) deps.moreWaiting();
  };

  return {
    /** Reads every ended ferret whose record, or whose rates, changed since it was last read. */
    ingest: async (): Promise<void> => {
      refreshing = true;
      try {
        await pass();
      } finally {
        refreshing = false;
      }
    },
    heard: (ferret: string, outcome: TurnOutcome): void => {
      heard.set(ferret, outcome);
    },
    rows: () => table.rows(),
    /** The whole index with what each session would cost at today's rates. */
    read: (): IndexRead => {
      const status = table.status();
      const nowMs = clock.nowMs();
      const costNow = (raw: AnalyticsRawSession): number | null => {
        const { inputTokens, outputTokens, cachedInputTokens, cacheWriteInputTokens } = raw;
        if (raw.tokens === null || inputTokens === null || outputTokens === null) return null;
        if (cachedInputTokens === null || cacheWriteInputTokens === null) return null;
        const price = pricer?.price({
          model: raw.pricingModel,
          at: nowMs,
          input: inputTokens,
          output: outputTokens,
          cacheRead: cachedInputTokens,
          cacheWrite: cacheWriteInputTokens,
          cacheWrite5m: raw.cacheWrite5mInputTokens,
          cacheWrite1h: raw.cacheWrite1hInputTokens,
          reasoning: raw.reasoningTokens,
        });
        return price?.kind === 'priced' ? price.micros : null;
      };
      return {
        now: clock.now(),
        rows: table.rows().map(({ raw }) => ({ ...raw, equivalentApiCostCurrentUsdMicros: costNow(raw) })),
        status: {
          schemaVersion: status.schemaVersion,
          sessions: status.sessions,
          tokenSessions: status.tokenSessions,
          transcriptSources: status.sessions,
          indexedTranscriptSources: status.tokenSessions,
          pendingTranscriptSources: status.refused,
          sourceErrors: 0,
          refreshing,
          ...(status.lastIngestedAt === null ? {} : { lastTokenRefreshAt: status.lastIngestedAt }),
        },
      };
    },
    costUsd: (id: string): number | undefined => {
      const price = table.price(id);
      return price === undefined ? undefined : price.micros / 1_000_000;
    },
    status: () => table.status(),
  };
}
export type InsightsIndex = ReturnType<typeof insightsIndex>;
