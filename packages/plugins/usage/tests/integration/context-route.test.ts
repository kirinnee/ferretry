/**
 * The Context analysis over the REAL Usage daemon half: the route, the analyzer and the kernel's own state folder that keeps a
 * ferret's fold between requests. Conversation is a fake whose transcript is one invented page of events; what the test
 * asks is that the second answer RESUMES from where the first stopped (the fold was kept in memory) and that nothing in
 * the answer is a transcript's text.
 */
import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { ContextEventPage, ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { err, ok } from '@ferretry/std';
import { type ContextAnalysis, UsagePort } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';
import { call, message, result, turn, usage as usageEvent } from '../support/context-fixtures.ts';

const PAGE: ContextEventPage = {
  v: 1,
  spendFromOffset: 0,
  file: 'file-1',
  checkpoint: 'prefix-1',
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
      if (_ferret !== 'lead') return err({ code: 'not_found', message: 'no transcript' });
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

  test('keeps the fold in memory, so the next answer reads on from the end of the last', async () => {
    const { h, asked } = await boot();
    await h.request('GET', '/v1/ferrets/lead/context', { query: { scope: 'self' } });
    expect(asked[0]).toMatchObject({ from: 0 });
    await h.request('GET', '/v1/ferrets/lead/context', { query: { scope: 'self' } });
    expect(asked.at(-1)).toMatchObject({ from: 4_000, file: 'file-1' });
    await h.request('GET', '/v1/ferrets/lead/context', { query: { scope: 'self', fresh: '1' } });
    expect(asked.at(-1)).toMatchObject({ from: 0 });
    await h.stop();
  });

  test('gives Packs the very figures the view shows, filled in behind an answer that never waited', async () => {
    const { h } = await boot();
    const usage = h.provided(UsagePort);
    const first = await usage.sessionSpend(['lead', 'ghost']);
    expect(first.get('lead')).toMatchObject({ status: 'pending' });
    expect(first.get('ghost')).toMatchObject({ status: 'pending' });

    let later = await usage.sessionSpend(['lead', 'ghost']);
    for (
      let tries = 0;
      tries < 200 && (later.get('lead')?.status !== 'read' || later.get('ghost')?.status !== 'unreadable');
      tries += 1
    ) {
      await new Promise(resolve => setTimeout(resolve, 10));
      later = await usage.sessionSpend(['lead', 'ghost']);
    }
    const view = (
      await h.request('GET', '/v1/ferrets/lead/context', { query: { scope: 'self' } })
    ).json<ContextAnalysis>();
    const spend = later.get('lead');
    expect(spend).toMatchObject({ status: 'read', turns: view.kpis.turns, calls: view.kpis.calls });
    expect(spend).toMatchObject({
      cost: view.kpis.cost,
      inputTokens: view.kpis.tokensIn,
      outputTokens: view.kpis.tokensOut,
    });
    // The fullest context is the Context view's own peak (the Loop part shows it per ferret), or absent when no request was read.
    expect(spend?.status === 'read' ? (spend.peak ?? null) : 'not read').toEqual(
      view.kpis.peak === null ? null : { tokens: view.kpis.peak.tokens, window: view.kpis.peak.window },
    );
    // A missing ferret is explicitly unavailable once its read says gone, and never a zero.
    expect(later.get('ghost')).toMatchObject({ status: 'unreadable' });
    await h.stop();
  });

  test('answers 60 sessions whose transcripts never answer, without waiting on a read', async () => {
    const asked: string[] = [];
    const ferrets = new FakeFerrets();
    const sessions = Array.from({ length: 60 }, (_, n) => `s${String(n)}`);
    for (const name of sessions) ferrets.add({ id: ferretId(name), state: 'working', login: 'work' });
    const conversation = {
      ...fakeConversation(),
      // A transcript that never answers: nothing of the call may wait for it.
      events: (ferret: string) => {
        asked.push(ferret);
        return new Promise<never>(() => undefined);
      },
    };
    const h = await testHost({
      plugins: [usage],
      clock: fixedClock('2026-12-20T09:30:00.000Z'),
      fakes: { ferrets, conversation, logins: fakeLogins([sampleLogin('work')]), vault: new FakeVault() },
    });
    const answer = await h.provided(UsagePort).sessionSpend(sessions);
    expect(answer.size).toBe(60);
    expect([...answer.values()].every(entry => entry.status === 'pending')).toBe(true);
    // The daemon is not held: other work runs while the reader is stuck on its first transcript.
    const other = await h.request('GET', '/v1/ferrets/s1/context', { query: { scope: 'galaxy' } });
    expect(other.status).toBe(400);
    await h.stop();
  });

  test('refuses a scope it does not know, in a sentence', async () => {
    const { h } = await boot();
    const answer = await h.request('GET', '/v1/ferrets/lead/context', { query: { scope: 'galaxy' } });
    expect(answer.status).toBe(400);
    await h.stop();
  });
});
