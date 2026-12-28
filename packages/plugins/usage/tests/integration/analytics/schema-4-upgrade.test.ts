import { Database } from 'bun:sqlite';
import { afterEach, describe, it } from 'bun:test';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import should from 'should';
import type { TurnUsage } from '@ferretry/core-ferrets/contract';
import type { SqliteHandle } from '@ferretry/kernel/contract';
import { state } from '@ferretry/kernel/host';
import { INSIGHTS_STATE } from '../../../contract/state.ts';
import manifest from '../../../manifest.ts';
import { instantFromEpochMs } from '@ferretry/std';
import { CARRIED_SIGNATURE_PREFIX } from '../../../daemon/lib/analytics/store.ts';
import { openAnalyticsIndexStore } from '../../../daemon/adapters/analytics/sqlite-analytics-store.ts';
import { COLUMNS } from '../../../daemon/adapters/analytics/sqlite-analytics-statements.ts';
import { AnalyticsIngestionService, type AnalyticsIngestCandidate } from '../../../daemon/lib/analytics/ingestion.ts';
import type { AnalyticsPricingRate } from '../../../daemon/lib/analytics/pricing.ts';
import { foldAnalyticsTurns, type TurnEvidence } from '../../../daemon/lib/analytics/turn-fold.ts';

/**
 * W-09 upgrade: the `purpose` column is ADDITIVE. An analytics index written before it existed keeps every
 * row — tokens, price snapshot — and reads them as Unlabelled, even when no transcript can be folded again.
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

const CANDIDATE: AnalyticsIngestCandidate = {
  id: 'before-the-field',
  agent: 'claude',
  selectedModel: 'claude-opus-5[1m]',
  contextWindow: null,
  harness: 'claude-code',
  mode: 'auto',
  label: null,
  cwd: '/work',
  parent: null,
  createdAt: '2026-08-01T00:00:00.000Z',
  startedAt: '2026-08-01T00:00:00.000Z',
  finishedAt: '2026-08-01T01:00:00.000Z',
  status: 'completed',
  firstOutputAt: null,
  turns: 1,
  contextEndPercent: 40,
};

// 1,000 input + 500 output tokens of claude-opus-5: 1,000 x 15 + 500 x 75 = 52,500 USD micros.
const SPEND: readonly TurnUsage[] = [
  {
    turn: 1,
    at: instantFromEpochMs(Date.parse('2026-08-01T00:30:00.000Z')),
    model: 'claude-opus-5',
    inputTokens: 1_000,
    outputTokens: 500,
  },
];

const directories = new Set<string>();
const databases = new Set<Database>();

function handleOver(database: Database): SqliteHandle {
  return {
    query: <Row>(sql: string, params: readonly unknown[] = []) =>
      database.query(sql).all(...(params as never[])) as Row[],
    run: (sql, params = []) => ({ changes: database.query(sql).run(...(params as never[])).changes }),
    transaction: fn => database.transaction(fn)(),
    close: () => database.close(),
  };
}

function openDatabase(file: string): Database {
  const database = new Database(file, { create: true, strict: true });
  databases.add(database);
  return database;
}

function ingestionOver(database: Database, evidence: TurnEvidence, catalog: readonly AnalyticsPricingRate[] = RATES) {
  const opened = openAnalyticsIndexStore(handleOver(database));
  const service = new AnalyticsIngestionService({
    candidates: { listCandidates: async () => [CANDIDATE] },
    folds: { foldFor: async (_id, aliasGroups) => foldAnalyticsTurns(evidence, aliasGroups) },
    store: opened.store,
    pricing: async () => catalog,
    clock: { now: () => '2026-08-02T00:00:00.000Z' },
    concurrency: 1,
    rebuildRequired: opened.rebuildRequired,
  });
  return { ...opened, service };
}

afterEach(async () => {
  for (const database of databases) database.close();
  databases.clear();
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
  directories.clear();
});

/**
 * The 4 -> 5 upgrade: `inputTokens` changed MEANING, so every stored row must be folded again — but a row is
 * evidence of what a session cost, and a transcript that is gone must not turn it into nothing.
 */

