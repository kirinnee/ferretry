import { describe, it } from 'bun:test';
import should from 'should';
import {
  ARCHIVED_READS_PER_PASS,
  ANALYTICS_BACKSTOP_MS,
  ANALYTICS_CATCH_UP_MS,
  ANALYTICS_ENDED_SETTLE_MS,
  ANALYTICS_PRICING_SETTLE_MS,
  type AnalyticsIngestCandidate,
  type AnalyticsIngestionParts,
  AnalyticsIngestionService,
  REFUSAL_RETRY_MS,
} from '../../../daemon/lib/analytics/ingestion.ts';
import type { AnalyticsPricingRate } from '../../../daemon/lib/analytics/pricing.ts';
import { queryAnalyticsRecords } from '../../../daemon/lib/analytics/results.ts';
import type {
  AnalyticsIndexStore,
  AnalyticsIngestedMarker,
  AnalyticsStoredSession,
  AnalyticsStoreStatus,
} from '../../../daemon/lib/analytics/store.ts';
import { ANALYTICS_INDEX_SCHEMA_VERSION, CARRIED_SIGNATURE_PREFIX } from '../../../daemon/lib/analytics/store.ts';
import { foldAnalyticsTurns, type TurnEvidence } from '../../../daemon/lib/analytics/turn-fold.ts';
import type { TurnUsage } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { storedSession } from '../../support/analytics-fixtures.ts';

/**
 * The ingestion pass, over a store held in memory.
 *
 * The store is the only stand-in. The terminal-state gate, the transcript fold, the model-identity
 * normaliser, the pricing snapshot and the row derivation are all production code, so what a case
 * asserts about a stored row is what the daemon would store.
 */

const RATES: readonly AnalyticsPricingRate[] = [
  {
    pricingKey: 'operator:claude-opus-5:2026-08',
    modelId: 'claude-opus-5',
    aliases: [],
    provider: 'anthropic',
    currency: 'USD',
    rates: {
      input: 15_000_000,
      output: 75_000_000,
      cachedInput: 1_500_000,
      cacheWrite: null,
      cacheWrite5m: 18_750_000,
      cacheWrite1h: 30_000_000,
      reasoning: null,
      image: null,
      tool: null,
    },
    source: { kind: 'manual' },
    verifiedAt: '2026-08-01T00:00:00.000Z',
    validFrom: '2026-08-01T00:00:00.000Z',
    validThrough: null,
    lastSyncedAt: null,
  },
];

/** An in-memory analytics store, keyed on session id exactly as the SQLite one is. */
class MemoryStore implements AnalyticsIndexStore {
  readonly saved = new Map<string, AnalyticsStoredSession>();
  drops = 0;
  closed = 0;

  ingested(): ReadonlyMap<string, AnalyticsIngestedMarker> {
    return new Map(
      [...this.saved.values()].map(row => [
        row.raw.id,
        {
          signature: row.signature,
          hasUsage: row.usageRefusal === null,
          tokens: row.raw.tokens,
          finishedAt: row.finishedAt,
          dollars: row.raw.equivalentApiCostUsdMicros,
          ...(row.pricing?.kind === 'unpriced' && row.pricing.identity !== null
            ? {
                noPrice: {
                  model: row.pricing.identity.modelId,
                  reason: row.pricing.reason,
                  createdAt: row.raw.createdAt,
                },
              }
            : {}),
        },
      ]),
    );
  }

  upsert(rows: readonly AnalyticsStoredSession[]): void {
    for (const row of rows) this.saved.set(row.raw.id, row);
  }

  forget(ids: readonly string[]): void {
    for (const id of ids) this.saved.delete(id);
  }

  /** How many times the whole history was read, and how many keyed reads were made. */
  fullReads = 0;
  keyedReads = 0;

  rows(): readonly AnalyticsStoredSession[] {
    this.fullReads += 1;
    return [...this.saved.values()];
  }

  row(id: string): AnalyticsStoredSession | undefined {
    this.keyedReads += 1;
    return this.saved.get(id);
  }

  status(): AnalyticsStoreStatus {
    const rows = [...this.saved.values()];
    const ingestedAt = rows.map(row => row.ingestedAt).toSorted();
    return {
      schemaVersion: ANALYTICS_INDEX_SCHEMA_VERSION,
      sessions: rows.length,
      tokenSessions: rows.filter(row => row.raw.tokens !== null).length,
      refusedUsageSessions: rows.filter(row => row.usageRefusal !== null).length,
      lastIngestedAt: ingestedAt.at(-1) ?? null,
    };
  }

  drop(): void {
    this.drops += 1;
    this.saved.clear();
  }

  async close(): Promise<void> {
    this.closed += 1;
  }
}

function candidate(overrides: Partial<AnalyticsIngestCandidate> & { readonly id: string }): AnalyticsIngestCandidate {
  return {
    agent: 'claude',
    selectedModel: 'claude-opus-5[1m]',
    contextWindow: null,
    harness: 'claude',
    mode: 'auto',
    label: null,
    cwd: '/work',
    parent: null,
    createdAt: '2026-08-01T00:00:00.000Z',
    startedAt: '2026-08-01T00:00:00.000Z',
    finishedAt: '2026-08-01T01:00:00.000Z',
    status: 'completed',
    firstOutputAt: null,
    turns: 3,
    contextEndPercent: 40,
    ...overrides,
  };
}

let turnNumber = 0;

/** One turn a harness reports. */
function usageEvent(model: string, inputTokens: number, outputTokens: number): TurnUsage {
  turnNumber += 1;
  return {
    turn: turnNumber,
    at: instantFromEpochMs(Date.parse('2026-08-01T00:30:00.000Z')),
    model,
    inputTokens,
    outputTokens,
  };
}

const readEvidence = (turns: readonly TurnUsage[]): TurnEvidence => turns;

interface Harness {
  readonly service: AnalyticsIngestionService;
  readonly store: MemoryStore;
  /** Session ids whose transcript was actually read, in order. */
  readonly reads: string[];
  setCandidates(next: readonly AnalyticsIngestCandidate[]): void;
  setPricing(next: readonly AnalyticsPricingRate[]): void;
}

function harness(
  candidates: readonly AnalyticsIngestCandidate[],
  evidence: (id: string) => Promise<TurnEvidence>,
  overrides: Partial<AnalyticsIngestionParts> = {},
): Harness {
  const store = new MemoryStore();
  const reads: string[] = [];
  let current = candidates;
  let pricing = RATES;
  let tick = 0;
  const service = new AnalyticsIngestionService({
    candidates: { listCandidates: async () => current },
    folds: {
      foldFor: async (id, aliasGroups) => {
        reads.push(id);
        return foldAnalyticsTurns(await evidence(id), aliasGroups);
      },
    },
    store,
    pricing: async () => pricing,
    clock: {
      now: () => {
        tick += 1;
        return `2026-08-02T00:00:0${tick}.000Z`;
      },
    },
    concurrency: 2,
    rebuildRequired: false,
    ...overrides,
  });
  return {
    service,
    store,
    reads,
    setCandidates: next => {
      current = next;
    },
    setPricing: next => {
      pricing = next;
    },
  };
}

describe('AnalyticsIngestionService.costUsdMicrosOf', () => {
  it('should price one session by a keyed read, however many rows the index holds', async () => {
    // Arrange: the Warden asks once per unpriced investigation, every sweep. A read of the whole history per ask is
    // what stalled v4 for 12 s at 11.5k rows.
    const test = harness(
      Array.from({ length: 50 }, (_, index) => candidate({ id: `s${String(index)}` })),
      async () => readEvidence([usageEvent('claude-opus-5', 1_000, 500)]),
    );
    await test.service.ingest();
    const fullReadsBefore = test.store.fullReads;

    // Act
    const priced = ['s0', 's7', 's49'].map(id => test.service.costUsdMicrosOf(id));
    const absent = test.service.costUsdMicrosOf('never-ingested');

    // Assert
    should(priced).deepEqual([52_500, 52_500, 52_500]);
    should(absent).be.undefined();
    should(test.store.keyedReads).equal(4);
    should(test.store.fullReads).equal(fullReadsBefore);
  });

  it('should say undefined, not zero, for a session whose tokens could not be priced', async () => {
    // Arrange
    const test = harness([candidate({ id: 's1' })], async () =>
      readEvidence([usageEvent('claude-opus-5', 1_000, 500), usageEvent('claude-sonnet-5', 1_000, 500)]),
    );
    await test.service.ingest();

    // Act
    const cost = test.service.costUsdMicrosOf('s1');

    // Assert
    should(cost).be.undefined();
  });
});

describe('AnalyticsIngestionService.rawRows', () => {
  it('should hand back every row as it was priced at ingest, in one read of the store', async () => {
    // Arrange
    const test = harness([candidate({ id: 's1' }), candidate({ id: 's2' })], async () =>
      readEvidence([usageEvent('claude-opus-5', 1_000, 500)]),
    );
    await test.service.ingest();
    const before = test.store.fullReads;

    // Act
    const rows = test.service.rawRows();

    // Assert
    should(rows.map(row => row.id).toSorted()).deepEqual(['s1', 's2']);
    should(rows.every(row => row.equivalentApiCostUsdMicros === 52_500)).be.true();
    should(test.store.fullReads).equal(before + 1);
  });
});

