/**
 * The live cost route over the REAL Usage daemon half: the same fold as the Context view, read behind an answer that never
 * waits, then summed by window, lead, login and model. Conversation is a fake whose transcript is one invented page.
 */
import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { ContextEventPage } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { err, ok } from '@ferretry/std';
import { type ContextAnalysis, type LiveCost, LiveCostSchema } from '../../contract/index.ts';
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

async function boot() {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('lead'), state: 'working', login: 'work' });
  ferrets.add({ id: ferretId('helper'), state: 'working', login: 'work', parent: ferretId('lead') });
  const conversation = {
    ...fakeConversation(),
    events: async (ferret: string, options?: { from?: number }) =>
      ferret === 'ghost'
        ? err({ code: 'not_found', message: 'no transcript' })
        : ok(options?.from === undefined || options.from === 0 ? PAGE : { ...PAGE, from: options.from, events: [] }),
  };
  return await testHost({
    plugins: [usage],
    clock: fixedClock('2026-12-20T09:30:00.000Z'),
    fakes: { ferrets, conversation, logins: fakeLogins([sampleLogin('work')]), vault: new FakeVault() },
  });
}

const read = async (h: Awaited<ReturnType<typeof boot>>, query: Record<string, string> = {}): Promise<LiveCost> =>
  LiveCostSchema.parse((await h.request('GET', '/v1/usage/cost', { query })).json());

describe('GET /v1/usage/cost over the real index', () => {
  test('names a session not read yet, then sums it into the windows once the background reader has read it', async () => {
    // Arrange
    const h = await boot();

    // Act
    const first = await read(h);
    let later = first;
    for (let tries = 0; tries < 200 && later.coverage.pending > 0; tries += 1) {
      await new Promise(resolve => setTimeout(resolve, 10));
      later = await read(h);
    }

    // Assert
    expect(first.coverage.pending).toBe(2);
    expect(first.coverage.why).toContain('not in these totals');
    expect(later.coverage).toMatchObject({ sessions: 2, read: 2, pending: 0 });
    expect(later.windows['1h'].calls).toBe(2);
    expect(later.leads).toMatchObject([{ id: 'lead', sessions: 2 }]);
    expect(later.logins).toMatchObject([{ id: 'work', sessions: 2 }]);
    expect(later.estimate).toBe(true);
    await h.stop();
  });

  test('is the very number the Context view shows for the whole run', async () => {
    // Arrange
    const h = await boot();
    let cost = await read(h, { under: 'lead' });
    for (let tries = 0; tries < 200 && cost.coverage.pending > 0; tries += 1) {
      await new Promise(resolve => setTimeout(resolve, 10));
      cost = await read(h, { under: 'lead' });
    }

    // Act
    const view = (
      await h.request('GET', '/v1/ferrets/lead/context', { query: { scope: 'self' } })
    ).json<ContextAnalysis>();

    // Assert
    expect(cost.sessions.find(row => String(row.id) === 'lead')?.total).toMatchObject({
      usdMicros: view.kpis.cost.usdMicros,
      unpricedCalls: view.kpis.cost.unpricedCalls,
    });
    await h.stop();
  });
});
