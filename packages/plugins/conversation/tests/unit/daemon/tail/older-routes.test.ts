import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { TailBefore, TailOlderResult, TailPageView, TailRecordView } from '@ferretry/core-ferrets/contract';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { fixedClock, device, owner, testHost } from '@ferretry/kernel/testing';
import { CONVERSATION_STATE } from '../../../../contract/index.ts';
import daemon from '../../../../daemon/index.ts';
import { memoryStatePort } from '../../../support/state.ts';
import { record } from './support.ts';

const SECRET = 'sk-live-77aa';

/** The real daemon half on a test host that knows SECRET, with a log of 12 records behind Ferrets' port. */
async function scrolled(over: { page?: () => Promise<TailOlderResult<TailPageView>>; wired?: boolean } = {}) {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1') });
  const asked: { kind: string; before?: TailBefore | undefined; max?: number; id?: string }[] = [];
  const all = Array.from({ length: 12 }, (_, i) =>
    record(i + 1, { text: i === 4 ? `the key is ${SECRET}` : `words ${i + 1}` }),
  );
  if (over.wired !== false)
    Object.assign(ferrets, {
      tailPage: async (_ferret: string, before: TailBefore | undefined, max: number) => {
        asked.push({ kind: 'page', before, max });
        if (over.page !== undefined) return await over.page();
        const at =
          before !== undefined && 'recordId' in before
            ? all.find(item => item.recordId === before.recordId)?.version
            : before;
        if (before !== undefined && at === undefined)
          return { ok: false, why: 'unknown-row', sentence: 'The conversation log does not hold that row.' };
        const below = all.filter(item => at === undefined || item.version.seq < at.seq);
        return {
          ok: true,
          value: {
            records: below.slice(-max),
            below: below.length > max ? 'more' : 'start',
            head: { epoch: 1, seq: 12 },
          },
        };
      },
      tailRecord: async (_ferret: string, id: string): Promise<TailOlderResult<TailRecordView>> => {
        asked.push({ kind: 'record', id });
        return { ok: true, value: { record: all.find(item => item.recordId === id) ?? null } };
      },
    });
  const implementation = {
    ...daemon,
    build: (ctx: Parameters<NonNullable<typeof daemon.build>>[0]) => {
      const build = daemon.build;
      if (build === undefined) throw new Error('the conversation daemon half has no build');
      return build({ ...ctx, kernel: { ...ctx.kernel, state: memoryStatePort(CONVERSATION_STATE) } });
    },
  } as typeof daemon;
  const host = await testHost({
    plugins: [implementation],
    fakes: { mailbox: new FakeMailbox(), ferrets, asks: new StubAsksV2() },
    clock: fixedClock('2026-11-07T09:00:00Z'),
    secrets: [SECRET],
  });
  return { host, asked };
}
/** A GET as the owner; the query string is given apart, as the test host takes it. */
const ask = (host: Awaited<ReturnType<typeof scrolled>>['host'], path: string, query = '') =>
  host.request('GET', path, {
    as: owner(),
    ...(query === '' ? {} : { query: Object.fromEntries(new URLSearchParams(query)) }),
  });
type Page = { rows: { id: string; text?: string }[]; next: string | null; below: string; head: unknown };