describe('AnalyticsIngestionService.ingest', () => {
  it('should price a session addressed by two spellings the catalog calls one model', async () => {
    // THE WHOLE PATH, not just the pricing step. The catalog's alias groups have to reach the FOLD:
    // that is where two spellings become one identity or a mixed-model refusal, and a refusal decided
    // without them leaves the session permanently unpriced no matter what the catalog says next.
    // Arrange
    const aliased: readonly AnalyticsPricingRate[] = [{ ...RATES[0]!, aliases: ['claude-opus-5-preview'] }];
    const test = harness(
      [candidate({ id: 's1' })],
      async () =>
        readEvidence([usageEvent('claude-opus-5', 1_000, 500), usageEvent('claude-opus-5-preview', 1_000, 500)]),
      { pricing: async () => aliased },
    );

    // Act
    await test.service.ingest();

    // Assert
    const [row] = test.store.rows();
    should(row?.raw.pricingModel).equal('claude-opus-5');
    should(row?.pricing).have.property('kind', 'priced');
    // 2000 input at 15 USD/M and 1000 output at 75 USD/M, in whole micros.
    should(row?.raw.equivalentApiCostUsdMicros).equal(105_000);
  });

  it('should read the reasons models have no price once a pass and say them on an unpriced row, and none when that read fails', async () => {
    // Arrange: a model the catalog does not price, and its maker reason.
    const reasons = new Map([['mystery-model', 'Runs on your own computer.']]);
    const run = async (noPriceReasons: () => Promise<ReadonlyMap<string, string>>) => {
      const test = harness(
        [candidate({ id: 's1' })],
        async () => readEvidence([usageEvent('mystery-model', 1_000, 500)]),
        { noPriceReasons },
      );
      await test.service.ingest();
      return test.service.read().rows[0]?.costGap;
    };

    // Act / Assert
    should(await run(async () => reasons)).equal('no_list_price|mystery-model|Runs on your own computer.');
    should(await run(async () => Promise.reject(new Error('logins is down')))).equal('unknown_pricing_model');
  });

  it('should leave a genuinely mixed-model session unpriced with the catalog in hand', async () => {
    // Aliases make one model addressable twice; they do not make two models one.
    const test = harness([candidate({ id: 's1' })], async () =>
      readEvidence([usageEvent('claude-opus-5', 1_000, 500), usageEvent('claude-sonnet-5', 1_000, 500)]),
    );

    await test.service.ingest();

    const [row] = test.store.rows();
    // The token total still stands — a count does not depend on which model produced it.
    should(row?.raw.tokens).equal(3_000);
    should(row?.raw.pricingModel).be.null();
    should(row?.pricing).containDeep({ kind: 'unpriced', reason: 'missing_pricing_model' });
    should(row?.raw.equivalentApiCostUsdMicros).be.null();
  });

  it('should store a finished session with the total folded from its own transcript', async () => {
    // Arrange
    const test = harness([candidate({ id: 's1' })], async () =>
      readEvidence([usageEvent('claude-opus-5', 1_000, 500)]),
    );

    // Act
    const summary = await test.service.ingest();

    // Assert
    should(summary.examined).equal(1);
    should(summary.ingested).equal(1);
    should(summary.usageRefused).equal(0);
    const [row] = test.store.rows();
    should(row?.raw.tokens).equal(1_500);
    should(row?.raw.inputTokens).equal(1_000);
    should(row?.usageRefusal).be.null();
    // 1000 input at 15 USD/M and 500 output at 75 USD/M, in whole micros.
    should(row?.raw.equivalentApiCostUsdMicros).equal(52_500);
    should(row?.pricing?.kind).equal('priced');
  });

  it('should store the turns the harness reported, and the daemon counter when it reported none', async () => {
    // Arrange
    const test = harness([candidate({ id: 's1', turns: 9 }), candidate({ id: 's2', turns: 4 })], async id =>
      id === 's1' ? readEvidence([usageEvent('claude-opus-5', 10, 5), usageEvent('claude-opus-5', 10, 5)]) : undefined,
    );

    // Act
    await test.service.ingest();

    // Assert — the reported turn count wins; with no reader the daemon's own counter answers, and time is unknown
    const rows = new Map(test.store.rows().map(row => [row.raw.id, row.raw]));
    should(rows.get('s1')?.turns).equal(2);
    should(rows.get('s1')?.activeDurationMs).be.null();
    should(rows.get('s2')?.activeDurationMs).be.null();
    should(rows.get('s2')?.turns).equal(4);
  });

  it('should keep the daemon turn counter when the harness reader answers with no turns (a converted v4 ferret)', async () => {
    // Arrange — v4 showed 3 turns for these three sessions; a reader that finds no transcript answers [], not "zero turns"
    const test = harness(
      [candidate({ id: 's1', turns: 1 }), candidate({ id: 's2', turns: 1 }), candidate({ id: 's3', turns: 1 })],
      async () => readEvidence([]),
    );

    // Act
    await test.service.ingest();

    // Assert
    const turns = test.store.rows().map(row => row.raw.turns);
    should(turns).deepEqual([1, 1, 1]);
  });

  it('should keep the display model distinct from the model the transcript priced', async () => {
    // A selector encodes a context-window choice the underlying model does not, so the display identity
    // and the pricing evidence are two facts. Overwriting one with the other loses which was which.
    // Arrange
    const test = harness([candidate({ id: 's1', selectedModel: 'claude-opus-5[1m]' })], async () =>
      readEvidence([usageEvent('claude-opus-5-20260101', 100, 100)]),
    );

    // Act
    await test.service.ingest();

    // Assert
    const [row] = test.store.rows();
    should(row?.raw.model).equal('claude-opus-5');
    should(row?.raw.contextWindow).equal(1_000_000);
    should(row?.raw.pricingModel).equal('claude-opus-5');
  });

  it('should refuse a session that has not reached a durable terminal state, counting the reason', async () => {
    // Arrange
    const test = harness(
      [
        candidate({ id: 'live', status: 'running' }),
        candidate({ id: 'unstamped', finishedAt: null }),
        candidate({ id: 'unknown', status: 'wrapped-up' }),
      ],
      async () => readEvidence([usageEvent('claude-opus-5', 10, 10)]),
    );

    // Act
    const summary = await test.service.ingest();

    // Assert
    should(summary.gateRefused).equal(3);
    should(summary.gateRefusals).deepEqual({ nonterminal_status: 1, no_finish_instant: 1, unknown_status: 1 });
    should(test.store.rows()).be.empty();
    should(test.reads).be.empty();
  });

  it('should store a session whose transcript could not be read as unknown, never as zero', async () => {
    // Arrange
    const test = harness([candidate({ id: 's1' })], async () => undefined);

    // Act
    const summary = await test.service.ingest();

    // Assert
    should(summary.ingested).equal(1);
    should(summary.usageRefused).equal(1);
    should(summary.sourceErrors).equal(0);
    const [row] = test.store.rows();
    should(row?.usageRefusal).equal('transcript_unresolved');
    should(row?.raw.tokens).be.null();
    should(row?.raw.equivalentApiCostUsdMicros).be.null();
    should(row?.pricing).be.null();
  });

  it('should treat a transcript read that raised as unreadable and count it as a source error', async () => {
    // A read that threw is not an empty transcript. Counting it separately is what lets the index report
    // that a source failed instead of reporting a fleet that spent nothing.
    // Arrange
    const test = harness([candidate({ id: 's1' })], async () => {
      throw new Error('the transcript file vanished mid-read');
    });

    // Act
    const summary = await test.service.ingest();

    // Assert
    should(summary.sourceErrors).equal(1);
    should(test.store.rows()[0]?.usageRefusal).equal('transcript_unresolved');
  });

  it('should not read a transcript twice for a session whose total is already proven', async () => {
    // Arrange
    const test = harness([candidate({ id: 's1' })], async () =>
      readEvidence([usageEvent('claude-opus-5', 1_000, 500)]),
    );
    await test.service.ingest();

    // Act
    const second = await test.service.ingest();

    // Assert
    should(second.unchanged).equal(1);
    should(second.ingested).equal(0);
    should(test.reads).deepEqual(['s1']);
  });

  it('should re-attempt a session whose fold was refused, because a refusal is not proof', async () => {
    // A refusal states what this daemon could read at that moment — a transcript not yet resolved, a
    // file mid-write — so the row is corrected as soon as the evidence can be read.
    // Arrange
    let resolvable = false;
    const test = harness([candidate({ id: 's1' })], async () =>
      resolvable ? readEvidence([usageEvent('claude-opus-5', 200, 100)]) : undefined,
    );
    await test.service.ingest();

    // Act
    resolvable = true;
    const second = await test.service.ingest();

    // Assert
    should(second.ingested).equal(1);
    should(second.unchanged).equal(0);
    should(test.reads).deepEqual(['s1', 's1']);
    should(test.store.rows()[0]?.raw.tokens).equal(300);
    should(test.store.rows()[0]?.usageRefusal).be.null();
  });

  it('should re-ingest when the operator edits the rate catalog', async () => {
    // THE CATALOG IS READ PER PASS, NEVER HELD. `parts.pricing` is a function the composition root
    // supplies, called at the top of every sweep, so an operator editing prices while the daemon runs
    // is reflected by the NEXT pass — no restart, and no rebuilt ingestion service. The catalog's
    // fingerprint is part of each session's signature, which is what makes the edit re-price rows
    // that were otherwise unchanged.
    // Arrange
    const test = harness([candidate({ id: 's1' })], async () =>
      readEvidence([usageEvent('claude-opus-5', 1_000, 500)]),
    );
    await test.service.ingest();
    const service = test.service;

    // Act — the same service instance, a different catalog.
    test.setPricing([{ ...RATES[0]!, rates: { ...RATES[0]!.rates, output: 150_000_000 } }]);
    const second = await service.ingest();

    // Assert
    should(second.ingested).equal(1);
    should(second.unchanged).equal(0);
    should(test.store.rows()[0]?.raw.equivalentApiCostUsdMicros).equal(90_000);
  });

  it('should re-price a mixed-model refusal when a later catalog edit joins the spellings', async () => {
    // The alias groups reach the fold, and the fold runs per pass — so an operator who adds the
    // missing alias fixes the session that was reported unpriced, on the next pass, without a
    // restart. If the aliases had been read once at construction this row would stay wrong forever.
    // Arrange
    const test = harness([candidate({ id: 's1' })], async () =>
      readEvidence([usageEvent('claude-opus-5', 1_000, 500), usageEvent('claude-opus-5-preview', 1_000, 500)]),
    );
    await test.service.ingest();
    should(test.store.rows()[0]?.raw.pricingModel).be.null();

    // Act — the same service instance, a catalog that now says the two spellings are one model.
    test.setPricing([{ ...RATES[0]!, aliases: ['claude-opus-5-preview'] }]);
    await test.service.ingest();

    // Assert
    should(test.store.rows()[0]?.raw.pricingModel).equal('claude-opus-5');
    should(test.store.rows()[0]?.raw.equivalentApiCostUsdMicros).equal(105_000);
  });

  it('should refuse the pass when the catalog cannot be read, not substitute an empty one', async () => {
    // A pricing provider that REJECTS — the config document unreadable, the provider feed down — refuses
    // the WHOLE pass. With no catalog no row could be priced, and the alternative, reading the rejection
    // as an empty catalog, would store every session as unpriced and report a fleet that spent nothing.
    // The rejection propagates out of the pass, and nothing is written behind it.
    // Arrange
    const test = harness(
      [candidate({ id: 's1' })],
      async () => readEvidence([usageEvent('claude-opus-5', 1_000, 500)]),
      { pricing: async () => Promise.reject(new Error('catalog unavailable')) },
    );

    // Act / Assert
    await should(test.service.ingest()).be.rejectedWith(/catalog unavailable/);
    should(test.store.rows()).be.empty();
  });

  it('should replace rather than accumulate when the same session is ingested twice', async () => {
    // A retry after a crash must not double-count. No column accumulates and the key is the session id,
    // so a second pass over the same evidence produces the same row.
    // Arrange
    const test = harness([candidate({ id: 's1' })], async () =>
      readEvidence([usageEvent('claude-opus-5', 1_000, 500)]),
    );

    // Act
    await test.service.ingest();
    const before = test.store.rows()[0]?.raw;
    await test.service.rebuild();

    // Assert
    should(test.store.rows()).have.length(1);
    should(test.store.rows()[0]?.raw).deepEqual(before!);
    should(test.store.drops).equal(1);
  });

  it('should forget a row whose durable session records are gone', async () => {
    // The records are authoritative; an index outliving them would answer for a fleet that is gone.
    // Arrange
    const test = harness([candidate({ id: 's1' }), candidate({ id: 's2' })], async () =>
      readEvidence([usageEvent('claude-opus-5', 10, 10)]),
    );
    await test.service.ingest();

    // Act
    test.setCandidates([candidate({ id: 's1' })]);
    const second = await test.service.ingest();

    // Assert
    should(second.forgotten).equal(1);
    should(test.store.rows().map(row => row.raw.id)).deepEqual(['s1']);
  });

  it('should forget a row whose session went back to work', async () => {
    // A revive puts a stopped session back to running, so the totals ingested when it ended are no
    // longer its final ones. Keeping the row would report a running session's spend as a finished run's.
    // Arrange
    const test = harness([candidate({ id: 's1', status: 'stopped' })], async () =>
      readEvidence([usageEvent('claude-opus-5', 10, 10)]),
    );
    await test.service.ingest();

    // Act
    test.setCandidates([candidate({ id: 's1', status: 'running' })]);
    const second = await test.service.ingest();

    // Assert
    should(second.forgotten).equal(1);
    should(second.gateRefused).equal(1);
    should(test.store.rows()).be.empty();
  });

  it('should fold every session when there are more of them than the concurrency allows', async () => {
    // Arrange
    const test = harness(
      [candidate({ id: 's1' }), candidate({ id: 's2' }), candidate({ id: 's3' })],
      async () => readEvidence([usageEvent('claude-opus-5', 10, 10)]),
      { concurrency: 2 },
    );

    // Act
    const summary = await test.service.ingest();

    // Assert
    should(summary.ingested).equal(3);
    should(test.reads).have.length(3);
  });

  it('should read at most its cap per pass and leave the rest for the next pass', async () => {
    // Arrange
    const test = harness(
      ['s1', 's2', 's3', 's4', 's5'].map(id => candidate({ id })),
      async () => readEvidence([usageEvent('claude-opus-5', 10, 10)]),
      { concurrency: 2, readsPerPass: 2 },
    );

    // Act
    const first = await test.service.ingest();
    const second = await test.service.ingest();
    const third = await test.service.ingest();

    // Assert — every session is read once, two per pass, and nothing is read twice.
    should([first.ingested, first.postponed]).deepEqual([2, 3]);
    should([second.ingested, second.postponed]).deepEqual([2, 1]);
    should([third.ingested, third.postponed, third.unchanged]).deepEqual([1, 0, 4]);
    should(test.reads).deepEqual(['s1', 's2', 's3', 's4', 's5']);
  });

  it('should count a fold that raised as a source error with an unreadable refusal, never as zero', async () => {
    // Arrange
    const test = harness([candidate({ id: 's1' })], async () => readEvidence([]), {
      folds: {
        foldFor: async () => {
          throw new Error('the analytics worker failed');
        },
      },
    });

    // Act
    const summary = await test.service.ingest();

    // Assert
    should(summary.sourceErrors).equal(1);
    should(summary.usageRefused).equal(1);
  });

  it('should run passes one at a time so neither re-folds what the other proved', async () => {
    // Two overlapping passes would each read the store's markers before the other wrote its rows.
    // Arrange
    let release = (): void => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const test = harness([candidate({ id: 's1' })], async () => {
      await gate;
      return readEvidence([usageEvent('claude-opus-5', 10, 10)]);
    });

    // Act — the first pass is running when the second is asked for.
    const first = test.service.ingest();
    await new Promise(resolve => setImmediate(resolve));
    const second = test.service.ingest();
    release();

    // Assert
    should((await first).ingested).equal(1);
    should((await second).ingested).equal(0);
    should((await second).unchanged).equal(1);
    should(test.reads).deepEqual(['s1']);
  });

  it('should join a pass that is already waiting instead of queueing another behind it', async () => {
    // A timer that outpaced a slow pass used to grow the queue without bound; a waiting pass will read
    // everything a second one would have.
    // Arrange
    let release = (): void => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let listings = 0;
    const test = harness([candidate({ id: 's1' })], async () => readEvidence([usageEvent('claude-opus-5', 10, 10)]), {
      candidates: {
        listCandidates: async () => {
          listings += 1;
          await gate;
          return [candidate({ id: 's1' })];
        },
      },
    });

    // Act — one pass running, then three asks while the next one waits behind it.
    const running = test.service.ingest();
    await new Promise(resolve => setImmediate(resolve));
    const waiting = [test.service.ingest(), test.service.ingest(), test.service.ingest()];
    release();
    await running;
    const joined = await Promise.all(waiting);

    // Assert — two passes ran, not four, and the three asks share the second one's answer.
    should(listings).equal(2);
    should(joined[1]).equal(joined[0]);
    should(joined[2]).equal(joined[0]);
  });

  it('should leave an unchanged read refusal unread until it is old, and re-read a changed one at once', async () => {
    // A finished transcript too big to read whole is refused the same way on every pass; re-reading it
    // each minute was most of a second of a blocked loop per session, forever.
    // Arrange
    let nowMs = Date.parse('2026-08-02T00:00:00.000Z');
    const test = harness([candidate({ id: 's1' })], async () => readEvidence([]), {
      clock: { now: () => new Date(nowMs).toISOString() },
    });
    await test.service.ingest();

    // Act
    nowMs += 60_000;
    const soon = await test.service.ingest();
    nowMs += REFUSAL_RETRY_MS;
    const later = await test.service.ingest();
    test.setPricing([{ ...RATES[0]!, rates: { ...RATES[0]!.rates, output: 150_000_000 } }]);
    const repriced = await test.service.ingest();

    // Assert
    should(test.store.rows()[0]?.usageRefusal).equal('no_usage_evidence');
    should(soon.deferred).equal(1);
    should(soon.ingested).equal(0);
    should(later.deferred).equal(0);
    should(later.ingested).equal(1);
    should(repriced.ingested).equal(1);
    should(test.reads).deepEqual(['s1', 's1', 's1']);
  });

  it('should keep serving later passes after one of them failed', async () => {
    // A background timer keeps firing; a pass that raised must not wedge the chain behind it.
    // Arrange
    let broken = true;
    const test = harness([candidate({ id: 's1' })], async () => readEvidence([usageEvent('claude-opus-5', 10, 10)]), {
      candidates: {
        listCandidates: async () => {
          if (broken) throw new Error('the state home could not be listed');
          return [candidate({ id: 's1' })];
        },
      },
    });

    // Act
    await test.service.ingest().should.be.rejected();
    broken = false;

    // Assert
    should((await test.service.ingest()).ingested).equal(1);
  });
});

