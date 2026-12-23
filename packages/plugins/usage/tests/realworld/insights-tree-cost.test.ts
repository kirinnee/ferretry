/**
 * What the tree costs one Insights read: 60 running ferrets and 3,000 ended rows in 30 packs of a lead and 99 helpers, read through the real route.
 * The same file runs on the build before (`tree` is never filled) and on this one: the median of the reads is printed, so the two
 * can be set side by side. The only assertion is a ceiling a read must never reach, not a promise about the machine it runs on.
 */
import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { ContextEventPage } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { ok } from '@ferretry/std';
import usage from '../../daemon/index.ts';
import { message, turn, usage as usageEvent } from '../support/context-fixtures.ts';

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

describe('the cost of tree in one Insights read', () => {
  test('reads 60 running ferrets and 3,000 ended rows in 30 packs of a lead and 99 helpers, three kinds of question, inside a ceiling, and prints the medians', async () => {
    const ferrets = new FakeFerrets();
    for (let n = 0; n < 3_000; n += 1)
      ferrets.add({
        id: ferretId(`end-${String(n)}`),
        state: 'stopped',
        login: 'work',
        ...(n % 100 === 0 ? {} : { parent: ferretId(`end-${String(n - (n % 100))}`) }),
      });
    for (let n = 0; n < 60; n += 1) ferrets.add({ id: ferretId(`run-${String(n)}`), state: 'working', login: 'work' });
    const conversation = {
      ...fakeConversation(),
      events: async (_ferret: string, options?: { from?: number }) =>
        ok(options?.from === undefined || options.from === 0 ? PAGE : { ...PAGE, from: options.from, events: [] }),
    };
    const h = await testHost({
      plugins: [usage],
      gate: new StandInAdmission(() => ownerStanding()),
      fakes: {
        gate: new FakeGate(),
        ferrets,
        conversation,
        logins: fakeLogins([sampleLogin('work')]),
        vault: new FakeVault(),
      },
    });
    await h.runJob('usage-ingest');
    const read = async (q: string, running: boolean): Promise<number> => {
      const started = performance.now();
      const answer = await h.request('GET', '/v1/usage/insights', {
        query: { q, ...(running ? { running: 'true' } : {}) },
      });
      expect(answer.status).toBe(200);
      return performance.now() - started;
    };
    // The three kinds of question, each with the running ferrets joined and without.
    const KINDS = [
      ['sum, no tree', 'sum(tokens)'],
      ['sum by (tree)', 'sum(tokens) by (tree)'],
      ['raw rows', 'tokens'],
    ] as const;
    for (const running of [true, false])
      for (const [name, q] of KINDS) {
        await read(q, running);
        const times: number[] = [];
        for (let n = 0; n < 7; n += 1) times.push(await read(q, running));
        const median = [...times].sort((x, y) => x - y)[3] ?? Number.NaN;
        console.log(
          `INSIGHTS READ ${name}${running ? ' + running' : ''}, 60 running and 3000 ended rows: median ${median.toFixed(0)} ms of ${times.map(x => x.toFixed(0)).join(', ')}`,
        );
        expect(median).toBeLessThan(5_000);
      }
    await h.stop();
  }, 300_000);
});
