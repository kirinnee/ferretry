/**
 * The Context analysis over the REAL Usage daemon half: the route, the analyzer and the kernel's own state folder that keeps a
 * ferret's fold between requests. Conversation is a fake whose transcript is one invented page of events; what the test
 * asks is that the second answer RESUMES from where the first stopped (the fold came back from disk) and that nothing in
 * the answer is a transcript's text.
 */
import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { ContextEventPage, ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { ok } from '@ferretry/std';
import { type ContextAnalysis, UsagePort } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';
import { call, message, result, turn, usage as usageEvent } from '../support/context-fixtures.ts';

const PAGE: ContextEventPage = {
  v: 1,
  file: 'file-1',
  from: 0,
  end: 4_000,
  size: 4_000,
  events: [
    turn(1, 'started'),
    message(1, 'user', 800),
    call(2, 'c1', 'Read', '/work/app/handlers.ts'),
    result(3, 'c1', 12_000),
    usageEvent(4),
    turn(5, 'completed'),
  ],
};

async function boot() {
  const asked: ContextEventsOptions[] = [];
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('lead'), state: 'working', login: 'work' });
  const conversation = {
    ...fakeConversation(),
    events: async (_ferret: string, options?: ContextEventsOptions) => {
      asked.push(options ?? {});
      // Read on from the end of the page already given: nothing more was written.
      return ok(options?.from === undefined || options.from === 0 ? PAGE : { ...PAGE, from: options.from, events: [] });
    },
  };
  const h = await testHost({
    plugins: [usage],
    clock: fixedClock('2026-12-20T09:30:00.000Z'),
    fakes: { ferrets, conversation, logins: fakeLogins([sampleLogin('work')]), vault: new FakeVault() },
  });
  return { h, asked };
}

describe('GET /v1/ferrets/:ferretId/context over the real index', () => {
  test('answers a ferret’s numbers, estimated sizes marked, and carries no transcript text', async () => {
    const { h } = await boot();
    const answer = await h.request('GET', '/v1/ferrets/lead/context', { query: { scope: 'self' } });
    expect(answer.status).toBe(200);
    const body = answer.json<ContextAnalysis>();
    expect(body).toMatchObject({ v: 1, scope: 'self', ferret: 'lead', partial: null });
    expect(body.kpis).toMatchObject({ ferrets: 1, turns: 1, calls: 1 });
    expect(body.tools[0]).toMatchObject({ tool: 'Read', calls: 1, returned: { tokens: 3_000, estimated: true } });
    expect(body.estimatedFields).toContain('tools[].returned');
    expect(JSON.stringify(body)).not.toContain('handlers.ts ~');
    await h.stop();
  });

  test('keeps the fold in its state folder, so the next answer reads on from the end of the last', async () => {
    const { h, asked } = await boot();
    await h.request('GET', '/v1/ferrets/lead/context', { query: { scope: 'self' } });
    expect(asked[0]).toMatchObject({ from: 0 });
    await h.request('GET', '/v1/ferrets/lead/context', { query: { scope: 'self' } });
    expect(asked.at(-1)).toMatchObject({ from: 4_000, file: 'file-1' });
    await h.request('GET', '/v1/ferrets/lead/context', { query: { scope: 'self', fresh: '1' } });
    expect(asked.at(-1)).toMatchObject({ from: 0 });
    await h.stop();
  });

  test('gives Packs the very cost the view shows for the ferret, and nothing for a ferret with no transcript', async () => {
    const { h } = await boot();
    const view = (
      await h.request('GET', '/v1/ferrets/lead/context', { query: { scope: 'self' } })
    ).json<ContextAnalysis>();
    const live = await h.provided(UsagePort).liveCost('lead');
    expect(live).toEqual(view.kpis.cost);
    expect(live).toMatchObject({ unpricedCalls: 1 });
    expect(live?.why).toEqual(expect.any(String));
    expect(await h.provided(UsagePort).liveCost('ghost')).toBeUndefined();
    await h.stop();
  });

  test('refuses a scope it does not know, in a sentence', async () => {
    const { h } = await boot();
    const answer = await h.request('GET', '/v1/ferrets/lead/context', { query: { scope: 'galaxy' } });
    expect(answer.status).toBe(400);
    await h.stop();
  });
});