describe('AnalyticsIngestionService.read', () => {
  it('should report an unproven fold as a pending source rather than an indexed one', async () => {
    // Arrange
    const test = harness([candidate({ id: 's1' }), candidate({ id: 's2' })], async id =>
      id === 's1' ? readEvidence([usageEvent('claude-opus-5', 10, 10)]) : undefined,
    );

    // Act
    await test.service.ingest();
    const read = test.service.read();

    // Assert
    should(read.rows).have.length(2);
    should(read.status).deepEqual({
      schemaVersion: ANALYTICS_INDEX_SCHEMA_VERSION,
      sessions: 2,
      tokenSessions: 1,
      transcriptSources: 2,
      indexedTranscriptSources: 1,
      pendingTranscriptSources: 1,
      notCountedAgain: 0,
      sourceErrors: 0,
      refreshing: false,
      lastTokenRefreshAt: test.store.status().lastIngestedAt!,
    });
  });

  it('should say why an unreadable session has no cost, and price a readable one at the rates of its day and of today', async () => {
    // Arrange: the rate fell on 2026-09-01, after the session ran and before the read.
    const [base] = RATES as [AnalyticsPricingRate];
    const dated: readonly AnalyticsPricingRate[] = [
      { ...base, validThrough: '2026-08-31T23:59:59.999Z' },
      {
        ...base,
        pricingKey: 'operator:claude-opus-5:2026-09',
        validFrom: '2026-09-01T00:00:00.000Z',
        rates: { ...base.rates, input: 1_000_000, output: 5_000_000 },
      },
    ];
    const test = harness(
      [candidate({ id: 'ok' }), candidate({ id: 'lost' })],
      async id => (id === 'ok' ? readEvidence([usageEvent('claude-opus-5', 1_000_000, 1_000_000)]) : undefined),
      { clock: { now: () => '2026-11-01T00:00:00.000Z' } },
    );
    test.setPricing(dated);

    // Act
    await test.service.ingest();
    const rows = new Map(test.service.read().rows.map(row => [row.id, row]));

    // Assert: 1M in × $15 + 1M out × $75 then; × $1 + × $5 today.
    should(rows.get('ok')).match({
      equivalentApiCostUsdMicros: 90_000_000,
      equivalentApiCostCurrentUsdMicros: 6_000_000,
      costGap: null,
    });
    should(rows.get('lost')).match({
      equivalentApiCostUsdMicros: null,
      equivalentApiCostCurrentUsdMicros: null,
      costGap: 'transcript_unresolved',
    });
  });

  it('should say a pass is in flight while one is running', async () => {
    // An index that is mid-refresh and one that has nothing to say look identical from the outside and
    // are completely different states.
    // Arrange
    let release = (): void => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const test = harness([candidate({ id: 's1' })], async () => {
      await gate;
      return readEvidence([usageEvent('claude-opus-5', 10, 10)]);
    });

    // Act
    const pass = test.service.ingest();

    // Assert
    should(test.service.read().status.refreshing).be.true();
    release();
    await pass;
    should(test.service.read().status.refreshing).be.false();
  });

  it('should omit the last refresh instant while nothing is ingested rather than inventing one', async () => {
    // Arrange
    const test = harness([], async () => undefined);

    // Act
    const read = test.service.read();

    // Assert
    should(read.status).not.have.property('lastTokenRefreshAt');
    should(read.status.sessions).equal(0);
    should(read.rows).be.empty();
  });

  it('should carry the last pass‘s source errors into the account it reports', async () => {
    // Arrange
    const test = harness([candidate({ id: 's1' })], async () => {
      throw new Error('unreadable');
    });

    // Act
    await test.service.ingest();

    // Assert
    should(test.service.read().status.sourceErrors).equal(1);
  });
});