describe('GET /v1/ferrets/:ferretId/conversation-rows', () => {
  test('pages back: rows oldest first, the cursor of the oldest, a secret added after the row was stored is masked', async () => {
    const { host, asked } = await scrolled();
    const first = await ask(host, '/v1/ferrets/f1/conversation-rows', `max=5`);
    expect(first.status).toBe(200);
    const page = first.json<Page>();
    expect(page.rows.map(row => row.id)).toEqual(['r8', 'r9', 'r10', 'r11', 'r12']);
    expect(page).toMatchObject({ next: '1.8', below: 'more', head: { epoch: 1, seq: 12 } });
    const second = (await ask(host, '/v1/ferrets/f1/conversation-rows', `max=5&before=${page.next}`)).json<Page>();
    expect(second.rows.map(row => row.id)).toEqual(['r3', 'r4', 'r5', 'r6', 'r7']);
    expect(JSON.stringify(second)).not.toContain(SECRET);
    expect(second.rows.find(row => row.id === 'r5')?.text).toContain('the key is ');
    const byId = (await ask(host, '/v1/ferrets/f1/conversation-rows', `max=2&beforeId=r9`)).json<Page>();
    expect(byId.rows.map(row => row.id)).toEqual(['r7', 'r8']);
    expect(asked.map(item => item.before)).toEqual([undefined, { epoch: 1, seq: 8 }, { recordId: 'r9' }]);
    await host.stop();
  });

  test('an unknown ferret is a 404 and the host is not asked; a device that may not read ferrets is refused before the handler', async () => {
    const { host, asked } = await scrolled();
    const unknown = await host.request('GET', '/v1/ferrets/ghost/conversation-rows', { as: owner() });
    expect(unknown.status).toBe(404);
    expect((await host.request('GET', '/v1/ferrets/ghost/conversation-rows/r1', { as: owner() })).status).toBe(404);
    expect(asked).toEqual([]);
    const narrowed = await host.request('GET', '/v1/ferrets/f1/conversation-rows', {
      as: device('phone', ['terminal.use']),
    });
    expect([401, 403]).toContain(narrowed.status);
    expect(asked).toEqual([]);
    await host.stop();
  });

  test('a ferret id that cannot be decoded is a 400, and nothing is read', async () => {
    const { host, asked } = await scrolled();
    expect((await ask(host, '/v1/ferrets/%E0%A4%A/conversation-rows')).status).toBe(400);
    expect(asked).toEqual([]);
    await host.stop();
  });

  test('a query that is not what the route takes is a 400 before anything is read', async () => {
    const { host, asked } = await scrolled();
    for (const query of [
      'max=0',
      'max=51',
      'max=x',
      'max=1.5',
      'before=1',
      'before=a.b',
      'before=1.2.3',
      'before=-1.2',
      'before=1.2&beforeId=r1',
      'beforeId=',
    ]) {
      const answer = await ask(host, '/v1/ferrets/f1/conversation-rows', `${query}`);
      expect([query, answer.status]).toEqual([query, 400]);
    }
    expect((await ask(host, '/v1/ferrets/f1/conversation-rows', `beforeId=${'x'.repeat(513)}`)).status).toBe(400);
    expect(asked).toEqual([]);
    await host.stop();
  });

  test('each failure is said with its word and its sentence, never an empty page', async () => {
    for (const [why, status] of [
      ['host-down', 503],
      ['host-busy', 503],
      ['log-unreadable', 503],
      ['masks-unavailable', 503],
      ['host-refused', 503],
      ['not-on-this-machine', 409],
      ['record-too-large', 422],
    ] as const) {
      const { host } = await scrolled({ page: async () => ({ ok: false, why, sentence: `sentence of ${why}` }) });
      const answer = await host.request('GET', '/v1/ferrets/f1/conversation-rows', { as: owner() });
      expect(answer.status).toBe(status);
      expect(answer.body).toContain(`sentence of ${why}`);
      await host.stop();
    }
    const missing = await scrolled();
    expect((await ask(missing.host, '/v1/ferrets/f1/conversation-rows', 'beforeId=nope')).status).toBe(404);
    await missing.host.stop();
  });

  test('before Ferrets has wired its mirror the answer says the Tail is not wired, never an empty page', async () => {
    const { host } = await scrolled({ wired: false });
    const answer = await host.request('GET', '/v1/ferrets/f1/conversation-rows', { as: owner() });
    expect(answer.status).toBe(503);
    expect(answer.body).toContain('not wired');
    expect((await host.request('GET', '/v1/ferrets/f1/conversation-rows/r1', { as: owner() })).status).toBe(503);
    await host.stop();
  });
});

describe('GET /v1/ferrets/:ferretId/conversation-rows/:recordId', () => {
  test('one record whole, masked on the way out; an id never stored is a 404', async () => {
    const { host } = await scrolled();
    const found = await host.request('GET', '/v1/ferrets/f1/conversation-rows/r5', { as: owner() });
    expect(found.status).toBe(200);
    expect(found.body).not.toContain(SECRET);
    expect(found.json<{ row: { id: string; text: string } }>().row).toMatchObject({ id: 'r5' });
    expect((await host.request('GET', '/v1/ferrets/f1/conversation-rows/zz', { as: owner() })).status).toBe(404);
    expect(
      (await host.request('GET', `/v1/ferrets/f1/conversation-rows/${'x'.repeat(513)}`, { as: owner() })).status,
    ).toBe(400);
    await host.stop();
  });
});