/** Rewrites a freshly ingested index into what a schema-4 daemon left: the marker, and a signature this build did not write. */
function ageToSchema4(database: Database, row: { input?: number; tokens?: number }): void {
  database.exec(`UPDATE analytics_sessions SET signature = 'schema-4-signature'`);
  if (row.input !== undefined) database.exec(`UPDATE analytics_sessions SET input_tokens = ${String(row.input)}`);
  if (row.tokens !== undefined) database.exec(`UPDATE analytics_sessions SET tokens = ${String(row.tokens)}`);
  database.exec('DROP TABLE IF EXISTS analytics_metadata');
  database.exec('PRAGMA user_version = 4');
}

async function seedSchema4(evidence: TurnEvidence, row: { input?: number; tokens?: number } = {}): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'ferretry-analytics-schema-4-'));
  directories.add(home);
  const file = join(home, 'analytics.sqlite');
  const seeding = openDatabase(file);
  await ingestionOver(seeding, evidence).service.ingest();
  ageToSchema4(seeding, row);
  seeding.close();
  return file;
}

describe('the analytics index a schema-4 daemon left behind', () => {
  it('should preserve real schema-4 history through kernel.state.sqlite and two daemon starts', async () => {
    const source = await seedSchema4([{ ...SPEND[0]!, cacheReadTokens: 900 }]);
    const old = openDatabase(source);
    old.exec("UPDATE analytics_sessions SET harness = 'codex', input_tokens = 1200, output_tokens = 50, tokens = 1250");
    old.close();
    const home = await mkdtemp(join(tmpdir(), 'fy-usage-state-upgrade-'));
    directories.add(home);
    const file = join(home, 'state', 'usage', INSIGHTS_STATE.path);
    await mkdir(dirname(file), { recursive: true });
    await rename(source, file);

    for (let start = 0; start < 2; start += 1) {
      const port = state.createStatePort({
        home,
        pluginId: 'usage',
        files: manifest.data.state,
        fs: state.createNodeHostFs(),
      });
      const handle = port.sqlite(INSIGHTS_STATE);
      try {
        const opened = openAnalyticsIndexStore(handle);
        should(opened.rebuildRequired).be.false();
        const [row] = opened.store.rows();
        should(opened.store.rows()).have.length(1);
        should(row?.raw.inputTokens).equal(300);
        should(row?.raw.tokens).equal(1250);
        should(row?.raw.equivalentApiCostUsdMicros).equal(53_850);
        should(handle.query<{ user_version: number }>('PRAGMA user_version')[0]?.user_version).equal(
          INSIGHTS_STATE.format,
        );
      } finally {
        handle.close();
      }
    }
  });

  it('should keep a row with no cache counts, token total and cost included, when the transcript cannot be folded', async () => {
    // Arrange — 1,000 input + 500 output, no cache: the figures mean the same under both schemas.
    const file = await seedSchema4(SPEND);

    // Act — the historical harness is gone, so the re-fold can only refuse.
    const upgraded = ingestionOver(openDatabase(file), undefined);
    const summary = await upgraded.service.ingest();

    // Assert
    should(upgraded.rebuildRequired).be.false();
    should(summary.ingested).equal(0);
    const [row] = upgraded.store.rows();
    should(row?.raw.tokens).equal(1_500);
    should(row?.raw.inputTokens).equal(1_000);
    should(row?.raw.equivalentApiCostUsdMicros).equal(52_500);
    should(row?.usageRefusal).be.null();
  });

  it('should keep the cost and the cache counts but call the input and total unknown when the old meaning of input cannot be told', async () => {
    // Arrange — cache beside the input: a schema-4 input might have counted the cache or not.
    const file = await seedSchema4([{ ...SPEND[0]!, cacheReadTokens: 400 }], { input: 1_400, tokens: 1_900 });
    const ambiguous = openDatabase(file);
    ambiguous.exec("UPDATE analytics_sessions SET harness = 'unmeasured-harness'");
    ambiguous.close();

    // Act
    const upgraded = ingestionOver(openDatabase(file), undefined);
    await upgraded.service.ingest();

    // Assert
    const [row] = upgraded.store.rows();
    should(row?.raw.inputTokens).be.null();
    should(row?.raw.tokens).be.null();
    should(row?.raw.cachedInputTokens).equal(400);
    should(row?.raw.outputTokens).equal(500);
    should(row?.raw.equivalentApiCostUsdMicros).equal(53_100);
    should(row?.usageRefusal).be.null();
  });

  for (const [harness, input, total] of [
    ['codex', 300, 1_250],
    ['copilot', 300, 1_250],
    ['claude-code', 1_200, 2_150],
    ['opencode', 1_200, 2_150],
  ] as const) {
    it(`should preserve known schema-4 ${harness} counts and its historical price without a transcript`, async () => {
      const file = await seedSchema4([{ ...SPEND[0]!, cacheReadTokens: 900 }]);
      const old = openDatabase(file);
      old.exec(
        `UPDATE analytics_sessions SET harness = '${harness}', input_tokens = 1200, output_tokens = 50, tokens = 1250`,
      );
      const price = old
        .query<{ equivalent_api_cost_usd_micros: number }, []>(
          'SELECT equivalent_api_cost_usd_micros FROM analytics_sessions',
        )
        .get()!.equivalent_api_cost_usd_micros;
      old.close();

      const upgraded = ingestionOver(openDatabase(file), undefined);
      await upgraded.service.ingest();
      const [row] = upgraded.store.rows();
      should(row?.raw.inputTokens).equal(input);
      should(row?.raw.tokens).equal(total);
      should(row?.raw.cachedInputTokens).equal(900);
      should(row?.raw.outputTokens).equal(50);
      should(row?.raw.equivalentApiCostUsdMicros).equal(price);
      // Restarting cannot subtract the cache a second time.
      const again = ingestionOver(openDatabase(file), undefined);
      should(again.store.rows()[0]?.raw.inputTokens).equal(input);
      should(again.store.rows()[0]?.raw.tokens).equal(total);
    });
  }

  it('should convert every row across bounded migration pages', async () => {
    const file = await seedSchema4([{ ...SPEND[0]!, cacheReadTokens: 900 }]);
    const old = openDatabase(file);
    old.exec("UPDATE analytics_sessions SET harness = 'codex', input_tokens = 1200, output_tokens = 50, tokens = 1250");
    const columns = COLUMNS.join(', ');
    const selected = COLUMNS.map(column => (column === 'id' ? "'copy-' || n" : column)).join(', ');
    old.exec(`WITH RECURSIVE copies(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM copies WHERE n < 260)
      INSERT INTO analytics_sessions (${columns}) SELECT ${selected} FROM analytics_sessions, copies`);
    old.close();

    const upgraded = ingestionOver(openDatabase(file), undefined);
    const rows = upgraded.store.rows();
    should(rows).have.length(261);
    should(rows.every(row => row.raw.inputTokens === 300 && row.raw.tokens === 1250)).be.true();
  });

  it('should replace the carried row by the fresh fold once the transcript can be read', async () => {
    // Arrange
    const file = await seedSchema4([{ ...SPEND[0]!, cacheReadTokens: 400 }], { input: 1_400, tokens: 1_900 });

    // Act — this time the transcript folds, under the one meaning (input uncached).
    const upgraded = ingestionOver(openDatabase(file), [{ ...SPEND[0]!, cacheReadTokens: 400 }]);
    const summary = await upgraded.service.ingest();

    // Assert
    should(summary.ingested).equal(1);
    const [row] = upgraded.store.rows();
    should(row?.raw.inputTokens).equal(1_000);
    should(row?.raw.cachedInputTokens).equal(400);
    should(row?.raw.tokens).equal(1_900);
    should(row?.signature).not.equal('schema-4-signature');
    // Once re-folded, a second pass has nothing to read.
    should((await upgraded.service.ingest()).unchanged).equal(1);
  });

  for (const available of [true, false]) {
    it(`should ${available ? 'replace' : 'keep'} a carried Claude Code row whole, tokens and dollars of one reading, with rates ${available ? 'present' : 'missing'}`, async () => {
      const evidence = [{ ...SPEND[0]!, cacheReadTokens: 400 }];
      const file = await seedSchema4(evidence, { input: 1000, tokens: 1500 });
      const old = openDatabase(file);
      old.exec('UPDATE analytics_sessions SET equivalent_api_cost_usd_micros = 47100');
      const before = openAnalyticsIndexStore(handleOver(old)).store.rows()[0]!;
      old.close();

      const upgraded = ingestionOver(openDatabase(file), evidence, available ? RATES : []);
      const pass = await upgraded.service.ingest();
      const [row] = upgraded.store.rows();
      if (!available) {
        // With no price list the new reading has no dollars: what the row says stands nowhere else, so the row stays whole, never the
        // carried dollars beside new tokens, and is marked until a price sends it to be read again.
        should(pass).match({ ingested: 0, keptProven: 1 });
        should(row).deepEqual(before);
        should(upgraded.service.read().rows[0]).match({ countedOldWay: true, keepsOldPrice: true });
        return;
      }
      should(pass.ingested).equal(1);
      should(row?.raw.inputTokens).equal(1000);
      should(row?.raw.tokens).equal(1900);
      // A re-read that succeeds is one reading: its tokens AND its dollars, never the carried dollars beside new tokens.
      should(row?.raw.equivalentApiCostUsdMicros).not.equal(47100);
      should(row?.pricing).not.deepEqual(before.pricing);
      should(row?.signature.startsWith(CARRIED_SIGNATURE_PREFIX)).be.false();
    });
  }

  it('should still drop an index of any other version it does not recognise', async () => {
    // Arrange
    const file = await seedSchema4(SPEND);
    const database = openDatabase(file);
    database.exec('PRAGMA user_version = 3');
    database.close();

    // Act
    const reopened = ingestionOver(openDatabase(file), undefined);

    // Assert
    should(reopened.rebuildRequired).be.true();
    should(reopened.store.rows()).have.length(0);
  });

  it('should carry a schema-4 index that predates the purpose column, and carry it once only', async () => {
    // Arrange
    const file = await seedSchema4(SPEND);
    const old = openDatabase(file);
    old.exec('ALTER TABLE analytics_sessions DROP COLUMN purpose');
    old.close();

    // Act — opened twice, as after a restart that did not finish its first pass.
    const first = ingestionOver(openDatabase(file), undefined);
    const signature = first.store.rows()[0]?.signature;
    const again = ingestionOver(openDatabase(file), undefined);

    // Assert
    should(first.rebuildRequired).be.false();
    should(signature?.startsWith(CARRIED_SIGNATURE_PREFIX)).be.true();
    should(again.store.rows()[0]?.signature).equal(signature);
    should(again.store.rows()[0]?.raw.tokens).equal(1_500);
  });

  it("should not carry a schema-4 file whose columns are not this build's", async () => {
    // Arrange
    const file = await seedSchema4(SPEND);
    const odd = openDatabase(file);
    odd.exec('ALTER TABLE analytics_sessions ADD COLUMN surprise TEXT');
    odd.close();

    // Act
    const reopened = ingestionOver(openDatabase(file), undefined);

    // Assert
    should(reopened.rebuildRequired).be.true();
    should(reopened.store.rows()).have.length(0);
  });
});
