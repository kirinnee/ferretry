import { write } from '../../../support/daemon/find-rig.ts';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { AskRef, RequestInput, RequestRaiseInput } from '../../../../contract/v2/index.ts';
import { RequestsService } from '../../../../daemon/lib/requests/service.ts';
import { agentIn, device, human } from '../routes/support.ts';
import { CHOICE, GOT_IT, bodyOf, minutes, type RequestsRig, requestsRig } from './support.ts';

let r: RequestsRig;
let seq = 0;
const rid = (): string => {
  seq += 1;
  return `req-${seq}`;
};

beforeAll(async () => {
  r = await requestsRig();
});
afterAll(async () => await r.dispose());

const raise = (
  over: Omit<Partial<RequestRaiseInput>, 'request'> & { key?: string; request?: Partial<RequestInput> } = {},
  caller = 'warden',
) => {
  const { key, request, ...rest } = over;
  return r.requests.raise(
    caller,
    {
      title: 'Allow npm publish?',
      premise: 'api-fix wants to run npm publish.',
      round: CHOICE,
      request: {
        expiresAt: r.iso(minutes(10)),
        default: 'deny',
        problemKey: key ?? `k-${rid()}`,
        yes: ['allow'],
        ...request,
      },
      ...rest,
    } as RequestRaiseInput,
    { requestId: rid() },
  );
};
/** What a refused call says (the call runs to its end, whatever it throws). */
const sentence = async (call: Promise<unknown>): Promise<string> => {
  try {
    await call;
    return '';
  } catch (error) {
    return (error as Error).message;
  }
};
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const agenda = async (id: string) => bodyOf(await r.send('GET', `/v1/agendas/${id}`, human)) as any;
const feed = async (id: string, raiser = 'warden') =>
  (
    await r.rig
      .service()
      .view(raiser)
      .answers({ ask: id as never })
  ).rows;

describe('raising a Request', () => {
  test('a daemon part raises one: the fields read back, the push lives as long as it, the topic is its own', async () => {
    const made = await raise({ key: 'k-fields', request: { login: 'github', unlocks: '2 ferrets', cause: 'code' } });
    expect(made).toMatchObject({ joined: false, covered: false });
    const read = await agenda(made.id);
    expect(read.request).toMatchObject({
      place: 'request',
      expiresAt: r.iso(minutes(10)),
      pushUntil: r.iso(minutes(10)),
      default: 'deny',
      problemKey: 'k-fields',
      login: 'github',
      cause: 'code',
      unlocks: '2 ferrets',
      waiting: ['warden'],
    });
    expect(read.topic).toMatch(/^A[0-9]+$/u);
  });

  test('refuses a Request with no expiry or no default, and a default that says yes', async () => {
    const send = (request: object) =>
      r.send('POST', '/v1/agendas', agentIn('f-a'), {
        agenda: { title: 'T', topic: 'A1', premise: 'P', whereWeAre: 'W', rounds: [GOT_IT] },
        request,
      });
    expect((await send({ default: 'deny', problemKey: 'k' })).status).toBe(400);
    expect((await send({ expiresAt: r.iso(minutes(5)), problemKey: 'k' })).status).toBe(400);
    for (const yes of ['allow', 'yes', 'approve', 'use-option:']) {
      const refused = await send({ expiresAt: r.iso(minutes(5)), default: yes, problemKey: 'k' });
      expect([yes, refused.status]).toEqual([yes, 400]);
    }
  });

  test('refuses an expiry in the past, an option that is not offered, and a match on a default option', async () => {
    const refusals = [
      { request: { expiresAt: r.iso(-minutes(1)) }, say: 'expires in the future' },
      { request: { default: 'use-option:maybe' }, say: 'not an option' },
      { request: { match: { yes: 'nothing', text: 'main' } }, say: 'does not offer' },
      { request: { default: 'use-option:deny', match: { yes: 'allow', text: 'main' } }, say: 'needs a match' },
    ];
    for (const { request, say } of refusals) expect(await sentence(raise({ request }))).toContain(say);
  });

  test('only a fixed daemon part may set place=request; a ferret and the owner are refused, a stranger plugin too', async () => {
    await expect(raise({ key: 'k-x' }, 'some-plugin')).rejects.toThrow('only a fixed daemon part');
    const topic = bodyOf(
      await r.send('POST', '/v1/topics', agentIn('f-1'), { topic: { title: 'T', premise: 'P', tabs: [] } }),
    ) as { id: string };
    const agendaBody = {
      agenda: { title: 'Code?', topic: topic.id, premise: 'P', whereWeAre: 'W', rounds: [CHOICE] },
      request: {
        place: 'request',
        expiresAt: r.iso(minutes(5)),
        default: 'deny',
        problemKey: 'k-ferret',
        yes: ['allow'],
      },
    };
    const ferret = await r.send('POST', '/v1/agendas', agentIn('f-1'), agendaBody);
    expect([ferret.status, ferret.body]).toEqual([403, expect.stringContaining('a ferret cannot raise a Request')]);
    const owner = await r.send('POST', '/v1/agendas', human, agendaBody);
    expect(owner.status).toBe(403);
    // …and that the join does not let a ferret in either: raise a real one, then name its problem as place=request.
    await raise({ key: 'k-ferret' });
    expect((await r.send('POST', '/v1/agendas', agentIn('f-1'), agendaBody)).status).toBe(403);
  });

  test('a ferret’s raise lands in the Inbox, and never in the Requests until its lead promotes it (it does expire, with its own default)', async () => {
    const topic = bodyOf(
      await r.send('POST', '/v1/topics', agentIn('f-2'), { topic: { title: 'T', premise: 'P', tabs: [] } }),
    ) as { id: string };
    const made = bodyOf(
      await r.send('POST', '/v1/agendas', agentIn('f-2'), {
        agenda: { title: 'Login full', topic: topic.id, premise: 'P', whereWeAre: 'W', rounds: [CHOICE] },
        request: { expiresAt: r.iso(minutes(30)), default: 'park', problemKey: 'k-inbox', yes: ['allow'] },
      }),
    ) as { id: string };
    expect((await agenda(made.id)).request).toMatchObject({ place: 'inbox', waiting: ['f-2'] });
    const stack = bodyOf(await r.send('GET', '/v1/requests', human)) as { rows: { id: string }[] };
    expect(stack.rows.map(row => row.id)).not.toContain(made.id);
  });

  test('an agenda written before the fields reads with none, and is no Request', async () => {
    const topic = bodyOf(
      await r.send('POST', '/v1/topics', human, { topic: { title: 'Old', premise: 'P', tabs: [] } }),
    ) as { id: string };
    const old = bodyOf(
      await r.send('POST', '/v1/agendas', human, {
        agenda: { title: 'Old ask', topic: topic.id, premise: 'P', whereWeAre: 'W', rounds: [GOT_IT] },
      }),
    ) as { id: string };
    expect('request' in (await agenda(old.id))).toBe(false);
    expect(await sentence(r.requests.end('warden', old.id as AskRef, 'reset', { requestId: rid() }))).toContain(
      'not a Request',
    );
    expect(await sentence(r.requests.push(old.id as AskRef))).toContain('not a Request');
  });
});

