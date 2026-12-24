/**
 * Review round 1 of the Requests (PR 3760), over real SQLite: WHICH options are a yes, who answers a Request, what a promotion and a
 * late allow may do, and the races around expiry. Each case is a class, not the probe that found it.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RequestInput, RequestRaiseInput } from '../../../../contract/v2/index.ts';
import { agentIn, human } from '../routes/support.ts';
import { CHOICE, GOT_IT, bodyOf, minutes, type RequestsRig, requestsRig } from './support.ts';

let r: RequestsRig;
let seq = 0;
const rid = (): string => {
  seq += 1;
  return `r1-${seq}`;
};
beforeAll(async () => {
  r = await requestsRig({ applyDeadlineMs: 60 });
});
afterAll(async () => await r.dispose());

const raise = (
  over: { key: string; request?: Partial<RequestInput>; waiting?: string; round?: RequestRaiseInput['round'] },
  caller = 'warden',
) =>
  r.requests.raise(
    caller,
    {
      title: 'Allow force-push?',
      premise: 'P',
      round: over.round ?? CHOICE,
      request: {
        expiresAt: r.iso(minutes(10)),
        default: 'deny',
        problemKey: over.key,
        yes: ['allow'],
        ...over.request,
      },
      ...(over.waiting === undefined ? {} : { waiting: over.waiting }),
    } as RequestRaiseInput,
    { requestId: rid() },
  );
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const read = async (id: string) => bodyOf(await r.send('GET', `/v1/agendas/${id}`, human)) as any;
const answer = (id: string, etag: string, reply: object, who: object = human) =>
  r.send('POST', `/v1/agendas/${id}/answer`, who, { etag, reply });
const feed = async (id: string) =>
  (
    await r.rig
      .service()
      .view('warden')
      .answers({ ask: id as never })
  ).rows;
const sentence = async (call: Promise<unknown>): Promise<string> => {
  try {
    await call;
    return '';
  } catch (error) {
    return (error as Error).message;
  }
};
/** A ferret's own topic and an Inbox agenda on it, optionally with Request fields. */
const inboxRaise = async (ferret: string, key: string, request?: object, rounds: unknown[] = [CHOICE]) => {
  const topic = bodyOf(
    await r.send('POST', '/v1/topics', agentIn(ferret), { topic: { title: 'T', premise: 'P', tabs: [] } }),
  ) as { id: string };
  return await r.send('POST', '/v1/agendas', agentIn(ferret), {
    agenda: { title: 'Login', topic: topic.id, premise: 'P', whereWeAre: 'W', rounds },
    ...(request === undefined
      ? {}
      : { request: { expiresAt: r.iso(minutes(30)), default: 'park', problemKey: key, yes: ['allow'], ...request } }),
  });
};
const promote = (lead: string, id: string, request: object) =>
  r.send('POST', `/v1/agendas/${id}/promote`, agentIn(lead), {
    request: { expiresAt: r.iso(minutes(60)), default: 'deny', problemKey: `p-${rid()}`, yes: ['allow'], ...request },
  });