describe('AnalyticsIngestionService.rebuildRequired', () => {
  it('should report what the store said when it was opened', async () => {
    // DECLARED rather than inferred from an empty table: an index that was thrown away and one that has
    // simply never seen a finished session both hold no rows.
    // Arrange / Act / Assert
    should(harness([], async () => undefined, { rebuildRequired: true }).service.rebuildRequired).be.true();
    should(harness([], async () => undefined).service.rebuildRequired).be.false();
  });
});

describe('AnalyticsIngestionService.idle', () => {
  it('should be idle only once a pass has run and left no session over for its cap', async () => {
    // Arrange
    const test = harness(
      ['s1', 's2', 's3'].map(id => candidate({ id })),
      async () => readEvidence([usageEvent('claude-opus-5', 10, 10)]),
      { concurrency: 1, readsPerPass: 2 },
    );

    // Act
    const before = test.service.idle;
    await test.service.ingest();
    const capped = test.service.idle;
    await test.service.ingest();

    // Assert — nothing is known before the first pass, and a pass that left sessions over is not the end of the work.
    should([before, capped, test.service.idle]).deepEqual([false, false, true]);
  });
});

/** Records what the service asks of its trigger. */
class RecordingTrigger {
  readonly nudges: number[] = [];
  nudge(withinMs: number): void {
    this.nudges.push(withinMs);
  }
}

describe('when an ingestion pass is owed', () => {
  const evidence = async () => readEvidence([usageEvent('claude-opus-5', 10, 10)]);

  it('should owe a pass for an ended session, and for a revived one the index holds — never for a running one', async () => {
    // Arrange — one session ingested, then revived.
    const trigger = new RecordingTrigger();
    const test = harness([candidate({ id: 's1' })], evidence, { trigger });
    await test.service.ingest();

    // Act
    test.service.ferretChanged('s1', false);
    test.service.ferretChanged('s2', false);
    test.service.ferretChanged('s3', true);

    // Assert
    should(trigger.nudges).deepEqual([ANALYTICS_ENDED_SETTLE_MS, ANALYTICS_ENDED_SETTLE_MS]);
    should(test.service.owes('s1', false)).be.true();
    should(test.service.owes('s2', false)).be.false();
  });

  it('should owe a pass soon after a price was written, also when the price list cannot be read just then', async () => {
    // Arrange
    const trigger = new RecordingTrigger();
    const test = harness([], evidence, { trigger, pricing: async () => await Promise.reject(new Error('busy')) });

    // Act
    await test.service.pricingChanged();

    // Assert
    should(trigger.nudges).deepEqual([ANALYTICS_PRICING_SETTLE_MS]);
  });

  const PRICE_MOVED = RATES.map(rate => ({ ...rate, verifiedAt: '2026-08-02' }));

  it('should ask for nothing when the written prices are what the last pass priced with', async () => {
    const trigger = new RecordingTrigger();
    const test = harness([], evidence, { trigger });
    await test.service.ingest();

    await test.service.pricingChanged();

    should(trigger.nudges).deepEqual([]);
  });

  it('should make one pass of ten edits, and another of an edit after that pass', async () => {
    const trigger = new RecordingTrigger();
    const test = harness([], evidence, { trigger });
    await test.service.ingest();

    test.setPricing(PRICE_MOVED);
    await Promise.all(Array.from({ length: 5 }, async () => await test.service.pricingChanged()));
    for (let edit = 0; edit < 5; edit += 1) await test.service.pricingChanged();
    should(trigger.nudges).deepEqual([ANALYTICS_PRICING_SETTLE_MS]);

    await test.service.ingest();
    test.setPricing(RATES);
    await test.service.pricingChanged();
    should(trigger.nudges).deepEqual([ANALYTICS_PRICING_SETTLE_MS, ANALYTICS_PRICING_SETTLE_MS]);
  });

  it('should not lose an edit made while a pass is reading the list, also one that goes back to the list before', async () => {
    const trigger = new RecordingTrigger();
    let list = RATES;
    let reading: (() => void) | undefined;
    const test = harness([], evidence, {
      trigger,
      pricing: async () => {
        const read = list;
        if (reading !== undefined) {
          const wait = Promise.withResolvers<void>();
          reading = wait.resolve;
          await wait.promise;
        }
        return read;
      },
    });
    await test.service.ingest();

    // The pass has read the new list and not said so yet; the price goes back in that moment.
    list = PRICE_MOVED;
    reading = () => undefined;
    const pass = test.service.ingest();
    await new Promise(resolve => setTimeout(resolve, 0));
    const go = reading;
    reading = undefined;
    list = RATES;
    await test.service.pricingChanged();
    go();
    await pass;

    should(trigger.nudges).deepEqual([ANALYTICS_PRICING_SETTLE_MS]);
  });

  it('should ask for a catch-up pass only while a pass leaves reads over', async () => {
    // Arrange
    const trigger = new RecordingTrigger();
    const test = harness(
      ['s1', 's2', 's3'].map(id => candidate({ id })),
      evidence,
      { readsPerPass: 2, trigger },
    );

    // Act
    await test.service.ingest();
    await test.service.ingest();

    // Assert
    should(trigger.nudges).deepEqual([ANALYTICS_CATCH_UP_MS]);
  });

  it('should arm nothing without a trigger', async () => {
    // Arrange
    const bare = harness([], evidence).service;

    // Act
    bare.ferretChanged('s1', true);
    await bare.pricingChanged();

    // Assert
    should(ANALYTICS_BACKSTOP_MS).equal(REFUSAL_RETRY_MS);
  });
});