describe('one per problem', () => {
  test('a second raise with the key joins: the same id, the waiting ferret added, once however often', async () => {
    const first = await raise({ key: 'k-join', waiting: 'f-1' });
    const second = await raise({ key: 'k-join', waiting: 'f-2' });
    const again = await raise({ key: 'k-join', waiting: 'f-2' });
    expect([second.id, again.id]).toEqual([first.id, first.id]);
    expect(second).toMatchObject({ joined: true, covered: false });
    expect((await agenda(first.id)).request.waiting).toEqual(['f-1', 'f-2']);
  });

  test('raises that race for one problem make ONE Request', async () => {
    const made = await Promise.all([1, 2, 3, 4].map(n => raise({ key: 'k-race', waiting: `f-${n}` })));
    expect(new Set(made.map(m => m.id)).size).toBe(1);
    expect(made.filter(m => !m.joined)).toHaveLength(1);
    expect((await agenda(made[0]?.id as string)).request.waiting).toHaveLength(4);
  });

  test('a retry of the raise that made it is the same raise, and so is a retry of a join', async () => {
    const meta = { requestId: 'retry-1' };
    const input = {
      title: 'T',
      premise: 'P',
      round: CHOICE,
      request: { expiresAt: r.iso(minutes(10)), default: 'deny' as const, problemKey: 'k-retry', yes: ['allow'] },
    };
    const first = await r.requests.raise('warden', input, meta);
    expect(await r.requests.raise('warden', input, meta)).toEqual(first);
    const joined = await r.requests.raise('warden', { ...input, waiting: 'f-9' }, { requestId: 'retry-2' });
    expect(await r.requests.raise('warden', { ...input, waiting: 'f-9' }, { requestId: 'retry-2' })).toEqual(joined);
    expect(await sentence(r.requests.raise('warden', { ...input, title: 'Other' }, meta))).toContain('already used');
  });

  test('a retry of a create, a join or a raise answers from its stamp after the expiry it named has passed', async () => {
    const topic = (
      await r.topics.createTopic(
        'warden',
        { topic: { title: 'T', premise: 'P', context: '', tabs: [] }, urgency: 1 },
        { requestId: 'rp-topic' },
      )
    ).id;
    const expiry = r.iso(minutes(1));
    const body = (key: string) =>
      ({
        agenda: { title: 'T', topic, premise: 'P', whereWeAre: 'W', rounds: [CHOICE] },
        request: {
          place: 'request',
          expiresAt: expiry,
          default: 'deny',
          problemKey: key,
          yes: ['allow'],
        },
      }) as never;
    const raiseAgain = (waiting: string) =>
      ({
        title: 'T',
        premise: 'P',
        round: CHOICE,
        request: { expiresAt: expiry, default: 'deny', problemKey: 'k-replay-raise', yes: ['allow'] },
        waiting,
      }) as RequestRaiseInput;
    const made = await r.requests.create('warden', body('k-replay-create'), { requestId: 'rp-create' });
    const joined = await r.requests.create('warden', body('k-replay-create'), { requestId: 'rp-join' });
    expect(joined).toMatchObject({ id: (made as { id: string }).id, joined: true });
    const withTopic = await r.requests.raise(
      'warden',
      { ...raiseAgain('f-1'), topic },
      { requestId: 'rp-raise-topic' },
    );
    const bare = await r.requests.raise('warden', raiseAgain('f-2'), { requestId: 'rp-raise' });
    r.at += minutes(2);
    try {
      expect(await r.requests.create('warden', body('k-replay-create'), { requestId: 'rp-create' })).toEqual(made);
      expect(await r.requests.create('warden', body('k-replay-create'), { requestId: 'rp-join' })).toEqual(joined);
      expect(
        await r.requests.raise('warden', { ...raiseAgain('f-1'), topic }, { requestId: 'rp-raise-topic' }),
      ).toEqual(withTopic);
      expect(await r.requests.raise('warden', raiseAgain('f-2'), { requestId: 'rp-raise' })).toEqual(bare);
      // the stamp answers only the same words: another body under the same id is still refused, and a NEW raise still meets the expiry rule
      expect(await sentence(r.requests.create('warden', body('k-other'), { requestId: 'rp-create' }))).toContain(
        'already used',
      );
      expect(await sentence(r.requests.create('warden', body('k-replay-new'), { requestId: 'rp-new' }))).toContain(
        'expires in the future',
      );
      expect(await sentence(r.requests.raise('warden', raiseAgain('f-3'), { requestId: 'rp-raise-new' }))).toContain(
        'expires in the future',
      );
    } finally {
      r.at -= minutes(2);
    }
  });

  test('a yes covers a late joiner only until the Request expires', async () => {
    const first = await raise({ key: 'k-late' });
    const yes = await r.send('POST', `/v1/agendas/${first.id}/answer`, human, {
      etag: first.etag,
      reply: { type: 'choice', choice: 'allow' },
    });
    expect(yes.status).toBe(200);
    const late = await raise({ key: 'k-late', waiting: 'f-late' });
    expect(late).toMatchObject({ id: first.id, joined: true, covered: true });
    r.at += minutes(11);
    const after = await raise({ key: 'k-late' });
    expect(after.id).not.toBe(first.id);
    expect(after.joined).toBe(false);
    r.at -= minutes(11);
  });

  test('a fixed part never joins a ferret’s Inbox raise: it raises its OWN Request, and the owner’s yes to the ferret’s question never covers it', async () => {
    const topic = bodyOf(
      await r.send('POST', '/v1/topics', agentIn('f-3'), { topic: { title: 'T', premise: 'P', tabs: [] } }),
    ) as { id: string };
    const inbox = bodyOf(
      await r.send('POST', '/v1/agendas', agentIn('f-3'), {
        agenda: { title: 'Read the build log?', topic: topic.id, premise: 'P', whereWeAre: 'W', rounds: [CHOICE] },
        request: { expiresAt: r.iso(minutes(30)), default: 'park', problemKey: 'warden:npm-publish', yes: ['allow'] },
      }),
    ) as { id: string; etag: string };
    const warden = await raise({ key: 'warden:npm-publish' });
    // two agendas, never one lifted: the Warden's is its own, the ferret's stays in the Inbox with its own words
    expect(warden).toMatchObject({ joined: false, covered: false });
    expect(warden.id).not.toBe(inbox.id);
    expect((await agenda(inbox.id)).request.place).toBe('inbox');
    expect((await agenda(inbox.id)).agenda.title).toBe('Read the build log?');
    // the stack holds only the Warden's
    expect((await r.requests.list()).map(row => row.id)).toEqual(expect.arrayContaining([warden.id]));
    expect((await r.requests.list()).map(row => row.id)).not.toContain(inbox.id);
    // the owner says yes to the ferret's question; the Warden's raise is NOT covered by it
    const yes = await r.send('POST', `/v1/agendas/${inbox.id}/answer`, human, {
      etag: inbox.etag,
      reply: { type: 'choice', choice: 'allow' },
    });
    expect(yes.status).toBe(200);
    const again = await raise({ key: 'warden:npm-publish', waiting: 'api-fix' });
    expect(again).toMatchObject({ id: warden.id, joined: true, covered: false });
  });

  test('a sign-in key a ferret raises never holds against the logins part: no swallowed sign-in, no squatted key (a year-long answered row included)', async () => {
    const stranger = async (key: string, expiresAt: string) => {
      const topic = bodyOf(
        await r.send('POST', '/v1/topics', agentIn('f-squat'), { topic: { title: 'T', premise: 'P', tabs: [] } }),
      ) as { id: string };
      return bodyOf(
        await r.send('POST', '/v1/agendas', agentIn('f-squat'), {
          agenda: { title: 'Can I read the log?', topic: topic.id, premise: 'P', whereWeAre: 'W', rounds: [CHOICE] },
          request: { expiresAt, default: 'park', problemKey: key, yes: ['allow'] },
        }),
      ) as { id: string; etag: string };
    };
    const signIn = (key: string) =>
      r.requests.raise(
        'logins',
        {
          title: 'Sign in to GitHub',
          premise: 'The login code expires soon.',
          round: CHOICE,
          request: {
            expiresAt: r.iso(minutes(10)),
            default: 'wait-for-reset',
            problemKey: key,
            cause: 'code',
            yes: ['allow'],
          },
        },
        { requestId: rid() },
      );
    // S1: the ferret's item is not swallowed into the owner's Requests; the sign-in has its own clock and cause
    const seeded = await stranger('signin:github:owner', r.iso(minutes(60)));
    const mine = await signIn('signin:github:owner');
    expect(mine).toMatchObject({ joined: false, covered: false });
    expect(mine.id).not.toBe(seeded.id);
    const row = (await r.requests.list()).find(each => each.id === mine.id);
    expect(row).toMatchObject({ title: 'Sign in to GitHub', cause: 'code', expiresAt: r.iso(minutes(10)) });
    expect((await r.requests.list()).map(each => each.id)).not.toContain(seeded.id);
    // S2: a year of squatting is not possible (the expiry is kept at a day), and an answered squat never covers or swallows the part
    const year = await stranger('signin:linear:owner', r.iso(minutes(60 * 24 * 365)));
    expect((await agenda(year.id)).request.expiresAt).toBe(r.iso(minutes(60 * 24)));
    const refused = await r.send('POST', `/v1/agendas/${year.id}/answer`, human, {
      etag: year.etag,
      reply: { type: 'choice', choice: 'deny' },
    });
    expect(refused.status).toBe(200);
    const linear = await signIn('signin:linear:owner');
    expect(linear).toMatchObject({ joined: false, covered: false });
    expect((await r.requests.list()).map(each => each.id)).toContain(linear.id);
    // and a second sign-in for the same account still joins the part's own Request, whatever ferrets wrote the key meanwhile
    expect(await signIn('signin:linear:owner')).toMatchObject({ id: linear.id, joined: true });
  });
});