describe('which options are a yes (class: an expiry or a refusal never reads as a yes)', () => {
  test('a default that is a yes option is refused at the raise, the promotion and every later round write', async () => {
    expect(await sentence(raise({ key: 'k-y1', request: { default: 'use-option:allow' } }))).toContain(
      'never says yes',
    );
    expect(await sentence(raise({ key: 'k-y2', request: { yes: undefined } }))).toContain(
      'names which options are a yes',
    );
    expect(
      await sentence(raise({ key: 'k-y3', request: { yes: ['allow', 'deny'], default: 'use-option:deny' } })),
    ).toContain('never says yes');
    // the same refusals through the route a ferret raises by
    const bad = await inboxRaise('f-y', 'k-y4', { default: 'use-option:allow' });
    expect([bad.status, bad.body]).toEqual([400, expect.stringContaining('never says yes')]);
    // promotion
    r.rig.leads.set('f-y5', 'f-y5-lead');
    const made = bodyOf(await inboxRaise('f-y5', 'k-y5')) as { id: string };
    const refused = await promote('f-y5-lead', made.id, { default: 'use-option:allow' });
    expect([refused.status, refused.body]).toEqual([400, expect.stringContaining('never says yes')]);
    expect((await promote('f-y5-lead', made.id, { default: 'use-option:deny' })).status).toBe(200);
    // a round the raiser writes later keeps the options and the yes list the Request names
    const fresh = await read(made.id);
    const write = (action: unknown) =>
      r.topics.replaceAgenda(
        'f-y5',
        made.id as never,
        {
          etag: fresh.etag,
          agenda: {
            title: fresh.agenda.title,
            topic: fresh.topic,
            premise: 'P',
            whereWeAre: 'W',
            rounds: [{ action, after: 'A' }],
          },
        } as never,
        { requestId: rid() },
      );
    const only = {
      type: 'choice',
      options: [
        { id: 'allow', label: 'Allow' },
        { id: 'later', label: 'Later' },
      ],
      recommended: 'allow',
      why: 'W.',
    };
    expect(await sentence(write(only))).toContain('use-option:deny is not an option');
    expect(await sentence(write({ type: 'got-it' }))).toContain('use-option:deny is not an option');
    const noAllow = {
      type: 'choice',
      options: [
        { id: 'deny', label: 'Deny' },
        { id: 'later', label: 'Later' },
      ],
      recommended: 'deny',
      why: 'W.',
    };
    expect(await sentence(write(noAllow))).toContain('yes option allow');
    const ok = {
      ...CHOICE.action,
      options: [...(CHOICE.action as { options: unknown[] }).options, { id: 'later', label: 'Later' }],
    };
    expect(await sentence(write(ok))).toBe('');
  });

  test('covered is true only after the owner chose a yes option', async () => {
    const outcome = async (key: string, reply: object | 'end', round = CHOICE): Promise<boolean> => {
      const first = await raise({ key, round, request: round === CHOICE ? {} : { yes: undefined } });
      if (reply === 'end') await r.send('POST', `/v1/requests/${first.id}/end`, human, { reason: 'cleared' });
      else expect((await answer(first.id, first.etag, reply)).status).toBe(200);
      return (await raise({ key, round, waiting: 'f-late', request: round === CHOICE ? {} : { yes: undefined } }))
        .covered;
    };
    expect(await outcome('k-c-allow', { type: 'choice', choice: 'allow' })).toBe(true);
    expect(await outcome('k-c-deny', { type: 'choice', choice: 'deny' })).toBe(false);
    expect(await outcome('k-c-dismiss', 'end')).toBe(false);
    expect(await outcome('k-c-gotit', { type: 'got-it' }, GOT_IT)).toBe(false);
  });

  test('an expiry never yields an allow: the default that names a yes is refused, the one that does not expires to deny', async () => {
    expect(await sentence(raise({ key: 'k-nev-1', request: { default: 'use-option:allow' } }))).not.toBe('');
    const made = await raise({ key: 'k-nev-2', request: { default: 'use-option:deny' } });
    r.at += minutes(11);
    await r.requests.expireDue();
    const acts = await feed(made.id);
    expect(JSON.stringify(acts)).toContain('"choice":"deny"');
    expect(JSON.stringify(acts)).not.toContain('"choice":"allow"');
    r.at -= minutes(11);
  });

  test('the Request reads back its yes options, and the stack its undo note', async () => {
    const made = await raise({ key: 'k-read', request: { undo: 'Revoke it in Settings', yes: ['allow'] } });
    expect((await read(made.id)).request).toMatchObject({ yes: ['allow'] });
    const row = (await r.requests.list()).find(each => each.id === made.id);
    expect(row?.undo).toBe('Revoke it in Settings');
    const plain = await raise({ key: 'k-read-2' });
    expect((await r.requests.list()).find(each => each.id === plain.id)).not.toHaveProperty('undo');
  });
});

