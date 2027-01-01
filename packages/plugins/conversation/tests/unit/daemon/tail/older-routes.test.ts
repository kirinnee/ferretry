import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { TailBefore, TailOlderResult, TailPageView, TailRecordView } from '@ferretry/core-ferrets/contract';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { fixedClock, device, owner, testHost } from '@ferretry/kernel/testing';
import { CONVERSATION_STATE } from '../../../../contract/index.ts';
import daemon from '../../../../daemon/index.ts';
import { memoryStatePort } from '../../../support/state.ts';
import { OLDER_PAGE_BYTES, WHOLE_RECORD_BYTES } from '../../../../daemon/lib/tail/older.ts';
import { record } from './support.ts';

const SECRET = 'sk-live-77aa';

/** The real daemon half on a test host that knows SECRET, with a log of 12 records behind Ferrets' port. */
async function scrolled(
  over: {
    page?: () => Promise<TailOlderResult<TailPageView>>;
    wired?: boolean;
    text?: (seq: number) => string | undefined;
    /** The registry cannot answer for this ferret id (it throws). */
    broken?: string;
  } = {},
) {
  const ferrets = new FakeFerrets();
  if (over.broken !== undefined) {
    const get = ferrets.get.bind(ferrets);
    Object.assign(ferrets, {
      get: async (id: string) => {
        if (id === over.broken) throw new Error('the registry is down');
        return await get(id as never);
      },
    });
  }
  ferrets.add({ id: ferretId('f1') });
  const asked: { kind: string; before?: TailBefore | undefined; max?: number; id?: string }[] = [];
  const all = Array.from({ length: 12 }, (_, i) =>
    record(i + 1, { text: over.text?.(i + 1) ?? (i === 4 ? `the key is ${SECRET}` : `words ${i + 1}`) }),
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
      tailAfter: async (_ferret: string, from: TailBefore, max: number) => {
        asked.push({ kind: 'after', before: from, max });
        const at = 'recordId' in from ? all.find(item => item.recordId === from.recordId)?.version : from;
        if (at === undefined)
          return { ok: false, why: 'unknown-row', sentence: 'The conversation log does not hold that row.' };
        const later = all.filter(item => item.version.seq > at.seq);
        return {
          ok: true,
          value: {
            records: later.slice(0, max),
            above: later.length > max ? 'more' : 'head',
            head: { epoch: 1, seq: 12 },
          },
        };
      },
      tailAround: async (
        _ferret: string,
        place: { identity: string; offset: number } | { recordId: string },
        before: number,
        after: number,
      ) => {
        asked.push({
          kind: 'around',
          id: 'recordId' in place ? place.recordId : `${place.identity}@${place.offset}`,
          max: before + after,
        });
        const hit =
          'recordId' in place
            ? all.find(item => item.recordId === place.recordId)
            : all.find(item => (item.version.seq - 1) * 100 === place.offset);
        if (hit === undefined && 'recordId' in place)
          return { ok: false, why: 'unknown-row', sentence: 'The conversation log does not hold that row.' };
        if (hit === undefined)
          return { ok: false, why: 'unknown-place', sentence: 'This place is not in the conversation log.' };
        const low = Math.max(0, hit.version.seq - 1 - before);
        return {
          ok: true,
          value: {
            records: all.slice(low, hit.version.seq + after),
            hit: hit.recordId,
            below: low > 0 ? 'more' : 'start',
            above: hit.version.seq + after < 12 ? 'more' : 'head',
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

  test('a registry that cannot answer is "no such ferret", and the host is not asked', async () => {
    const { host, asked } = await scrolled({ broken: 'boom' });
    expect((await host.request('GET', '/v1/ferrets/boom/conversation-rows', { as: owner() })).status).toBe(404);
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

describe('reading down and jumping to a place', () => {
  test('after a cursor or a row id: oldest first, the cursor of the newest, a secret masked, and the host asked with the right form', async () => {
    const { host, asked } = await scrolled();
    const down = (await ask(host, '/v1/ferrets/f1/conversation-rows', 'after=1.3&max=3')).json<{
      rows: { id: string }[];
      next: string;
      above: string;
    }>();
    expect(down.rows.map(row => row.id)).toEqual(['r4', 'r5', 'r6']);
    expect(down).toMatchObject({ next: '1.6', above: 'more' });
    expect(JSON.stringify(down)).not.toContain(SECRET);
    const byId = (await ask(host, '/v1/ferrets/f1/conversation-rows', 'afterId=r11')).json<{
      rows: { id: string }[];
      above: string;
    }>();
    expect(byId.rows.map(row => row.id)).toEqual(['r12']);
    expect(byId.above).toBe('head');
    expect(asked.filter(item => item.kind === 'after').map(item => item.before)).toEqual([
      { epoch: 1, seq: 3 },
      { recordId: 'r11' },
    ]);
    expect((await ask(host, '/v1/ferrets/f1/conversation-rows', 'afterId=nope')).status).toBe(404);
    // The newest of it: what one page holds as above, nothing new as no row, and the newest page where more came or the row is gone.
    const newest = async (query: string) => {
      const answer = await ask(host, '/v1/ferrets/f1/conversation-rows', `${query}&newest=true&max=3`);
      const { rows, above, below } = answer.json<{ rows: { id: string }[]; above?: string; below?: string }>();
      return [rows.map(row => row.id), above, below];
    };
    expect(await newest('afterId=r9')).toEqual([['r10', 'r11', 'r12'], 'head', undefined]);
    expect(await newest('afterId=r12')).toEqual([[], 'head', undefined]);
    expect(await newest('afterId=r2')).toEqual([['r10', 'r11', 'r12'], undefined, 'more']);
    expect(await newest('after=1.2')).toEqual([['r10', 'r11', 'r12'], undefined, 'more']);
    expect(await newest('afterId=nope')).toEqual([['r10', 'r11', 'r12'], undefined, 'more']);
    for (const query of [
      'after=1',
      'before=1.2&after=1.3',
      'beforeId=r1&afterId=r2',
      'after=1.2&afterId=r1',
      'afterId=',
      'afterId=r1&newest=1',
      'beforeId=r3&newest=true',
      'newest=true',
    ]) {
      const answer = await ask(host, '/v1/ferrets/f1/conversation-rows', query);
      expect([query, answer.status]).toEqual([query, 400]);
    }
    await host.stop();
  });

  const IDENTITY = 'a'.repeat(16);
  test('around: the line that starts at an offset of a named file, with both cursors and the ends of the log', async () => {
    const { host, asked } = await scrolled();
    const found = (
      await ask(host, '/v1/ferrets/f1/conversation-around', `identity=${IDENTITY}&offset=500&before=2&after=2`)
    ).json<{
      rows: { id: string }[];
      hit: string;
      first: string;
      last: string;
      below: string;
      above: string;
    }>();
    expect(found.rows.map(row => row.id)).toEqual(['r4', 'r5', 'r6', 'r7', 'r8']);
    expect(found).toMatchObject({ hit: 'r6', first: '1.4', last: '1.8', below: 'more', above: 'more' });
    expect(JSON.stringify(found)).not.toContain(SECRET);
    expect(asked.at(-1)).toMatchObject({ kind: 'around', id: `${IDENTITY}@500` });
    const defaults = await ask(host, '/v1/ferrets/f1/conversation-around', `identity=${IDENTITY}&offset=0`);
    expect(defaults.json<{ below: string }>().below).toBe('start');
    const missing = await ask(host, '/v1/ferrets/f1/conversation-around', `identity=${IDENTITY}&offset=550`);
    expect(missing.status).toBe(404);
    expect(missing.body).toContain('not in the conversation log');
    await host.stop();
  });

  test('around by record id: the record and its neighbours with no file place, masked; an id never stored is a 404', async () => {
    const { host, asked } = await scrolled();
    const found = (await ask(host, '/v1/ferrets/f1/conversation-around', 'recordId=r5&before=2&after=2')).json<{
      rows: { id: string; text?: string }[];
      hit: string;
      first: string;
      last: string;
      below: string;
      above: string;
    }>();
    expect(found.rows.map(row => row.id)).toEqual(['r3', 'r4', 'r5', 'r6', 'r7']);
    expect(found).toMatchObject({ hit: 'r5', first: '1.3', last: '1.7', below: 'more', above: 'more' });
    expect(JSON.stringify(found)).not.toContain(SECRET);
    expect(found.rows.find(row => row.id === 'r5')?.text).toContain('the key is ');
    expect(asked.at(-1)).toMatchObject({ kind: 'around', id: 'r5' });
    const missing = await ask(host, '/v1/ferrets/f1/conversation-around', 'recordId=nope');
    expect(missing.status).toBe(404);
    expect(missing.json<{ code?: string }>()).toMatchObject({ code: 'unknown-row' });
    await host.stop();
  });

  test('around: naming a record AND a place is a 400, and so is an empty or over-long record id; nothing is read', async () => {
    const { host, asked } = await scrolled();
    for (const query of [
      `recordId=r5&identity=${IDENTITY}&offset=0`,
      `recordId=r5&identity=${IDENTITY}`,
      'recordId=r5&offset=0',
      'recordId=',
      `recordId=${'x'.repeat(513)}`,
      'recordId=r5&before=0',
      'recordId=r5&after=26',
    ]) {
      const answer = await ask(host, '/v1/ferrets/f1/conversation-around', query);
      expect([query, answer.status]).toEqual([query, 400]);
    }
    expect(asked).toEqual([]);
    await host.stop();
  });

  test('around: a query that is not a place is a 400 and the host is not asked; an unknown ferret is a 404', async () => {
    const { host, asked } = await scrolled();
    for (const query of [
      '',
      'offset=1',
      'identity=XYZ&offset=1',
      `identity=${IDENTITY}`,
      `identity=${IDENTITY}&offset=-1`,
      `identity=${IDENTITY}&offset=1&before=0`,
      `identity=${IDENTITY}&offset=1&before=26`,
      `identity=${IDENTITY}&offset=1&after=26`,
      `identity=${IDENTITY}&offset=1.5`,
    ]) {
      const answer = await ask(host, '/v1/ferrets/f1/conversation-around', query);
      expect([query, answer.status]).toEqual([query, 400]);
    }
    expect((await ask(host, '/v1/ferrets/ghost/conversation-around', `identity=${IDENTITY}&offset=0`)).status).toBe(
      404,
    );
    expect(asked).toEqual([]);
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

describe('a secret never shows, whatever the cut, and the answer fits its budget once masked (review points 2 and 3)', () => {
  const IDENTITY = 'a'.repeat(16);
  /** Every 4-character piece of the secret: none may appear anywhere in an answer. */
  const pieces = Array.from({ length: SECRET.length - 3 }, (_, i) => SECRET.slice(i, i + 4));
  const leaks = (body: string): string[] => pieces.filter(piece => body.includes(piece));

  test('a secret that crosses the clip of a row, slid across it one character at a time, is never partly shown (rows, around, a whole record)', async () => {
    for (let before = 16_000; before < 16_400; before += 1) {
      const { host } = await scrolled({
        text: seq => (seq === 12 ? `${'a'.repeat(before)}${SECRET}${'b'.repeat(100)}` : undefined),
      });
      const bodies = [
        (await ask(host, '/v1/ferrets/f1/conversation-rows', 'max=1')).body,
        (await ask(host, '/v1/ferrets/f1/conversation-around', `identity=${IDENTITY}&offset=1100&before=1&after=1`))
          .body,
        (await ask(host, '/v1/ferrets/f1/conversation-rows/r12')).body,
      ];
      for (const body of bodies) expect([before, leaks(body)]).toEqual([before, []]);
      await host.stop();
    }
  });

  test('a page whose masked words grow ten times over, and a whole record, stay inside the budget of the FINAL answer', async () => {
    const { host } = await scrolled({ text: () => `${SECRET} `.repeat(900) });
    const page = await ask(host, '/v1/ferrets/f1/conversation-rows', 'max=50');
    expect(page.status).toBe(200);
    expect(new TextEncoder().encode(page.body).length).toBeLessThanOrEqual(OLDER_PAGE_BYTES);
    expect(leaks(page.body)).toEqual([]);
    const whole = await ask(host, '/v1/ferrets/f1/conversation-rows/r12');
    expect(new TextEncoder().encode(whole.body).length).toBeLessThanOrEqual(WHOLE_RECORD_BYTES);
    expect(leaks(whole.body)).toEqual([]);
    await host.stop();
  });
});