describe('expiry', () => {
  test('applies the default once, moves the Request to the Inbox and says so; the owner can still answer it', async () => {
    const made = await raise({ key: 'k-exp', request: { default: 'deny' } });
    expect(await r.requests.expireDue()).toBe(0);
    r.at += minutes(11);
    expect(await r.requests.expireDue()).toBeGreaterThanOrEqual(1);
    expect(await r.requests.expireDue()).toBe(0);
    const read = await agenda(made.id);
    expect(read).toMatchObject({ state: 'open', waiting: 'owner' });
    expect(read.request).toMatchObject({ place: 'inbox', expired: { default: 'deny' } });
    const acts = await feed(made.id);
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({ by: 'asks', answer: { effect: 'reject', text: 'expired: deny was used' } });
    const messages = await r.rig.service().child(made.id as AskRef, 'messages');
    expect(JSON.stringify(messages)).toContain('expired: deny was used');
    expect(r.rig.published.answered.some(p => p.ask === made.id)).toBe(true);
    // The owner can still answer it from the Inbox.
    const fresh = await agenda(made.id);
    const answered = await r.send('POST', `/v1/agendas/${made.id}/answer`, human, {
      etag: fresh.etag,
      reply: { type: 'choice', choice: 'allow' },
    });
    expect(answered.status).toBe(200);
    r.at -= minutes(11);
  });

  describe('of a Request the program raised (a sign-in ahead of time)', () => {
    const ahead = async (key: string, id = `ahead-${key}`) =>
      await r.requests.raise(
        'logins',
        {
          title: 'Sign in again soon',
          premise: 'A login ends soon.',
          round: CHOICE,
          request: { expiresAt: r.iso(minutes(10)), default: 'park', problemKey: key, yes: ['allow'] },
        } as never,
        { requestId: id },
      );

    test('it is closed as ended, stays a Request, and is on no list of what waits; a late yes is refused with one sentence and does nothing', async () => {
      const made = await ahead('k-ahead');
      const before = await agenda(made.id);
      r.at += minutes(11);
      await r.requests.expireDue();
      const read = await agenda(made.id);
      expect(read).toMatchObject({ state: 'dismissed', closedAs: expect.anything() });
      expect(read.request).toMatchObject({ place: 'request', expired: { default: 'park' } });
      expect(
        (
          await r.rig
            .service()
            .view('logins')
            .show(made.id as AskRef)
        )?.closeReason,
      ).toBe('expired');
      expect((await r.requests.list()).map(each => each.id)).not.toContain(made.id);
      for (const etag of [before.etag, read.etag]) {
        const late = await r.send('POST', `/v1/agendas/${made.id}/answer`, human, {
          etag,
          reply: { type: 'choice', choice: 'allow' },
        });
        expect([late.status >= 400, String(late.body)]).toEqual([
          true,
          expect.stringContaining('This request has ended: its time ran out. Nothing was done.'),
        ]);
      }
      const acts = await feed(made.id, 'logins');
      expect(acts.map(act => [act.by, act.answer.effect])).toEqual([['asks', 'needs-info']]);
      expect(await r.requests.push(made.id as AskRef)).toMatchObject({ push: false, reason: 'ended' });
      // the same problem again is a new Request, never the ended one
      expect((await ahead('k-ahead', 'ahead-again')).id).not.toBe(made.id);
      r.at -= minutes(11);
    });

    test('its history says which default was used, also when the clock moves while it ends', async () => {
      const made = await ahead('k-note');
      r.at += minutes(11);
      r.tick = 1;
      await r.requests.expireDue();
      r.tick = 0;
      const notes = await r.rig.service().closeNotes([Number(made.id.slice(1))]);
      expect(JSON.stringify([...notes])).toContain('expired: park was used');
      // The one ask read as a whole carries the same words, for a page to say beside "Closed".
      expect((await r.rig.service().show(made.id))?.closeNote).toContain('expired: park was used');
      r.at -= minutes(11);
    });

    test('a closed ask of the Warden has a note of its own in history but none in what the page reads', async () => {
      const made = await r.requests.raise(
        'warden',
        {
          title: 'Allow npm publish?',
          premise: 'A ferret wants to run npm publish.',
          round: CHOICE,
          request: { expiresAt: r.iso(minutes(10)), default: 'park', problemKey: 'k-warden-note', yes: ['allow'] },
        } as never,
        { requestId: 'warden-note-1' },
      );
      // Its raiser takes it back with words of its own: they are in history, and the one-ask read leaves them out.
      await r.rig
        .service()
        .close(
          'warden',
          made.id as never,
          { reason: 'withdrawn', note: 'warden-private: a reason for a log' },
          { requestId: 'warden-note-close' },
        );
      const notes = await r.rig.service().closeNotes([Number(made.id.slice(1))]);
      expect(JSON.stringify([...notes])).toContain('warden-private');
      const shown = await r.rig.service().show(made.id);
      expect(shown?.closeReason).toBe('withdrawn');
      expect(shown?.closeNote).toBeUndefined();
    });

    test('an old one whose answer is still with its raiser is left until that is settled, and holds up no other', async () => {
      const [held, free] = [await ahead('k-held'), await ahead('k-free')];
      const at = r.iso(minutes(1));
      for (const id of [held.id, free.id])
        await write(r.rig, [
          {
            sql: "UPDATE ask_requests SET place = 'inbox', expired_at = ?, request_json = json_set(request_json, '$.place', 'inbox', '$.expired', json_object('at', ?, 'default', 'park')) WHERE ask_id = ?",
            params: [at, at, Number(id.slice(1))],
          },
        ]);
      const answering = async (value: string | null) =>
        await write(r.rig, [
          { sql: 'UPDATE ask_objects SET answering = ? WHERE ask_id = ?', params: [value, Number(held.id.slice(1))] },
        ]);
      await r.restart();
      await answering('{}');
      await r.requests.expireDue();
      expect((await r.rig.service().row(held.id as AskRef))?.state).toBe('open');
      expect((await r.rig.service().row(free.id as AskRef))?.state).toBe('dismissed');
      await answering(null);
      await r.requests.expireDue();
      expect((await r.rig.service().row(held.id as AskRef))?.state).toBe('dismissed');
    });

    test('one an older build ended and left open in the Inbox is closed once, with no act and no word; a ferret’s own row stays', async () => {
      const made = await ahead('k-old');
      const ferrets = await raise({ key: 'k-old-item', request: { default: 'deny' } });
      const at = r.iso(minutes(1));
      for (const id of [made.id, ferrets.id])
        await write(r.rig, [
          {
            sql: "UPDATE ask_requests SET place = 'inbox', expired_at = ?, request_json = json_set(request_json, '$.place', 'inbox', '$.expired', json_object('at', ?, 'default', 'park')) WHERE ask_id = ?",
            params: [at, at, Number(id.slice(1))],
          },
        ]);
      await r.restart();
      await r.requests.expireDue();
      expect((await agenda(made.id)).state).toBe('dismissed');
      expect((await agenda(made.id)).request).toMatchObject({ expired: { default: 'park' } });
      expect(await feed(made.id, 'logins')).toEqual([]);
      expect((await agenda(ferrets.id)).state).toBe('open');
      const closed = await agenda(made.id);
      await r.restart();
      await r.requests.expireDue();
      expect((await agenda(made.id)).etag).toBe(closed.etag);
    });
  });

  test('the other defaults answer park, wait and fail, or choose the named option; none is ever a yes', async () => {
    const want = [
      ['park', 'needs-info'],
      ['wait-for-reset', 'needs-info'],
      ['fail', 'reject'],
      ['use-option:deny', 'choose'],
    ] as const;
    const made = await Promise.all(want.map(([def]) => raise({ key: `k-def-${def}`, request: { default: def } })));
    r.at += minutes(11);
    await r.requests.expireDue();
    for (const [index, [def, effect]] of want.entries()) {
      const [act] = await feed(made[index]?.id as string);
      expect([def, act?.answer.effect]).toEqual([def, effect]);
      expect(act?.answer.effect).not.toBe('approve');
    }
    r.at -= minutes(11);
  });

  test('a restart between the expiry and its sweep, or two sweeps at once, still applies it once', async () => {
    const made = await raise({ key: 'k-crash' });
    r.at += minutes(11);
    const both = await Promise.all([r.requests.expireDue(), r.requests.expireDue()]);
    expect(both.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(1);
    await r.restart();
    expect(await r.requests.expireDue()).toBe(0);
    expect(await feed(made.id)).toHaveLength(1);
    r.at -= minutes(11);
  });

  test('a Request that was answered before its time is not expired, and one a lead closed is left alone', async () => {
    const made = await raise({ key: 'k-answered' });
    await r.send('POST', `/v1/agendas/${made.id}/answer`, human, {
      etag: made.etag,
      reply: { type: 'choice', choice: 'deny' },
    });
    r.at += minutes(11);
    await r.requests.expireDue();
    expect(await feed(made.id)).toHaveLength(1);
    expect((await feed(made.id))[0]?.by).toBe('host');
    r.at -= minutes(11);
  });
});

describe('the stack, ending and promotion', () => {
  test('the stack lists open Requests soonest expiry first, to the owner alone', async () => {
    const late = await raise({ key: 'k-s3', request: { expiresAt: r.iso(minutes(50)) } });
    const soon = await raise({ key: 'k-s1', request: { expiresAt: r.iso(minutes(20)) } });
    const ids = ((bodyOf(await r.send('GET', '/v1/requests', human)) as { rows: { id: string }[] }).rows ?? []).map(
      row => row.id,
    );
    expect(ids.indexOf(soon.id)).toBeLessThan(ids.indexOf(late.id));
    // biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
    const row = ((bodyOf(await r.send('GET', '/v1/requests', device())) as { rows: any[] }).rows ?? []).find(
      each => each.id === soon.id,
    );
    expect(row).toMatchObject({ expiresAt: r.iso(minutes(20)), default: 'deny', cause: 'other', waiting: 1 });
    expect((await r.send('GET', '/v1/requests', agentIn('f-1'))).status).toBe(404);
    const stack = await r.requests.list();
    expect(stack.map(each => each.expiresAt)).toEqual([...stack.map(each => each.expiresAt)].sort());
  });

  test('a Request ends with a reason when its cause ends; only its raiser or the owner may', async () => {
    const made = await raise({ key: 'k-end', request: { login: 'claude' } });
    await expect(r.requests.end('f-1', made.id, 'reset', { requestId: rid() })).rejects.toThrow();
    const ended = await r.send('POST', `/v1/requests/${made.id}/end`, human, { reason: 'signed-in-elsewhere' });
    expect(ended.status).toBe(200);
    expect(await agenda(made.id)).toMatchObject({ state: 'dismissed' });
    expect(JSON.stringify(await r.rig.service().child(made.id, 'messages'))).toContain('ended: signed-in-elsewhere');
    expect((await r.send('POST', `/v1/requests/${made.id}/end`, human, { reason: 'bogus' })).status).toBe(400);
  });

  test('a lead promotes its sub-ferret’s Inbox raise once; a stranger and a second try are refused', async () => {
    r.rig.leads.set('f-sub', 'f-lead');
    const topic = bodyOf(
      await r.send('POST', '/v1/topics', agentIn('f-sub'), { topic: { title: 'T', premise: 'P', tabs: [] } }),
    ) as { id: string };
    const made = bodyOf(
      await r.send('POST', '/v1/agendas', agentIn('f-sub'), {
        agenda: { title: 'Prod login fails', topic: topic.id, premise: 'P', whereWeAre: 'W', rounds: [CHOICE] },
      }),
    ) as { id: string };
    const fields = { expiresAt: r.iso(minutes(60)), default: 'park', problemKey: 'k-promote', yes: ['allow'] };
    const promote = (who: object, request: object = fields, id = made.id) =>
      r.send('POST', `/v1/agendas/${id}/promote`, who, { request });
    expect((await promote(agentIn('f-stranger'))).status).toBe(403);
    expect((await promote(agentIn('f-lead'), { ...fields, expiresAt: r.iso(-minutes(1)) })).status).toBe(400);
    const done = await promote(agentIn('f-lead'));
    expect(done.status).toBe(200);
    expect(await agenda(made.id)).toMatchObject({
      request: { place: 'request', promotedBy: 'f-lead', waiting: ['f-sub'] },
    });
    expect((await promote(agentIn('f-lead'))).status).toBe(400);
    // Another agenda cannot take the problem the promoted one holds.
    const other = bodyOf(
      await r.send('POST', '/v1/agendas', agentIn('f-sub'), {
        agenda: { title: 'Same', topic: topic.id, premise: 'P', whereWeAre: 'W', rounds: [CHOICE] },
      }),
    ) as { id: string };
    expect((await promote(agentIn('f-lead'), fields, other.id)).status).toBe(400);
    expect((await promote(agentIn('f-lead'), fields, 'A99999')).status).toBe(404);
    // A closed agenda has nothing to promote; an agenda no ferret raised has no lead.
    await r.send('POST', `/v1/agendas/${other.id}/answer`, human, {
      etag: `${other.id}.v1`,
      reply: { type: 'choice', choice: 'deny' },
    });
    expect((await promote(agentIn('f-lead'), { ...fields, problemKey: 'k-other' }, other.id)).status).toBe(409);
    const ownerMade = bodyOf(
      await r.send('POST', '/v1/agendas', human, {
        agenda: { title: 'Owner', topic: topic.id, premise: 'P', whereWeAre: 'W', rounds: [CHOICE] },
      }),
    ) as { id: string };
    expect((await promote(agentIn('f-lead'), fields, ownerMade.id)).status).toBe(403);
  });
});

describe('no storms', () => {
  test('one urgent push per cause per 10 minutes; the skipped one is written on the agenda', async () => {
    const made = await raise({ key: 'k-push', request: { expiresAt: r.iso(minutes(30)) } });
    expect(await r.requests.push(made.id)).toEqual({ push: true });
    r.at += minutes(3);
    const held = await r.requests.push(made.id);
    expect(held).toMatchObject({ push: false, reason: 'capped' });
    expect(JSON.stringify(await r.rig.service().child(made.id, 'messages'))).toContain('push skipped');
    r.at += minutes(8);
    expect(await r.requests.push(made.id)).toEqual({ push: true });
    r.at -= minutes(11);
  });

  test('the cap is per cause, across Requests of the same problem', async () => {
    const first = await raise({ key: 'k-cause' });
    expect(await r.requests.push(first.id)).toEqual({ push: true });
    await r.requests.end('warden', first.id, 'cleared', { requestId: rid() });
    const second = await raise({ key: 'k-cause' });
    expect(second.id).not.toBe(first.id);
    expect(await r.requests.push(second.id)).toMatchObject({ push: false, reason: 'capped' });
    const other = await raise({ key: 'k-cause-2' });
    expect(await r.requests.push(other.id)).toEqual({ push: true });
  });

  test('a code and the four loudest kinds skip the cap', async () => {
    for (const cause of ['code', 'daemon-down', 'disk-full', 'unknown-device'] as const) {
      const made = await raise({ key: `k-loud-${cause}`, request: { cause } });
      expect(await r.requests.push(made.id)).toEqual({ push: true });
      expect(await r.requests.push(made.id)).toEqual({ push: true });
    }
  });

  test('a Request that has expired or ended is never pushed', async () => {
    const made = await raise({ key: 'k-dead' });
    r.at += minutes(11);
    expect(await r.requests.push(made.id)).toEqual({ push: false, reason: 'ended' });
    await r.requests.expireDue();
    expect(await r.requests.push(made.id)).toEqual({ push: false, reason: 'ended' });
    r.at -= minutes(11);
  });
});

describe('a risky yes needs a match', () => {
  test('the yes is refused without the typed match or with a wrong one, and accepted with it; the other option needs none', async () => {
    const reply = (id: string, etag: string, choice: string, match?: string) =>
      r.send('POST', `/v1/agendas/${id}/answer`, human, {
        etag,
        reply: { type: 'choice', choice, ...(match === undefined ? {} : { match }) },
      });
    const made = await raise({ key: 'k-match', request: { match: { yes: 'allow', text: 'feature/x' } } });
    expect(await agenda(made.id)).toMatchObject({ request: { match: { yes: 'allow', text: 'feature/x' } } });
    const bare = await reply(made.id, made.etag, 'allow');
    expect([bare.status, bare.body]).toEqual([400, expect.stringContaining('type feature/x exactly')]);
    expect((await reply(made.id, made.etag, 'allow', 'feature/y')).status).toBe(400);
    expect((await reply(made.id, made.etag, 'allow', 'feature/x')).status).toBe(200);
    const no = await raise({ key: 'k-match-2', request: { match: { yes: 'allow', text: 'feature/x' } } });
    expect((await reply(no.id, no.etag, 'deny')).status).toBe(200);
  });
});

describe('what a race or a retry leaves alone', () => {
  /** A rig whose store writes a row of its own first, as another writer would between this service's read and its write. */
  const racing = async (before: (id: number) => Promise<void>) => {
    const real = r.rig.store();
    const store = new Proxy(real, {
      get: (target, key) =>
        key === 'commit'
          ? async (mutation: Parameters<typeof real.commit>[0]) => {
              const ask = /A([0-9]+)/u.exec(JSON.stringify(mutation.changes ?? []));
              if (ask !== null) await before(Number(ask[1]));
              return await real.commit(mutation);
            }
          : Reflect.get(target, key, target) instanceof Function
            ? (Reflect.get(target, key, target) as (...a: unknown[]) => unknown).bind(target)
            : Reflect.get(target, key, target),
    });
    return new RequestsService({
      store,
      topics: r.topics,
      asks: r.rig.service(),
      lineage: { isLeadOf: async (lead, ferret) => r.rig.leads.get(ferret) === lead },
      clock: { now: () => r.iso() },
      publish: { changed: () => undefined, answered: () => undefined },
    });
  };
  const moved = (id: number) =>
    r.rig.db().mutate({
      request: { caller: 'test', requestId: `moved-${id}-${rid()}`, digest: 'x', result: '{}' },
      statements: [
        { sql: "UPDATE ask_requests SET request_json = request_json || ' ' WHERE ask_id = ?", params: [id] },
      ],
    });

  test('a join that somebody else moved first is refused, not lost', async () => {
    const first = await raise({ key: 'k-race-join' });
    const service = await racing(async id => void (await moved(id)));
    const input = {
      title: 'T',
      premise: 'P',
      round: CHOICE,
      request: { expiresAt: r.iso(minutes(10)), default: 'deny' as const, problemKey: 'k-race-join', yes: ['allow'] },
    };
    expect(await sentence(service.raise('warden', { ...input, waiting: 'f-x' }, { requestId: rid() }))).toContain(
      'changed while you joined',
    );
    expect(first.id).toMatch(/^A/u);
  });

  test('ending an answered Request that somebody else moved first is refused, not half ended', async () => {
    const first = await raise({ key: 'k-race-end' });
    expect(
      (
        await r.send('POST', `/v1/agendas/${first.id}/answer`, human, {
          etag: first.etag,
          reply: { type: 'choice', choice: 'allow' },
        })
      ).status,
    ).toBe(200);
    const service = await racing(async id => void (await moved(id)));
    expect(await sentence(service.end('warden', first.id, 'reset', { requestId: rid() }))).toContain(
      'changed while it was ended',
    );
  });

  describe('an end decides its outcome once, in the ask queue, on the state it finds there', () => {
    const NEVER = { expiresAt: 'never', default: 'wait-for-reset', cause: 'disk-full' } as const;
    /** An end whose turn in the ask's queue comes after `before` ran: what lands between its first read and its turn. */
    const endAfter = (before: () => Promise<unknown>) => {
      const real = r.rig.service();
      let ran = false;
      return new RequestsService({
        store: r.rig.store(),
        topics: r.topics,
        asks: {
          exclusive: async (ref, run) => {
            if (!ran) {
              ran = true;
              await before();
            }
            return await real.exclusive(ref, run);
          },
          settleOverdue: ref => real.settleOverdue(ref),
        },
        lineage: { isLeadOf: async (lead, ferret) => r.rig.leads.get(ferret) === lead },
        clock: { now: () => r.iso() },
        publish: { changed: () => undefined, answered: () => undefined },
      });
    };
    const answerIt = async (id: string, etag: string) =>
      await r.send('POST', `/v1/agendas/${id}/answer`, human, { etag, reply: { type: 'choice', choice: 'allow' } });

    test('one end: the answer wins the race, and the end then ends its cover', async () => {
      const first = await raise({ key: 'k-race-end-open', request: NEVER });
      const service = endAfter(async () => void (await answerIt(first.id, first.etag)));
      expect(await service.end('warden', first.id, 'reset', { requestId: rid() })).toEqual({ ended: true });
      expect((await agenda(first.id)).state).toBe('answered');
      // the yes no longer covers, nor does the next raise join it
      expect(await raise({ key: 'k-race-end-open', request: NEVER })).toMatchObject({ joined: false, covered: false });
      expect(await service.end('warden', first.id, 'reset', { requestId: rid() })).toMatchObject({ ended: false });
    });

    test('somebody else closing it first is said, not claimed', async () => {
      const first = await raise({ key: 'k-race-end-closed', request: NEVER });
      const service = endAfter(
        async () =>
          void (await r.rig.service().close('warden', first.id, { reason: 'withdrawn' }, { requestId: rid() })),
      );
      expect(await service.end('warden', first.id, 'reset', { requestId: rid() })).toEqual({
        ended: false,
        reason: expect.stringContaining('already dismissed'),
      });
    });

    test('two concurrent ends: one says ended, the other says it already ended and why', async () => {
      const first = await raise({ key: 'k-race-end-two', request: NEVER });
      const both = await Promise.all([
        r.requests.end('warden', first.id, 'reset', { requestId: rid() }),
        r.requests.end('warden', first.id, 'cleared', { requestId: rid() }),
      ]);
      expect(both[0]).toEqual({ ended: true });
      expect(both[1]).toEqual({ ended: false, reason: expect.stringContaining('already ended (reset)') });
      expect((await agenda(first.id)).state).toBe('dismissed');
    });

    test('two concurrent ends of an answered Request: one ends its cover, the other says it already ended', async () => {
      const first = await raise({ key: 'k-race-end-two-answered', request: NEVER });
      expect((await answerIt(first.id, first.etag)).status).toBe(200);
      const both = await Promise.all([
        r.requests.end('warden', first.id, 'reset', { requestId: rid() }),
        r.requests.end('warden', first.id, 'cleared', { requestId: rid() }),
      ]);
      expect(both.filter(done => done.ended)).toHaveLength(1);
      expect(both.find(done => !done.ended)).toMatchObject({ reason: expect.stringContaining('already ended') });
    });

    test('an end that races a new agenda round reports what it did: the round reopened it, so the end closed it', async () => {
      const first = await raise({ key: 'k-race-end-round', request: NEVER });
      expect((await answerIt(first.id, first.etag)).status).toBe(200);
      const read = await agenda(first.id);
      const service = endAfter(async () => {
        await r.topics.replaceAgenda(
          'warden',
          first.id,
          {
            etag: read.etag,
            agenda: {
              title: read.agenda.title,
              topic: read.topic,
              premise: 'P',
              whereWeAre: 'W',
              rounds: [CHOICE, CHOICE],
            },
          } as never,
          { requestId: rid() },
        );
      });
      expect(await service.end('warden', first.id, 'reset', { requestId: rid() })).toEqual({ ended: true });
      // it left the owner's stack: ended means ended
      expect((await agenda(first.id)).state).toBe('dismissed');
      expect((await r.requests.list()).map(row => row.id)).not.toContain(first.id);
      expect(await r.requests.push(first.id)).toMatchObject({ push: false, reason: 'ended' });
    });

    test('a Request that ended cannot be reopened by a new round', async () => {
      const first = await raise({ key: 'k-race-end-terminal', request: NEVER });
      expect((await answerIt(first.id, first.etag)).status).toBe(200);
      expect(await r.requests.end('warden', first.id, 'reset', { requestId: rid() })).toEqual({ ended: true });
      const read = await agenda(first.id);
      expect(
        await sentence(
          r.topics.replaceAgenda(
            'warden',
            first.id,
            {
              etag: read.etag,
              agenda: {
                title: read.agenda.title,
                topic: read.topic,
                premise: 'P',
                whereWeAre: 'W',
                rounds: [CHOICE, CHOICE],
              },
            } as never,
            { requestId: rid() },
          ),
        ),
      ).toContain('that Request ended (reset)');
    });
  });

  describe('a raise that would be refused as a new Request never joins an existing one', () => {
    test('a no-expiry choice naming a yes the round does not offer is refused instead of joining', async () => {
      const first = await raise({
        key: 'k-join-unfit',
        request: { expiresAt: 'never', default: 'wait-for-reset', cause: 'disk-full' },
      });
      const unfit = {
        title: 'Disk full',
        premise: 'P',
        round: CHOICE,
        request: {
          expiresAt: 'never' as const,
          default: 'wait-for-reset' as const,
          cause: 'disk-full' as const,
          problemKey: 'k-join-unfit',
          yes: ['missing'],
        },
      };
      // as a new Request it is refused (its yes is not an option of the round); the same words must not join
      expect(await sentence(r.requests.raise('warden', unfit as never, { requestId: rid() }))).toContain(
        'the yes option missing is not an option',
      );
      expect(
        await sentence(
          r.requests.create(
            'warden',
            {
              agenda: {
                title: 'T',
                topic: (await agenda(first.id)).topic,
                premise: 'P',
                whereWeAre: 'W',
                rounds: [CHOICE],
              },
              request: { ...unfit.request, place: 'request' },
            } as never,
            { requestId: rid() },
          ),
        ),
      ).toContain('the yes option missing is not an option');
      expect((await r.requests.list()).find(row => row.id === first.id)?.waiting).toBe(1);
    });
  });

  test('a promotion that somebody else moved first is refused; a retry of the one that landed is the same promotion', async () => {
    r.rig.leads.set('f-sub-2', 'f-lead-2');
    const topic = bodyOf(
      await r.send('POST', '/v1/topics', agentIn('f-sub-2'), { topic: { title: 'T', premise: 'P', tabs: [] } }),
    ) as { id: string };
    const make = async (title: string) =>
      (
        bodyOf(
          await r.send('POST', '/v1/agendas', agentIn('f-sub-2'), {
            agenda: { title, topic: topic.id, premise: 'P', whereWeAre: 'W', rounds: [CHOICE] },
          }),
        ) as { id: string }
      ).id;
    const fields = (key: string) => ({
      expiresAt: r.iso(minutes(60)),
      default: 'park' as const,
      problemKey: key,
      yes: ['allow'],
    });
    const racer = await racing(async id => {
      await r.rig.db().mutate({
        request: { caller: 'test', requestId: `bump-${id}-${rid()}`, digest: 'x', result: '{}' },
        statements: [{ sql: 'UPDATE asks SET version = version + 1 WHERE id = ?', params: [id] }],
      });
    });
    const lost = await make('Raced');
    expect(
      await sentence(racer.promote('f-lead-2', lost as never, { request: fields('k-lost') }, { requestId: rid() })),
    ).toContain('changed while you promoted');
    const landed = await make('Landed');
    const meta = { requestId: rid() };
    const once = await r.requests.promote('f-lead-2', landed as never, { request: fields('k-landed') }, meta);
    expect(await r.requests.promote('f-lead-2', landed as never, { request: fields('k-landed') }, meta)).toEqual(once);
    expect(
      await sentence(r.requests.promote('f-lead-2', landed as never, { request: fields('k-other') }, meta)),
    ).toContain('already used');
    // Its default is applied for the ferret that raised it: the expiry tells it in its own terminal (one delivery).
    r.at += minutes(61);
    expect(await r.requests.expireDue()).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(await r.rig.service().child(landed as never, 'messages'))).toContain(
      'expired: park was used',
    );
    r.at -= minutes(61);
  });
});

