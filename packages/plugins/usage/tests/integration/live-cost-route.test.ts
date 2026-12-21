/**
 * The live cost route over the REAL Usage daemon half: the same fold as the Context view, read behind an answer that never
 * waits, then summed by window, lead, login and model. Conversation is a fake whose transcript is one invented page.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretLoginTimeline } from '@ferretry/core-ferrets/contract';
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

async function boot(timelines: Readonly<Record<string, FerretLoginTimeline>> = {}) {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('lead'), state: 'working', login: 'work' });
  ferrets.add({ id: ferretId('helper'), state: 'working', login: 'work', parent: ferretId('lead') });
  for (const [id, timeline] of Object.entries(timelines)) ferrets.setLoginTimeline(ferretId(id), timeline);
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

/** The cost once every session has been read. */
const settled = async (h: Awaited<ReturnType<typeof boot>>): Promise<LiveCost> => {
  let cost = await read(h);
  for (let tries = 0; tries < 200 && cost.coverage.pending > 0; tries += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
    cost = await read(h);
  }
  return cost;
};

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

  test('books a ferret that moved between two runtimes of ONE login to that one sign-in, by the ids Ferrets states', async () => {
    // Arrange: the timeline carries login ids only; the runtimes (rt-one, rt-two) are never named to Usage.
    const h = await boot({
      lead: { first: 'login-shared', changes: [], transcripts: 1, launches: 0 },
      helper: { first: 'login-shared', changes: [], transcripts: 1, launches: 0 },
    });

    // Act
    const cost = await settled(h);

    // Assert
    expect(cost.logins.map(row => row.id)).toEqual(['login-shared']);
    expect(cost.logins[0]).toMatchObject({ sessions: 2 });
    await h.stop();
  });

  test('books calls before and after a change of sign-in to the two logins, and one Ferrets cannot establish to the unknown row', async () => {
    // Arrange: both calls ran at 09:00:04, before the change at 09:10 on the lead; the helper's history says nothing.
    const h = await boot({
      lead: {
        first: 'login-a',
        changes: [{ at: '2026-12-20T09:10:00.000Z' as never, login: 'login-b' }],
        transcripts: 1,
        launches: 0,
      },
      helper: { first: undefined, changes: [], transcripts: 1, launches: 0 },
    });

    // Act
    const cost = await settled(h);

    // Assert
    expect(cost.logins.map(row => row.id).sort()).toEqual(['(none)', 'login-a']);
    await h.stop();
  });

  test('says a session is only partly read, cold, when Ferrets says the ferret opened another conversation', async () => {
    // Arrange: the very first read of both sessions, after the fresh relaunch (no fold has ever held the earlier transcript).
    const h = await boot({
      lead: { first: 'login-a', changes: [], transcripts: 2, launches: 0 },
      helper: { first: 'login-a', changes: [], transcripts: 1, launches: 0 },
    });

    // Act
    const cost = await settled(h);

    // Assert
    expect(cost.coverage).toMatchObject({ sessions: 2, read: 2, partial: 1 });
    expect(cost.coverage.why).toContain('partly read');
    expect(cost.sessions.find(row => String(row.id) === 'lead')).toMatchObject({
      status: 'partial',
      note: expect.stringContaining('an earlier conversation of this ferret is not counted'),
    });
    await h.stop();
  });

  test('says a session is only partly read, with the reason, when its launch history cannot be read but its transcript can', async () => {
    // Arrange: Ferrets cannot answer for the lead's launches (its session document will not read); the transcript is fine.
    const ferrets = new FakeFerrets();
    ferrets.add({ id: ferretId('lead'), state: 'working', login: 'work' });
    ferrets.forgetTurnUsage(ferretId('lead'));
    const h = await testHost({
      plugins: [usage],
      clock: fixedClock('2026-12-20T09:30:00.000Z'),
      fakes: {
        ferrets,
        conversation: {
          ...fakeConversation(),
          events: async (_ferret: string, options?: { from?: number }) =>
            ok(options?.from === undefined || options.from === 0 ? PAGE : { ...PAGE, from: options.from, events: [] }),
        },
        logins: fakeLogins([sampleLogin('work')]),
        vault: new FakeVault(),
      },
    });

    // Act
    const cost = await settled(h);

    // Assert
    expect(cost.coverage).toMatchObject({ sessions: 1, read: 1, partial: 1 });
    expect(cost.sessions[0]).toMatchObject({
      status: 'partial',
      note: expect.stringContaining('launch history could not be read'),
    });
    await h.stop();
  });
});
