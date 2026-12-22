import type { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { AnalyticsRawSession } from '../../contract/index.ts';
import { ended, rate, rows, setRates, turn, usageAt, version4 } from '../support/usage-host.ts';

/** `analytics.sqlite` as an older daemon left it: a row may be the only record of what a session cost. */

let stop: (() => Promise<void>) | undefined;
afterEach(async () => await stop?.());

const SPENT = [turn('2026-12-16T09:30:00.000Z', { cacheReadTokens: 900 })];

/** One stored session, then the file changed by `age`, then a daemon started on it. */
async function startOn(age: (file: Database) => void, transcript: 'gone' | 'there' = 'gone') {
  const { host, ferrets } = await usageAt();
  stop = async () => await host.stop();
  await setRates(host, rate());
  ended(ferrets, 'a', SPENT);
  await host.runJob('usage-ingest');
  const file = () => host.state('usage').databases.get('analytics.sqlite') as Database;
  age(file());
  if (transcript === 'gone') ferrets.forgetTurnUsage(ferretId('a'));
  const started = await host.restart();
  stop = async () => await started.stop();
  const row = async (): Promise<AnalyticsRawSession | undefined> => (await rows(started)).get('a');
  return { host: started, file, row };
}

describe('an index from version 4, whose input counts meant something else', () => {
  for (const [harness, inputTokens, tokens] of [
    ['codex', 300, 1_250],
    ['copilot', 300, 1_250],
    ['claude-code', 1_200, 2_150],
    ['opencode', 1_200, 2_150],
    ['nobody-knows', null, null],
  ] as const)
    test(`${harness}: the counts are corrected once, and the cost it was stored with stays`, async () => {
      const { host, row } = await startOn(file => version4(file, harness));
      const expected = {
        inputTokens,
        tokens,
        cachedInputTokens: 900,
        outputTokens: 50,
        equivalentApiCostUsdMicros: 23_850,
      };
      expect(await row()).toMatchObject(expected);
      const again = await host.restart();
      await again.runJob('usage-ingest');
      expect((await rows(again)).get('a')).toMatchObject(expected);
    });
});

test('an index from before `purpose` gains the column and keeps its rows', async () => {
  const { row } = await startOn(file => file.exec('ALTER TABLE analytics_sessions DROP COLUMN purpose'));
  expect(await row()).toMatchObject({ purpose: null, equivalentApiCostUsdMicros: 23_850 });
});

test('an index of another version or shape is dropped, and the next pass fills it again', async () => {
  for (const age of [
    (file: Database) => file.exec('UPDATE analytics_metadata SET schema_version = 3'),
    (file: Database) => file.exec('ALTER TABLE analytics_sessions ADD COLUMN surprise TEXT'),
    (file: Database) => file.exec('CREATE TABLE another (id TEXT)'),
  ]) {
    const { host, row } = await startOn(age, 'there');
    expect(await row()).toBeUndefined();
    await host.runJob('usage-ingest');
    expect(await row()).toMatchObject({ equivalentApiCostUsdMicros: 23_850 });
    await stop?.();
    stop = undefined;
  }
});

test('the table itself refuses a token count beside a refusal', async () => {
  const { file } = await startOn(() => undefined);
  expect(() => file().exec("UPDATE analytics_sessions SET usage_refusal = 'no_usage_evidence'")).toThrow();
});