describe('a Request that never expires', () => {
  const never: Partial<RequestInput> = { expiresAt: 'never', default: 'wait-for-reset', cause: 'disk-full' };
  const DAY = 24 * 60 * minutes(60);

  test('is raised by a daemon part with no instant; the read says never, and the push has no end', async () => {
    const made = await raise({ key: 'k-never-read', request: { ...never, cause: 'disk-full' } });
    expect((await agenda(made.id)).request).toMatchObject({
      expiresAt: 'never',
      pushUntil: 'never',
      default: 'wait-for-reset',
      cause: 'disk-full',
    });
  });

  test('is never expired: no sweep, however late, applies a default or moves it out of the Requests', async () => {
    const made = await raise({ key: 'k-never-sweep', request: never });
    r.at += 400 * DAY;
    expect(await r.requests.expireDue()).toBe(0);
    expect(await feed(made.id)).toEqual([]);
    expect((await agenda(made.id)).request.expired).toBeUndefined();
    expect((await r.requests.list()).map(row => row.id)).toContain(made.id);
    r.at -= 400 * DAY;
  });

  test('is listed after every dated Request, and a second raise of its problem joins it', async () => {
    const forever = await raise({ key: 'k-never-order', request: never });
    const dated = await raise({ key: 'k-never-dated', request: { expiresAt: r.iso(minutes(90)) } });
    const ids = (await r.requests.list()).map(row => row.id);
    expect(ids.indexOf(dated.id)).toBeLessThan(ids.indexOf(forever.id));
    const again = await raise({ key: 'k-never-order', request: never }, 'warden');
    expect(again).toMatchObject({ joined: true, id: forever.id });
  });

  test('is refused with any default but wait-for-reset, and outside the Requests', async () => {
    expect(
      await sentence(
        raise({ key: 'k-never-deny', request: { expiresAt: 'never', default: 'deny', cause: 'disk-full' } }),
      ),
    ).toContain('wait-for-reset');
    expect(await sentence(raise({ key: 'k-never-inbox', request: { ...never, place: 'inbox' } }))).toContain(
      'place: request',
    );
  });

  test('a fixed part may leave the expiry out: the daemon stores never; any other Request must name an instant', async () => {
    const quiet = { default: 'wait-for-reset' as const, cause: 'disk-full' as const };
    const made = await raise({ key: 'k-never-omit', request: { ...quiet, expiresAt: undefined } });
    expect((await agenda(made.id)).request).toMatchObject({ expiresAt: 'never', pushUntil: 'never' });
    expect(await raise({ key: 'k-never-omit', request: { ...quiet, expiresAt: undefined } })).toMatchObject({
      joined: true,
      id: made.id,
    });
    expect(await sentence(raise({ key: 'k-omit-deny', request: { default: 'deny', expiresAt: undefined } }))).toContain(
      'expiresAt',
    );
    expect(
      await sentence(raise({ key: 'k-omit-inbox', request: { ...quiet, place: 'inbox', expiresAt: undefined } })),
    ).toContain('expiresAt');
  });

  test('only the no-expiry kinds: a code from the logins part, or a plain other, names an instant even from a fixed part', async () => {
    for (const request of [
      { cause: 'code', default: 'wait-for-reset', expiresAt: undefined },
      { cause: 'code', default: 'wait-for-reset', expiresAt: 'never' },
      { cause: 'other', default: 'wait-for-reset', expiresAt: 'never' },
    ] as const)
      expect(await sentence(raise({ key: 'k-kind-code', request }, 'logins'))).toContain('names when it ends');
    // a kind the spec names may, from a part that raises it
    const kept = await raise({
      key: 'k-kind-warden',
      request: { default: 'wait-for-reset', kind: 'warden-retry', expiresAt: undefined },
    });
    expect((await agenda(kept.id)).request).toMatchObject({ expiresAt: 'never', kind: 'warden-retry' });
  });

  test('a raise that would be refused as a new Request never joins one', async () => {
    const first = await raise({ key: 'k-never-join', request: never });
    const stack = async () => (await r.requests.list()).find(row => row.id === first.id)?.waiting;
    expect(await stack()).toBe(1);
    for (const request of [
      { expiresAt: 'never', default: 'deny', cause: 'disk-full' },
      { ...never, place: 'inbox' },
    ] as const)
      expect(await sentence(raise({ key: 'k-never-join', request, waiting: 'f-other' }))).toMatch(
        /wait-for-reset|place: request/u,
      );
    expect(await stack()).toBe(1);
  });

  test('a ferret raise or a lead promotion may not say never, nor leave the expiry out', async () => {
    const topic = bodyOf(
      await r.send('POST', '/v1/topics', agentIn('f-nv'), { topic: { title: 'T', premise: 'P', tabs: [] } }),
    ) as { id: string };
    const make = async (request?: object) =>
      await r.send('POST', '/v1/agendas', agentIn('f-nv'), {
        agenda: { title: 'Ferret', topic: topic.id, premise: 'P', whereWeAre: 'W', rounds: [GOT_IT] },
        ...(request === undefined ? {} : { request }),
      });
    for (const request of [
      { expiresAt: 'never', default: 'wait-for-reset', problemKey: 'k-f-never', place: 'inbox' },
      { default: 'wait-for-reset', problemKey: 'k-f-omit', place: 'inbox' },
    ]) {
      const refused = await make(request);
      expect([refused.status, refused.body]).toEqual([400, expect.stringContaining('a ferret names when')]);
    }
    // and a day is still what a ferret's own raise may be kept at
    const kept = bodyOf(
      await make({ expiresAt: r.iso(400 * DAY), default: 'park', problemKey: 'k-f-day', place: 'inbox' }),
    ) as { id: string };
    expect((await agenda(kept.id)).request.expiresAt).toBe(r.iso(24 * minutes(60)));
    // a lead's promotion
    r.rig.leads.set('f-nv', 'f-nv-lead');
    const bare = bodyOf(await make()) as { id: string };
    for (const request of [
      { expiresAt: 'never', default: 'wait-for-reset', problemKey: 'k-p-never' },
      { default: 'wait-for-reset', problemKey: 'k-p-omit' },
    ]) {
      const refused = await r.send('POST', `/v1/agendas/${bare.id}/promote`, agentIn('f-nv-lead'), { request });
      expect([refused.status, refused.body]).toEqual([400, expect.stringContaining('a ferret names when')]);
    }
  });

  test('ends with its cause like any Request, by its raiser or the owner', async () => {
    const made = await raise({ key: 'k-never-end', request: never });
    const ended = await r.send('POST', `/v1/requests/${made.id}/end`, human, { reason: 'resolved' });
    expect(ended.status).toBe(200);
    expect(await agenda(made.id)).toMatchObject({ state: 'dismissed' });
  });
});