describe('only the owner answers a Request (class: a lead acts on its sub-ferret, never for the owner)', () => {
  test('a lead cannot answer or snooze a Request it promoted; the owner can', async () => {
    r.rig.leads.set('f-o1', 'f-o1-lead');
    const made = bodyOf(await inboxRaise('f-o1', 'k-o1')) as { id: string };
    const promoted = bodyOf(await promote('f-o1-lead', made.id, {})) as { etag: string };
    const reply = { type: 'choice', choice: 'allow' };
    const lead = await answer(made.id, promoted.etag, reply, agentIn('f-o1-lead'));
    expect([lead.status, lead.body]).toEqual([403, expect.stringContaining('A lead cannot answer a Request')]);
    const later = await answer(made.id, promoted.etag, { type: 'later' }, agentIn('f-o1-lead'));
    expect([later.status, later.body]).toEqual([403, expect.stringContaining('A lead cannot answer a Request')]);
    expect((await read(made.id)).state).toBe('open');
    expect((await answer(made.id, promoted.etag, { type: 'choice', choice: 'deny' })).status).toBe(200);
  });

  test('the owner answers one in the Requests', async () => {
    const made = await raise({ key: 'k-o2' });
    expect((await answer(made.id, made.etag, { type: 'choice', choice: 'deny' })).status).toBe(200);
  });

  test('a lead cannot answer an EXPIRED Request in the Inbox either; an unexpired Inbox raise is still its lead’s to answer', async () => {
    r.rig.leads.set('f-o3', 'f-o3-lead');
    const expiring = bodyOf(await inboxRaise('f-o3', 'k-o3', { expiresAt: r.iso(minutes(5)) })) as {
      id: string;
      etag: string;
    };
    const plain = bodyOf(await inboxRaise('f-o3', 'k-o3-plain', { expiresAt: r.iso(minutes(500)) })) as {
      id: string;
      etag: string;
    };
    expect((await answer(plain.id, plain.etag, { type: 'choice', choice: 'deny' }, agentIn('f-o3-lead'))).status).toBe(
      200,
    );
    r.at += minutes(6);
    await r.requests.expireDue();
    const fresh = await read(expiring.id);
    expect(fresh.request).toMatchObject({ place: 'inbox', expired: { default: 'park' } });
    const refused = await answer(expiring.id, fresh.etag, { type: 'choice', choice: 'deny' }, agentIn('f-o3-lead'));
    expect(refused.status).toBe(403);
    r.at -= minutes(6);
  });
});

