/**
 * What asking for the running ferrets costs one Insights answer: 60 ferrets running, 500 ended and indexed, every running
 * one's figures already in the cache. The same question is answered without and with `running=true`, over and over, and the
 * median time and the body size of each are said. The budget is the owner's: no more than 50 ms added, and no transcript read.
 */
import { expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { ContextEventPage } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { ok } from '@ferretry/std';
import { LiveCostSchema } from '../../../contract/index.ts';
import usage from '../../../daemon/index.ts';
import { message, turn, usage as usageEvent } from '../../support/context-fixtures.ts';

const PAGE: ContextEventPage = {
  v: 1,
  spendFromOffset: 0,
  file: 'file-1',
  checkpoint: 'prefix-1',
  from: 0,
  end: 4_000,
  size: 4_000,
  events: [turn(1, 'started'), message(1, 'user', 800), usageEvent(4, { messageId: 'm1' }), turn(5, 'completed')],
};

const RUNNING = 60;
const ENDED = 500;
const ROUNDS = 25;
const BUDGET_MS = 50;

const median = (values: readonly number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

test('asking for 60 running ferrets beside 500 ended ones adds under 50 ms to an answer and reads no transcript', async () => {
  // Arrange
  const ferrets = new FakeFerrets();
  for (let n = 0; n < RUNNING; n += 1)
    ferrets.add({ id: ferretId(`run-${String(n)}`), state: 'working', login: 'work' });
  for (let n = 0; n < ENDED; n += 1) ferrets.add({ id: ferretId(`end-${String(n)}`), state: 'stopped', login: 'work' });
  let transcripts = 0;
  const conversation = {
    ...fakeConversation(),
    events: async (_ferret: string, options?: { from?: number }) => {
      transcripts += 1;
      return ok(options?.from === undefined || options.from === 0 ? PAGE : { ...PAGE, from: options.from, events: [] });
    },
  };
  const h = await testHost({
    plugins: [usage],
    fakes: { ferrets, conversation, logins: fakeLogins([sampleLogin('work')]), vault: new FakeVault() },
  });
  for (let pass = 0; pass < 4; pass += 1) await h.runJob('usage-ingest');
  // The cache the running rows come from, filled the way the page's own cost read fills it.
  let cost = LiveCostSchema.parse((await h.request('GET', '/v1/usage/cost')).json());
  for (let tries = 0; tries < 2_000 && cost.coverage.pending > 0; tries += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
    cost = LiveCostSchema.parse((await h.request('GET', '/v1/usage/cost')).json());
  }
  const queries = ['sum(cost_usd) by (day)', 'sum(tokens) by (model, day)', 'cost_usd'];

  // Act
  const measured: Record<string, { plainMs: number; runningMs: number; plainBytes: number; runningBytes: number }> = {};
  const readsBefore = transcripts;
  for (const q of queries) {
    const time = async (running: boolean): Promise<{ ms: number; bytes: number; answer: unknown }> => {
      const started = performance.now();
      const answer = await h.request('GET', '/v1/usage/insights', {
        query: { q, ...(running ? { running: 'true' } : {}) },
      });
      const ms = performance.now() - started;
      return { ms, bytes: JSON.stringify(answer.json()).length, answer: answer.json() };
    };
    await time(false);
    await time(true);
    const plain: number[] = [];
    const withRunning: number[] = [];
    let plainBytes = 0;
    let runningBytes = 0;
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = await time(false);
      const b = await time(true);
      plain.push(a.ms);
      withRunning.push(b.ms);
      plainBytes = a.bytes;
      runningBytes = b.bytes;
    }
    measured[q] = { plainMs: median(plain), runningMs: median(withRunning), plainBytes, runningBytes };
  }
  const transcriptReads = transcripts - readsBefore;
  console.log(
    `insights-running-cost ${JSON.stringify({ running: RUNNING, ended: ENDED, rounds: ROUNDS, measured, transcriptReads })}`,
  );

  // Assert
  expect(transcriptReads).toBe(0);
  for (const q of queries) expect((measured[q]?.runningMs ?? 0) - (measured[q]?.plainMs ?? 0)).toBeLessThan(BUDGET_MS);
  await h.stop();
});