describe('AnalyticsIngestionService.ingest and the session archive', () => {
  const finished = async () => readEvidence([usageEvent('claude-opus-5', 1_000, 500)]);

  it('should keep the row of a session that left the list, because it left the list and not the disk', async () => {
    const live = candidate({ id: 's1' });
    const test = harness([live], finished);
    await test.service.ingest();
    should([...test.store.saved.keys()]).deepEqual(['s1']);

    // The archive takes it out of the live list; it is named as archived.
    test.setCandidates([]);
    const archivedHarness = new AnalyticsIngestionService({
      candidates: { listCandidates: async () => [], archived: () => ['s1'] },
      folds: { foldFor: async (_id, aliasGroups) => foldAnalyticsTurns(await finished(), aliasGroups) },
      store: test.store,
      pricing: async () => RATES,
      clock: { now: () => '2026-08-03T00:00:00.000Z' },
      concurrency: 2,
      rebuildRequired: false,
    });
    await archivedHarness.ingest();

    should([...test.store.saved.keys()]).deepEqual(['s1']);
    // And a pass is still owed if a write revives it.
    should(archivedHarness.owes('s1', false)).be.true();
  });

  it('should still forget a stored row nothing names — not live, not archived', async () => {
    const test = harness([candidate({ id: 's1' })], finished);
    await test.service.ingest();
    test.setCandidates([]);

    await test.service.ingest();

    should([...test.store.saved.keys()]).deepEqual([]);
  });

  it('should ingest an archived session the store never held, by reading it on demand', async () => {
    const asked: string[] = [];
    const store = new MemoryStore();
    const service = new AnalyticsIngestionService({
      candidates: {
        listCandidates: async () => [],
        archived: () => ['old', 'unreadable'],
        candidate: async id => {
          asked.push(id);
          return id === 'old' ? candidate({ id: 'old' }) : undefined;
        },
      },
      folds: { foldFor: async (_id, aliasGroups) => foldAnalyticsTurns(await finished(), aliasGroups) },
      store,
      pricing: async () => RATES,
      clock: { now: () => '2026-08-03T00:00:00.000Z' },
      concurrency: 2,
      rebuildRequired: false,
    });

    await service.ingest();
    await service.ingest();

    should([...store.saved.keys()]).deepEqual(['old']);
    // The second pass does not read what the store holds again, and an unreadable one waits out the refusal retry.
    should(asked).deepEqual(['old', 'unreadable']);
  });

  const archiveParts = (
    candidates: AnalyticsIngestionParts['candidates'],
    store: MemoryStore,
    nudge: (delayMs: number) => void = () => undefined,
  ) =>
    new AnalyticsIngestionService({
      candidates,
      folds: { foldFor: async (_id, aliasGroups) => foldAnalyticsTurns(await finished(), aliasGroups) },
      store,
      pricing: async () => RATES,
      clock: { now: () => '2026-08-03T00:00:00.000Z' },
      concurrency: 2,
      rebuildRequired: false,
      trigger: { nudge },
    });

  it('should delete nothing while the archive is not known, and a purged session once it is', async () => {
    const test = harness([candidate({ id: 's1' })], finished);
    await test.service.ingest();
    let archived: readonly string[] | undefined;
    const service = archiveParts({ listCandidates: async () => [], archived: () => archived }, test.store);

    await service.ingest();
    should([...test.store.saved.keys()]).deepEqual(['s1']);

    archived = [];
    await service.ingest();
    should([...test.store.saved.keys()]).deepEqual([]);
  });

  it('should not lose a session archived while the live list was being read', async () => {
    const test = harness([candidate({ id: 's1' })], finished);
    await test.service.ingest();
    let archivedNow = false;
    const service = archiveParts(
      {
        listCandidates: async () => {
          archivedNow = true;
          return [];
        },
        archived: () => (archivedNow ? ['s1'] : []),
      },
      test.store,
    );

    await service.ingest();

    should([...test.store.saved.keys()]).deepEqual(['s1']);
  });

  it('should ingest a session both listed and archived once, without reading it on demand', async () => {
    const store = new MemoryStore();
    const asked: string[] = [];
    const service = archiveParts(
      {
        listCandidates: async () => [candidate({ id: 's1' })],
        archived: () => ['s1'],
        candidate: async id => {
          asked.push(id);
          return candidate({ id });
        },
      },
      store,
    );

    await service.ingest();

    should([...store.saved.keys()]).deepEqual(['s1']);
    should(asked).deepEqual([]);
  });

  it('should bring back a few dozen archived sessions a pass, newest first, and ask for the next pass', async () => {
    const ids = Array.from({ length: 100 }, (_, index) => `a${String(index).padStart(3, '0')}`);
    const asked: string[] = [];
    const nudges: number[] = [];
    const store = new MemoryStore();
    const service = archiveParts(
      {
        listCandidates: async () => [],
        archived: () => ids,
        candidate: async id => {
          asked.push(id);
          return candidate({ id });
        },
      },
      store,
      delay => nudges.push(delay),
    );

    const first = await service.ingest();
    should(asked).deepEqual(ids.slice(0, ARCHIVED_READS_PER_PASS));
    should(first.postponed).equal(100 - ARCHIVED_READS_PER_PASS);
    should(nudges).deepEqual([ANALYTICS_CATCH_UP_MS]);

    await service.ingest();
    await service.ingest();
    should(asked).deepEqual(ids);
    should([...store.saved.keys()].sort()).deepEqual(ids);
  });

  /** An archive source over a clock the test moves; `asked` lists every on-demand read, in order. */
  const timed = (
    extra: Partial<AnalyticsIngestionParts['candidates']>,
    evidence: () => TurnEvidence,
    nudge?: (delayMs: number) => void,
    prices: () => readonly AnalyticsPricingRate[] = () => RATES,
  ) => {
    let nowMs = Date.parse('2026-08-03T00:00:00.000Z');
    const asked: string[] = [];
    const store = new MemoryStore();
    const service = new AnalyticsIngestionService({
      candidates: {
        listCandidates: async () => [],
        candidate: async id => {
          asked.push(id);
          return candidate({ id });
        },
        ...extra,
      },
      folds: { foldFor: async (_id, aliasGroups) => foldAnalyticsTurns(evidence(), aliasGroups) },
      store,
      pricing: async () => prices(),
      clock: { now: () => new Date(nowMs).toISOString() },
      concurrency: 2,
      rebuildRequired: false,
      ...(nudge === undefined ? {} : { trigger: { nudge } }),
    });
    return { service, store, asked, later: (ms: number) => (nowMs += ms) };
  };

  it('should read a brought-back session again once the refusal is old, until a read proves its total', async () => {
    let readable = false;
    const test = timed({ archived: () => ['a'] }, () => (readable ? [usageEvent('claude-opus-5', 1_000, 500)] : []));

    await test.service.ingest();
    test.later(60_000);
    await test.service.ingest();
    should(test.asked).deepEqual(['a']);
    should(test.store.saved.get('a')?.usageRefusal).equal('no_usage_evidence');

    readable = true;
    test.later(REFUSAL_RETRY_MS);
    await test.service.ingest();
    should(test.asked).deepEqual(['a', 'a']);
    should(test.store.saved.get('a')?.usageRefusal).equal(null);

    test.later(REFUSAL_RETRY_MS);
    await test.service.ingest();
    should(test.asked).deepEqual(['a', 'a']);
  });

  it('should leave an archived old row that waits for a price alone while the list is the same, and read it at once when it changes', async () => {
    let prices = RATES;
    const test = timed(
      { archived: () => ['a'] },
      () => [usageEvent('claude-opus-5', 1_000, 500)],
      undefined,
      () => prices,
    );
    await test.service.ingest();
    await test.service.ingest();
    const counted = test.store.saved.get('a');
    if (counted === undefined) throw new Error('the session was not stored');
    const old = { ...counted, signature: `${CARRIED_SIGNATURE_PREFIX}${counted.signature}` };
    test.store.saved.set('a', old);

    // Its model leaves the list: read once, and the older count stays.
    prices = [];
    for (let pass = 0; pass < 5; pass += 1) {
      await test.service.ingest();
      test.later(REFUSAL_RETRY_MS);
    }
    should(test.asked).deepEqual(['a', 'a']);
    should(test.store.saved.get('a')).equal(old);

    // The price is back, in the same moment: no quarter hour and no day goes by.
    test.later(-REFUSAL_RETRY_MS);
    prices = RATES;
    await test.service.ingest();
    should(test.asked).deepEqual(['a', 'a', 'a']);
    should(test.store.saved.get('a')?.signature).equal(counted.signature);
    should(test.store.saved.get('a')?.raw.equivalentApiCostUsdMicros).equal(52_500);
  });

  it('should count an archived session without a price once, and again only for a list that has its price, also after a new start', async () => {
    let prices: readonly AnalyticsPricingRate[] = [];
    const test = timed(
      { archived: () => ['a'] },
      () => [usageEvent('claude-opus-5', 1_000, 500)],
      undefined,
      () => prices,
    );
    const passes = async (count: number): Promise<number> => {
      for (let pass = 0; pass < count; pass += 1) {
        await test.service.ingest();
        test.later(REFUSAL_RETRY_MS);
      }
      return test.asked.length;
    };
    should(await passes(4)).equal(1);
    const unpriced = test.store.saved.get('a');
    if (unpriced === undefined) throw new Error('the session was not stored');
    should(unpriced.raw.equivalentApiCostUsdMicros).equal(null);

    // Another list without its price: looked at, not read.
    prices = RATES.map(rate => ({ ...rate, pricingKey: 'operator:other', modelId: 'other-model' }));
    should(await passes(3)).equal(1);

    // A daemon that starts anew finds the row in its store, and reads nothing for a list without the price either.
    const next = timed(
      { archived: () => ['a'] },
      () => [usageEvent('claude-opus-5', 1_000, 500)],
      undefined,
      () => prices,
    );
    next.store.saved.set('a', unpriced);
    await next.service.ingest();
    await next.service.ingest();
    should(next.asked).deepEqual([]);

    prices = RATES;
    should(await passes(3)).equal(2);
    should(test.store.saved.get('a')?.raw.equivalentApiCostUsdMicros).equal(52_500);
  });

  it('should look once, after a new start, at an archived session whose price begins only after its request, and then wait for another list', async () => {
    // In force when the session ended, not yet when it asked: the list looks as if it had the price, and the session stays without one.
    const late = RATES.map(rate => ({ ...rate, validFrom: '2026-08-01T00:45:00.000Z' }));
    const daemon = () =>
      timed(
        { archived: () => ['a'] },
        () => [usageEvent('claude-opus-5', 1_000, 500)],
        undefined,
        () => late,
      );
    const first = daemon();
    for (let pass = 0; pass < 3; pass += 1) await first.service.ingest();
    should(first.asked).deepEqual(['a']);
    const unpriced = first.store.saved.get('a');
    if (unpriced === undefined) throw new Error('the session was not stored');
    should(unpriced.raw.equivalentApiCostUsdMicros).equal(null);

    const next = daemon();
    next.store.saved.set('a', unpriced);
    for (let pass = 0; pass < 4; pass += 1) {
      await next.service.ingest();
      next.later(REFUSAL_RETRY_MS);
    }
    should(next.asked).deepEqual(['a']);
    should(next.store.saved.get('a')).equal(unpriced);
  });

  it('should reach every one of 1,000 archived sessions with nothing to show, then go quiet', async () => {
    const ids = Array.from({ length: 1_000 }, (_, index) => `n${String(index).padStart(4, '0')}`);
    const nudges: number[] = [];
    const test = timed(
      { archived: () => ids },
      () => [],
      delay => nudges.push(delay),
    );

    // The never-read ones go first, 48 a pass with the 60 s nudge between; a retry never asks for the nudge.
    for (let pass = 0; pass < 21; pass += 1) {
      await test.service.ingest();
      test.later(60_000);
    }
    // The last pass has 40 never-read left and spends its other 8 reads on retries.
    should(new Set(test.asked).size).equal(1_000);
    should(test.asked.length).equal(1_008);
    should(nudges.length).equal(20);

    // Retries, a quarter hour apart: the older ones get their turn, each read three times, and then the passes go quiet.
    let quiet = 0;
    for (let pass = 0; pass < 200 && quiet < 2; pass += 1) {
      const before = test.asked.length;
      await test.service.ingest();
      quiet = test.asked.length === before ? quiet + 1 : 0;
      test.later(REFUSAL_RETRY_MS);
    }
    should(test.asked.length).equal(3_000);
    should(ids.every(id => test.asked.filter(each => each === id).length === 3)).be.true();
    should(nudges.length).equal(20);

    // A day on, they are asked again.
    test.later(24 * 3_600_000);
    await test.service.ingest();
    should(test.asked.length).equal(3_048);
  });

  it('should count an archived session the gate refuses as a miss, so it waits out the retry', async () => {
    const asked: string[] = [];
    const test = timed(
      {
        archived: () => ['r'],
        candidate: async id => {
          asked.push(id);
          return candidate({ id, status: 'running', finishedAt: null });
        },
      },
      () => [],
    );

    await test.service.ingest();
    test.later(60_000);
    await test.service.ingest();
    should(asked).deepEqual(['r']);
    test.later(REFUSAL_RETRY_MS);
    await test.service.ingest();

    should(asked).deepEqual(['r', 'r']);
    should(test.store.saved.size).equal(0);
  });

  it('should ask a session its way back only once it left the archive and returned, so a left id is not remembered', async () => {
    let archived: readonly string[] = ['x'];
    const asked: string[] = [];
    const test = timed(
      {
        archived: () => archived,
        candidate: async id => {
          asked.push(id);
          return undefined;
        },
      },
      () => [],
    );

    await test.service.ingest();
    archived = [];
    await test.service.ingest();
    archived = ['x'];
    test.later(60_000);
    await test.service.ingest();

    should(asked).deepEqual(['x', 'x']);
  });

  it('should delete a row only when Ferrets says its folder is gone: asked of the ids about to go, kept on no answer', async () => {
    const test = harness(
      [candidate({ id: 'gone' }), candidate({ id: 'damaged' }), candidate({ id: 'revived' })],
      finished,
    );
    await test.service.ingest();
    let answer: readonly string[] | undefined;
    const asked: (readonly string[])[] = [];
    const service = archiveParts(
      {
        // `revived` is running again: listed, and not an ended session, so its row goes as it always did, unasked.
        listCandidates: async () => [candidate({ id: 'revived', status: 'running', finishedAt: null })],
        archived: () => [],
        gone: async ids => {
          asked.push([...ids].sort());
          return answer;
        },
      },
      test.store,
    );

    await service.ingest();
    should([...test.store.saved.keys()].sort()).deepEqual(['damaged', 'gone']);
    should(asked).deepEqual([['damaged', 'gone']]);

    answer = [];
    await service.ingest();
    should([...test.store.saved.keys()].sort()).deepEqual(['damaged', 'gone']);

    answer = ['gone'];
    await service.ingest();
    should([...test.store.saved.keys()]).deepEqual(['damaged']);
  });

  it('should read no archived session when the source cannot read one on demand', async () => {
    const store = new MemoryStore();
    const service = new AnalyticsIngestionService({
      candidates: { listCandidates: async () => [], archived: () => ['old'] },
      folds: { foldFor: async (_id, aliasGroups) => foldAnalyticsTurns(await finished(), aliasGroups) },
      store,
      pricing: async () => RATES,
      clock: { now: () => '2026-08-03T00:00:00.000Z' },
      concurrency: 2,
      rebuildRequired: false,
    });

    await service.ingest();

    should([...store.saved.keys()]).deepEqual([]);
  });
});