describe('an expired Request (class: its default ran once; nothing raises it again by itself)', () => {
  test('promoting one is refused, so it never becomes a Request that does not expire', async () => {
    r.rig.leads.set('f-e1', 'f-e1-lead');
    const made = bodyOf(await inboxRaise('f-e1', 'k-e1', { expiresAt: r.iso(minutes(5)) })) as { id: string };
    r.at += minutes(6);
    expect(await r.requests.expireDue()).toBeGreaterThanOrEqual(1);
    const done = await promote('f-e1-lead', made.id, { problemKey: 'k-e1-again' });
    expect([done.status, done.body]).toEqual([
      409,
      expect.stringContaining('its default was already applied: raise it again'),
    ]);
    expect(
      (bodyOf(await r.send('GET', '/v1/requests', human)) as { rows: { id: string }[] }).rows.map(row => row.id),
    ).not.toContain(made.id);
    r.at -= minutes(6);
  });

  test('a late allow is recorded as ask-again for the raiser, never as a second act after the default; a late deny is plain', async () => {
    const made = await raise({ key: 'k-late-allow', request: { default: 'deny' }, waiting: 'api-fix' });
    r.at += minutes(11);
    await r.requests.expireDue();
    const expired = await read(made.id);
    expect((await answer(made.id, expired.etag, { type: 'choice', choice: 'allow' })).status).toBe(200);
    const acts = (await feed(made.id)).map(act => act.answer.effect);
    expect(acts).toEqual(['reject', 'ask-again']);
    expect(JSON.stringify(await feed(made.id))).not.toContain('"effect":"choose"');
    expect(JSON.stringify(await feed(made.id))).toContain('raise it again');
    // the raiser raises it afresh: a new Request, not a join of the one that ended
    const again = await raise({ key: 'k-late-allow' });
    expect([again.joined, again.id === made.id]).toEqual([false, false]);
    const other = await raise({ key: 'k-late-deny' });
    r.at += minutes(11);
    await r.requests.expireDue();
    const stale = await read(other.id);
    expect((await answer(other.id, stale.etag, { type: 'choice', choice: 'deny' })).status).toBe(200);
    expect((await feed(other.id)).map(act => act.answer.effect)).toEqual(['reject', 'choose']);
    r.at -= minutes(22);
  });

  test('a late allow with files is refused with a sentence before anything changes; without files it goes on as before', async () => {
    const made = await raise({ key: 'k-late-files', request: { default: 'deny' }, waiting: 'api-fix' });
    r.at += minutes(11);
    await r.requests.expireDue();
    const expired = await read(made.id);
    const att = `att_${'a'.repeat(64)}`;
    const refused = await r.send('POST', `/v1/agendas/${made.id}/answer`, human, {
      etag: expired.etag,
      reply: { type: 'choice', choice: 'allow' },
      attachmentIds: [att],
    });
    expect([refused.status, JSON.stringify(refused.body)]).toEqual([
      expect.any(Number),
      expect.stringContaining('came too late to carry files'),
    ]);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    // nothing was applied: only the default's own act is in the feed, and the same etag still answers
    expect((await feed(made.id)).map(act => act.answer.effect)).toEqual(['reject']);
    // ONE explicit request id for the recorded allow and for its replay, so the receipt replay is what is tested (the harness mints a fresh id otherwise)
    const same = { ...human, 'x-fy-request-id': 'late-allow-1' };
    const recorded = await r.send('POST', `/v1/agendas/${made.id}/answer`, same, {
      etag: expired.etag,
      reply: { type: 'choice', choice: 'allow' },
    });
    expect(recorded.status).toBe(200);
    expect((await feed(made.id)).map(act => act.answer.effect)).toEqual(['reject', 'ask-again']);
    // the SAME request id again with files (a replay of the recorded late allow) is refused before the replay, never answered yes without them
    const replay = await r.send('POST', `/v1/agendas/${made.id}/answer`, same, {
      etag: expired.etag,
      reply: { type: 'choice', choice: 'allow' },
      attachmentIds: [att],
    });
    expect(replay.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(replay.body)).toContain('came too late to carry files');
    r.at -= minutes(11);
  });

  test('the ask-again effect is the topics service’s alone: the generic answer verb refuses it', async () => {
    const made = await raise({ key: 'k-generic' });
    expect(
      (await r.send('POST', `/v1/asks/${made.id}/answer`, human, { effect: 'ask-again' })).status,
    ).toBeGreaterThanOrEqual(400);
  });
});

describe('the expiry waits for an answer being applied (class: no default after a yes)', () => {
  test('a round that is answering is skipped by the sweep; once the owner’s answer lands the default never follows it', async () => {
    let release = (): void => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    r.rig
      .service()
      .view('warden')
      .registerSource({ apply: async () => (await held, 'applied' as const) } as never);
    const made = await raise({ key: 'k-apply' });
    const slow = await answer(made.id, made.etag, { type: 'choice', choice: 'allow' });
    expect(slow.status).toBe(503);
    expect((await read(made.id)).answering).toBe(true);
    r.at += minutes(11);
    try {
      await r.requests.expireDue();
      expect(JSON.stringify(await feed(made.id))).not.toContain('expired:');
    } finally {
      release();
    }
    for (let tries = 0; tries < 5000 && (await read(made.id)).answering === true; tries += 1)
      await new Promise(resolve => setImmediate(resolve));
    expect((await read(made.id)).state).toBe('answered');
    await r.requests.expireDue();
    expect(JSON.stringify(await feed(made.id))).not.toContain('expired:');
    r.at -= minutes(11);
  });
});