describe('AnalyticsIngestionService documents of a stopped session', () => {
  it('should read the documents of only the sessions due this pass, never of the whole backlog', async () => {
    // Arrange: 1,000 ended sessions and a cap of 200 — the 10,000-ferret backlog in miniature. Their summaries are
    // free (the registry holds them); a session's own documents cost two disk reads each.
    const ids = Array.from({ length: 1_000 }, (_, index) => `s${String(index)}`);
    const documentReads: string[] = [];
    const store = new MemoryStore();
    const service = new AnalyticsIngestionService({
      candidates: {
        listCandidates: async () =>
          ids.map(id => candidate({ id, turns: null, startedAt: null, contextEndPercent: null })),
        evidence: async id => {
          documentReads.push(id);
          return {
            selectedModel: null,
            turns: 4,
            startedAt: '2026-08-01T00:00:00.000Z',
            contextWindow: null,
            contextEndPercent: 10,
          };
        },
      },
      folds: {
        foldFor: async (_id, aliasGroups) =>
          foldAnalyticsTurns(readEvidence([usageEvent('claude-opus-5', 10, 10)]), aliasGroups),
      },
      store,
      pricing: async () => RATES,
      clock: { now: () => '2026-08-02T00:00:00.000Z' },
      concurrency: 2,
      readsPerPass: 200,
      rebuildRequired: false,
    });

    // Act
    const first = await service.ingest();
    const second = await service.ingest();

    // Assert: two passes read the documents of 400 sessions, not 2,000; the evidence still lands on the row.
    should([first.ingested, second.ingested]).deepEqual([200, 200]);
    should(documentReads).have.length(400);
    should(store.saved.get('s0')?.raw.contextEndPercent).equal(10);
  });

  it('should read no document at all for a pass with nothing due', async () => {
    // Arrange
    let documentReads = 0;
    const test = harness(
      ['s1', 's2'].map(id => candidate({ id })),
      async () => readEvidence([usageEvent('claude-opus-5', 10, 10)]),
      {
        candidates: {
          listCandidates: async () => ['s1', 's2'].map(id => candidate({ id })),
          evidence: async () => {
            documentReads += 1;
            return undefined;
          },
        },
      },
    );
    await test.service.ingest();
    documentReads = 0;

    // Act
    const summary = await test.service.ingest();

    // Assert
    should(summary.unchanged).equal(2);
    should(documentReads).equal(0);
  });

  it('should keep a row carried from schema 4 while its re-fold is refused, and replace it once the fold succeeds', async () => {
    // A schema-4 row is the only evidence left of what the session cost; a transcript that is gone must not blank it.
    // Arrange — a stored row whose signature carries the schema-4 mark, and a transcript that cannot be read.
    let nowMs = Date.parse('2026-08-02T00:00:00.000Z');
    let evidence: TurnEvidence = readEvidence([usageEvent('claude-opus-5', 1_000, 500)]);
    const test = harness([candidate({ id: 's1' })], async () => evidence, {
      clock: { now: () => new Date(nowMs).toISOString() },
    });
    await test.service.ingest();
    const proven = test.store.saved.get('s1')!;
    test.store.saved.set('s1', { ...proven, signature: `${CARRIED_SIGNATURE_PREFIX}${proven.signature}` });
    evidence = readEvidence([]);

    // Act
    const refused = await test.service.ingest();
    should(test.store.saved.get('s1')?.raw.equivalentApiCostUsdMicros).equal(proven.raw.equivalentApiCostUsdMicros);
    should(test.store.saved.get('s1')?.pricing).deepEqual(proven.pricing);
    nowMs += 60_000;
    const waiting = await test.service.ingest();
    nowMs += REFUSAL_RETRY_MS;
    const again = await test.service.ingest();
    evidence = readEvidence([usageEvent('claude-opus-5', 1_000, 500)]);
    nowMs += REFUSAL_RETRY_MS;
    const folded = await test.service.ingest();

    // Assert
    should(refused.ingested).equal(0);
    should(refused.usageRefused).equal(0);
    should(waiting.deferred).equal(1);
    should(again.deferred).equal(0);
    should(again.ingested).equal(0);
    should(test.store.saved.get('s1')?.raw.equivalentApiCostUsdMicros).equal(proven.raw.equivalentApiCostUsdMicros);
    should(test.store.saved.get('s1')?.pricing).deepEqual(proven.pricing);
    should(folded.ingested).equal(1);
    should(test.store.saved.get('s1')?.signature).equal(proven.signature);
    should(test.store.saved.get('s1')?.raw.tokens).equal(1_500);
    should(test.reads).deepEqual(['s1', 's1', 's1', 's1']);
  });

  it('should keep a PROVEN row when a price edit sends its transcript to be read again and the transcript is gone', async () => {
    // A price edit changes every signature, so a finished, listed session is read again. Claude cleans old transcripts up: the read
    // is then refused, and the refusal must not replace the figures the row already holds (the owner's numbers would be lost).
    // Arrange: a proven row, then a price edit and a transcript that cannot be read.
    let nowMs = Date.parse('2026-08-02T00:00:00.000Z');
    let evidence: TurnEvidence = readEvidence([usageEvent('claude-opus-5', 1_000, 500)]);
    const test = harness([candidate({ id: 's1' })], async () => evidence, {
      clock: { now: () => new Date(nowMs).toISOString() },
    });
    await test.service.ingest();
    const proven = test.store.saved.get('s1')!;
    should(proven.raw.tokens).equal(1_500);
    const [rate] = RATES as [AnalyticsPricingRate];
    test.setPricing([{ ...rate, pricingKey: 'operator:claude-opus-5:edited', rates: { ...rate.rates, input: 1 } }]);
    evidence = undefined;

    // Act
    const refused = await test.service.ingest();
    nowMs += 60_000;
    const waiting = await test.service.ingest();
    nowMs += REFUSAL_RETRY_MS;
    const again = await test.service.ingest();

    // Assert: the proven row is exactly as it was, said out loud, and the wait stands (not read on every pass).
    should(test.store.saved.get('s1')?.raw).deepEqual(proven.raw);
    should(test.store.saved.get('s1')?.usageRefusal).be.null();
    should(refused.ingested).equal(0);
    should(refused.usageRefused).equal(0);
    should(refused.keptProven).equal(1);
    // The answer says so: the row is flagged, and the asked period counts it (a different count from the P9 old-rules one).
    const flagged = test.service.read();
    should(flagged.rows[0]?.keepsOldPrice).equal(true);
    should(
      queryAnalyticsRecords(flagged.rows, '{}', { index: flagged.status, now: flagged.now }).scope.keepsOldPrice,
    ).equal(1);
    should(waiting.deferred).equal(1);
    should(waiting.keptProven).equal(0);
    should(again.keptProven).equal(1);
    should(test.reads).deepEqual(['s1', 's1', 's1']);
  });

  it("should keep a PROVEN row's dollars when a price edit takes its model off the list, and price it again when the model returns", async () => {
    // A model that leaves the price list must not turn what was priced into "no price": the dollars were true when counted.
    let nowMs = Date.parse('2026-08-02T00:00:00.000Z');
    const test = harness(
      [candidate({ id: 's1' })],
      async () => readEvidence([usageEvent('claude-opus-5', 1_000, 500)]),
      {
        clock: { now: () => new Date(nowMs).toISOString() },
      },
    );
    await test.service.ingest();
    const proven = test.store.saved.get('s1')!;
    should(proven.raw.equivalentApiCostUsdMicros).be.a.Number();
    const [rate] = RATES as [AnalyticsPricingRate];
    test.setPricing([]);

    const lost = await test.service.ingest();

    should(lost.keptProven).equal(1);
    should(test.store.saved.get('s1')?.raw).deepEqual(proven.raw);
    should(test.service.read().rows[0]?.keepsOldPrice).equal(true);

    test.setPricing([rate]);
    nowMs += REFUSAL_RETRY_MS;
    const back = await test.service.ingest();

    should(back.keptProven).equal(0);
    should(test.service.read().rows[0]?.keepsOldPrice).be.undefined();
    should(test.store.saved.get('s1')?.raw.equivalentApiCostUsdMicros).equal(proven.raw.equivalentApiCostUsdMicros);
  });

  it('should count a kept proven row again, at the edited price, when its transcript comes back', async () => {
    // Arrange: as above, the transcript gone for one pass.
    let nowMs = Date.parse('2026-08-02T00:00:00.000Z');
    let evidence: TurnEvidence = readEvidence([usageEvent('claude-opus-5', 1_000, 500)]);
    const test = harness([candidate({ id: 's1' })], async () => evidence, {
      clock: { now: () => new Date(nowMs).toISOString() },
    });
    await test.service.ingest();
    const proven = test.store.saved.get('s1')!;
    const [rate] = RATES as [AnalyticsPricingRate];
    test.setPricing([
      { ...rate, pricingKey: 'operator:claude-opus-5:edited', rates: { ...rate.rates, input: 1_000_000 } },
    ]);
    evidence = undefined;
    await test.service.ingest();
    should(test.store.saved.get('s1')?.raw.equivalentApiCostUsdMicros).equal(proven.raw.equivalentApiCostUsdMicros);

    // Act: the transcript is readable again after the wait.
    evidence = readEvidence([usageEvent('claude-opus-5', 1_000, 500)]);
    nowMs += REFUSAL_RETRY_MS;
    const folded = await test.service.ingest();

    // Assert: replaced, by the new signature and the edited price.
    should(folded.ingested).equal(1);
    should(folded.keptProven).equal(0);
    should(test.store.saved.get('s1')?.raw.tokens).equal(1_500);
    should(test.store.saved.get('s1')?.raw.equivalentApiCostUsdMicros).not.equal(proven.raw.equivalentApiCostUsdMicros);
    should(test.store.saved.get('s1')?.signature).not.equal(proven.signature);
    // Counted again: nothing is kept any more, so the line goes to zero.
    should(test.service.read().rows[0]?.keepsOldPrice).be.undefined();
  });

  it('should forget that a row keeps its old price once the price goes back and the row is no longer stale', async () => {
    // Arrange: a proven row, a price edit, and a transcript that cannot be read: the row keeps its old figures and says so.
    let nowMs = Date.parse('2026-08-02T00:00:00.000Z');
    let evidence: TurnEvidence = readEvidence([usageEvent('claude-opus-5', 1_000, 500)]);
    const test = harness([candidate({ id: 's1' })], async () => evidence, {
      clock: { now: () => new Date(nowMs).toISOString() },
    });
    await test.service.ingest();
    const [rate] = RATES as [AnalyticsPricingRate];
    test.setPricing([
      { ...rate, pricingKey: 'operator:claude-opus-5:edited', rates: { ...rate.rates, input: 1_000_000 } },
    ]);
    evidence = undefined;
    await test.service.ingest();
    should(test.service.read().rows[0]?.keepsOldPrice).equal(true);

    // Act: the price goes back, so the stored row's signature is the current one again and nothing is read.
    test.setPricing(RATES);
    nowMs += REFUSAL_RETRY_MS;
    await test.service.ingest();

    // Assert: nothing is kept any more.
    should(test.service.read().rows[0]?.keepsOldPrice).be.undefined();
  });

  it('should read a floor made at a record that was not whole again after a wait, and stop once a read ends whole', async () => {
    // Arrange: a fold that says "read it again" (the last line may arrive a moment later).
    let pausing = true;
    let reads = 0;
    let nowMs = Date.parse('2026-08-02T00:00:00.000Z');
    const test = harness(
      [candidate({ id: 's1' })],
      async () => readEvidence([usageEvent('claude-opus-5', 1_000, 500)]),
      {
        clock: { now: () => new Date(nowMs).toISOString() },
        folds: {
          foldFor: async (_id, aliasGroups) => {
            reads += 1;
            const fold = foldAnalyticsTurns(readEvidence([usageEvent('claude-opus-5', 1_000, 500)]), aliasGroups);
            return pausing && fold.usage.kind === 'usage'
              ? { ...fold, usage: { ...fold.usage, again: true as const } }
              : fold;
          },
        },
      },
    );
    const quarterHour = 15 * 60_000;

    // Act and assert, read by read: the floor is stored and read once; a second before the wait ends reads nothing; the next one
    // after it reads again (still paused); the next after another wait reads a whole one; and then nothing is read any more.
    should((await test.service.ingest()).ingested).equal(1);
    should(test.store.saved.get('s1')?.raw.tokens).equal(1_500);
    should(reads).equal(1);
    nowMs += quarterHour - 1_000;
    await test.service.ingest();
    should(reads).equal(1);
    nowMs += 2_000;
    await test.service.ingest();
    should(reads).equal(2);
    pausing = false;
    nowMs += quarterHour + 1_000;
    await test.service.ingest();
    should(reads).equal(3);
    nowMs += quarterHour + 1_000;
    await test.service.ingest();
    should(reads).equal(3);
    nowMs += quarterHour + 1_000;
    await test.service.ingest();
    should(reads).equal(3);
    should(test.store.saved.get('s1')?.raw.tokens).equal(1_500);
  });

  for (const wholeTokens of [true, false])
    it(`should read a floor ${wholeTokens ? 'whose tokens are all there' : 'that may lack tokens'} once, and say which it is`, async () => {
      let reads = 0;
      const test = harness(
        [candidate({ id: 's1' })],
        async () => readEvidence([usageEvent('claude-opus-5', 1_000, 500)]),
        {
          folds: {
            foldFor: async (_id, aliasGroups) => {
              reads += 1;
              const fold = foldAnalyticsTurns(readEvidence([usageEvent('claude-opus-5', 1_000, 500)]), aliasGroups);
              if (fold.usage.kind !== 'usage') throw new Error('expected usage');
              const mark = wholeTokens ? { wholeTokens: true as const } : {};
              return { ...fold, usage: { ...fold.usage, floor: true as const, ...mark } };
            },
          },
        },
      );
      await test.service.ingest();
      const [row] = test.service.read().rows;
      should([row?.atLeast, row?.lacksTokens]).eql([true, wholeTokens ? undefined : true]);
      // The same pass again: the stamp is no reason to read a transcript twice.
      should((await test.service.ingest()).unchanged).equal(1);
      should(reads).equal(1);
      // The most it can have cost is made of the prices of the last pass (1,000 input at 15, 500 output at 75 USD per million).
      should(row === undefined ? null : test.service.highestCostOf(row)).equal(52_500);
    });

  it('should say nothing about the most a ferret can have cost before the prices were read', async () => {
    const test = harness([candidate({ id: 's1' })], async () =>
      readEvidence([usageEvent('claude-opus-5', 1_000, 500)]),
    );
    should(test.service.highestCostOf(storedSession().raw)).be.null();
  });

  for (const catalog of ['unchanged', 'changed', 'missing'] as const) {
    // A carried row's old dollars were the price of its day (an edit must not rewrite last month). With the dollars and the tokens of ONE
    // reading (Context's fold prices every request at today's catalog in the same read), a re-fold that succeeds replaces both: keeping the
    // old receipt beside new tokens was a mixed row ($0.04 right, $1.00 shown, the mark lost). A re-fold that is REFUSED still keeps the old row.
    it(`should ${catalog === 'missing' ? 'keep' : 'replace'} a carried row's tokens AND dollars together when the re-fold succeeds, with a ${catalog} catalog`, async () => {
      const test = harness([candidate({ id: 'historical', harness: 'claude-code' })], async () =>
        readEvidence([{ ...usageEvent('claude-opus-5', 1_000, 500), cacheReadTokens: 400 }]),
      );
      await test.service.ingest();
      const seeded = test.store.saved.get('historical')!;
      if (seeded.pricing?.kind !== 'priced') throw new Error('expected priced fixture');
      // Schema 4 charged (1,000 - 400) input, 400 cache reads and 500 output: 47,100, not 53,100.
      const original = {
        ...seeded,
        raw: { ...seeded.raw, tokens: 1500, equivalentApiCostUsdMicros: 47_100 },
        pricing: { ...seeded.pricing, equivalentApiCostUsdMicros: 47_100 },
      };
      const carried = { ...original, signature: `${CARRIED_SIGNATURE_PREFIX}${original.signature}` };
      test.store.saved.set('historical', carried);
      test.setPricing(
        catalog === 'missing'
          ? []
          : catalog === 'unchanged'
            ? RATES
            : RATES.map(rate => ({ ...rate, rates: { ...rate.rates, input: 30_000_000 } })),
      );

      const result = await test.service.ingest();
      const refreshed = test.store.saved.get('historical')!;
      if (catalog === 'missing') {
        // A stored cost is never replaced by nothing because a price is missing: the row stays whole and is read again another day.
        should(result).match({ ingested: 0, keptProven: 1 });
        should(refreshed).deepEqual(carried);
        return;
      }
      should(result.ingested).equal(1);
      should(refreshed.raw.inputTokens).equal(1000);
      should(refreshed.raw.tokens).equal(1900);
      // 1,000 input at 15 (or 30) + 400 cache reads at 1.5 + 500 output at 75 USD per million: the price of THIS reading.
      should(refreshed.raw.equivalentApiCostUsdMicros).equal({ unchanged: 53_100, changed: 68_100 }[catalog]);
      should(refreshed.pricing).not.deepEqual(original.pricing);
      should(refreshed.signature.startsWith(CARRIED_SIGNATURE_PREFIX)).be.false();
      should(test.store.fullReads).equal(0);
    });
  }

  it('should fill a carried unknown price when the re-fold finds a rate', async () => {
    const test = harness([candidate({ id: 'unpriced' })], async () =>
      readEvidence([usageEvent('claude-opus-5', 1000, 500)]),
    );
    test.setPricing([]);
    await test.service.ingest();
    const original = test.store.saved.get('unpriced')!;
    test.store.saved.set('unpriced', { ...original, signature: `${CARRIED_SIGNATURE_PREFIX}${original.signature}` });
    test.setPricing(RATES);
    await test.service.ingest();
    should(test.store.saved.get('unpriced')?.raw.equivalentApiCostUsdMicros).equal(52_500);
  });
});

describe('a proven row is never replaced by a smaller read of the same session', () => {
  it('should keep the row whole when its transcript was cut and a price edit sent it to be read again', async () => {
    let events = [usageEvent('claude-opus-5', 1_000, 500), usageEvent('claude-opus-5', 1_000, 500)];
    const test = harness([candidate({ id: 'cut', harness: 'claude-code' })], async () => readEvidence(events));
    await test.service.ingest();
    const before = test.store.saved.get('cut')!;
    should(before.raw.tokens).equal(3_000);
    events = [events[0]!];
    test.setPricing(RATES.map(rate => ({ ...rate, rates: { ...rate.rates, input: 30_000_000 } })));
    await test.service.ingest();
    should(test.store.saved.get('cut')).deepEqual(before);
    // Not read again on the next pass: the wait of a kept row is the refusals' wait.
    const reads = test.store.fullReads;
    await test.service.ingest();
    should(test.store.saved.get('cut')).deepEqual(before);
    should(test.store.fullReads).equal(reads);
  });

  it('should say "at least" when the row is kept because the re-read was refused and the session ended LATER than the row says', async () => {
    const nowMs = Date.parse('2026-08-02T00:00:00.000Z');
    let evidence: TurnEvidence | undefined = readEvidence([usageEvent('claude-opus-5', 1_000, 500)]);
    const test = harness([candidate({ id: 's1' })], async () => evidence!, {
      clock: { now: () => new Date(nowMs).toISOString() },
    });
    await test.service.ingest();
    const proven = test.store.saved.get('s1')!;
    should(test.service.read().rows[0]?.atLeast).be.undefined();
    // The session ran on (its end time moved) and a price edit sent it to be read again; the transcript is gone by then.
    test.setCandidates([candidate({ id: 's1', finishedAt: '2026-08-01T05:00:00.000Z' })]);
    const [rate] = RATES as [AnalyticsPricingRate];
    test.setPricing([{ ...rate, pricingKey: 'operator:claude-opus-5:edited', rates: { ...rate.rates, input: 1 } }]);
    evidence = undefined;
    await test.service.ingest();
    should(test.store.saved.get('s1')?.raw).deepEqual(proven.raw);
    const read = test.service.read().rows[0];
    should(read?.keepsOldPrice).equal(true);
    // What was spent after the stored end time is not in the row: it says so.
    should(read?.atLeast).equal(true);
    // What it spent since is in no token the row holds: nobody can say the most it cost.
    should(read?.lacksTokens).equal(true);
  });
});