describe('files on an answer that causes no delivery (class: refused before anything is applied)', () => {
  test('a Request has no ferret behind it to send files to: the answer with files is refused, the raiser’s apply never runs, the item stays open', async () => {
    let applied = 0;
    r.rig
      .service()
      .view('warden')
      .registerSource({
        apply: async () => {
          applied += 1;
          return 'applied' as const;
        },
      } as never);
    const made = await raise({ key: 'k-files-apply' });
    const att = `att_${'c'.repeat(64)}`;
    const refused = await r.send('POST', `/v1/agendas/${made.id}/answer`, human, {
      etag: made.etag,
      reply: { type: 'choice', choice: 'allow' },
      attachmentIds: [att],
    });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(refused.body)).toContain('no ferret behind it');
    expect(applied).toBe(0);
    expect((await read(made.id)).state).toBe('open');
    // the same answer without files still goes through its apply as before
    expect((await answer(made.id, made.etag, { type: 'choice', choice: 'allow' })).status).toBe(200);
    expect(applied).toBe(1);
  });
});

describe('who may join an open Request by its key (class: a stranger does not reach it)', () => {
  test('a stranger ferret’s raise is a new Inbox item; the raiser, a waiting ferret, its lead and a sign-in key join', async () => {
    const first = await raise({ key: 'k-join', waiting: 'f-party' });
    r.rig.leads.set('f-party', 'f-boss');
    const via = async (ferret: string, key: string) =>
      bodyOf(await inboxRaise(ferret, key, { expiresAt: r.iso(minutes(10)) })) as { id: string; joined?: boolean };
    const stranger = await via('f-stranger', 'k-join');
    expect([stranger.id === first.id, stranger.joined]).toEqual([false, false]);
    expect((await read(stranger.id)).request).toMatchObject({ place: 'inbox', waiting: ['f-stranger'] });
    expect((await read(first.id)).request.waiting).toEqual(['f-party']);
    expect((await via('f-party', 'k-join')).id).toBe(first.id);
    expect((await via('f-boss', 'k-join')).id).toBe(first.id);
    // a fixed part still joins the Request, not the stranger's item that shares its key
    expect((await raise({ key: 'k-join', waiting: 'f-more' })).id).toBe(first.id);
    // a sub-ferret of a waiting ferret is in its lineage; a sign-in is one per place and account, for any ferret
    r.rig.leads.set('f-helper', 'f-party');
    expect((await via('f-helper', 'k-join')).id).toBe(first.id);
    const signin = await raise({ key: 'signin:github.com:ana' });
    expect((await via('f-stranger', 'signin:github.com:ana')).id).toBe(signin.id);
  });
});

describe('ending a Request', () => {
  test('an answered one stops covering (round 2) and a closed one says nothing was ended; only its raiser or the owner may end it', async () => {
    const made = await raise({ key: 'k-end-1' });
    expect((await answer(made.id, made.etag, { type: 'choice', choice: 'deny' })).status).toBe(200);
    const done = await r.send('POST', `/v1/requests/${made.id}/end`, human, { reason: 'reset' });
    expect(done.status).toBe(200);
    expect(bodyOf(done) as unknown).toEqual({ ended: true });
    const open = await raise({ key: 'k-end-2' });
    await expect(r.requests.end('f-nobody', open.id, 'reset', { requestId: rid() })).rejects.toThrow();
    expect(bodyOf(await r.send('POST', `/v1/requests/${open.id}/end`, human, { reason: 'reset' })) as unknown).toEqual({
      ended: true,
    });
    expect(await r.requests.end('warden', raisedId(open.id), 'reset', { requestId: rid() })).toEqual({
      ended: false,
      reason: expect.stringContaining('already ended (reset)'),
    });
  });
});

const raisedId = (id: string) => id as never;
