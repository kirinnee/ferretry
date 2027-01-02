/**
 * Review round 2 of the Requests (PR 3760), over real SQLite. The class is OWNER AUTHORITY over what reaches the owner's Requests and what
 * covers a late joiner: a ferret's words never ride a daemon part's Request (nor the other way round), a stale row of a ferret holds no key
 * for long, a cause that ended stops covering, a lead cannot close the owner's question, and an answer left out never freezes the default.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { AppliedAnswer, RequestInput, RequestRaiseInput } from '../../../../contract/v2/index.ts';
import { agentIn, human } from '../routes/support.ts';
import { CHOICE, bodyOf, minutes, type RequestsRig, requestsRig } from './support.ts';

let r: RequestsRig;
let seq = 0;
const rid = (): string => {
  seq += 1;
  return `r2-${seq}`;
};
beforeAll(async () => {
  r = await requestsRig({ applyDeadlineMs: 60 });
});
afterAll(async () => await r.dispose());

const raise = (over: { key: string; request?: Partial<RequestInput>; waiting?: string }, caller = 'warden') =>
  r.requests.raise(
    caller,
    {
      title: 'Allow force-push?',
      premise: 'P',
      round: CHOICE,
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
/** A ferret's own topic and an Inbox agenda on it, carrying Request fields. */
const inboxRaise = async (ferret: string, key: string, request: object = {}) => {
  const topic = bodyOf(
    await r.send('POST', '/v1/topics', agentIn(ferret), { topic: { title: 'T', premise: 'P', tabs: [] } }),
  ) as { id: string };
  return bodyOf(
    await r.send('POST', '/v1/agendas', agentIn(ferret), {
      agenda: { title: 'Ferret ask', topic: topic.id, premise: 'P', whereWeAre: 'W', rounds: [CHOICE] },
      request: { expiresAt: r.iso(minutes(30)), default: 'park', problemKey: key, yes: ['allow'], ...request },
    }),
  ) as { id: string; etag: string; joined?: boolean };
};
const promote = (lead: string, id: string, request: object) =>
  r.send('POST', `/v1/agendas/${id}/promote`, agentIn(lead), {
    request: { expiresAt: r.iso(minutes(60)), default: 'deny', problemKey: `p-${rid()}`, yes: ['allow'], ...request },
  });

describe('what a part asks for a ferret is about that ferret', () => {
  test('its list and its chat have it, and that is no right: only the owner answers or closes it', async () => {
    const { id } = await raise({ key: 'k-about', waiting: 'f-about' });
    expect(await r.rig.service().row(id)).toMatchObject({
      about_kind: 'ferret',
      about_ref: 'f-about',
      from_ferret: null,
      raised_by: 'daemon',
    });
    const listed = await r.rig.service().find('agenda', { in: 'ferret:f-about', state: ['open'] });
    expect(listed.rows.map(row => row.id)).toEqual([id]);
    const { etag } = await read(id);
    const reply = { type: 'choice', choice: 'allow' };
    expect((await answer(id, etag, reply, agentIn('f-about'))).status).toBe(403);
    const close = r.rig.service().view('asks').close(id, { reason: 'dismissed' }, { requestId: rid(), by: 'f-about' });
    await expect(close).rejects.toThrow();
    expect(await r.rig.service().row(id)).toMatchObject({ state: 'open' });
    expect((await answer(id, etag, reply)).status).toBe(200);
  });

  test('one that no ferret waits for is the machine’s, as before', async () => {
    const { id } = await raise({ key: 'k-machine' });
    expect(await r.rig.service().row(id)).toMatchObject({ about_kind: 'machine', about_ref: null });
  });
});

describe('a ferret’s raise and a daemon part’s never join each other (class: owner authority over the stack and `covered`)', () => {
  test('the lookup SKIPS ferret rows and never stops at the first: older ferret rows, even more than the lookup lists, do not hide the part’s own', async () => {
    // 22 ferrets (each holds at most 20 open asks) each write the key before the part does: the part's Request is the 23rd with it.
    for (let n = 0; n < 22; n += 1) await inboxRaise(`f-crowd-${n}`, 'k-crowd');
    const mine = await raise({ key: 'k-crowd', waiting: 'api-fix' });
    expect(mine.joined).toBe(false);
    // …and the next raise of the problem finds it again, behind them all
    expect(await raise({ key: 'k-crowd', waiting: 'api-fix-2' })).toMatchObject({ id: mine.id, joined: true });
  });

  test('a ferret skips what it may not join and joins its own party’s Request behind it', async () => {
    const older = await inboxRaise('f-skip-a', 'k-skip');
    const mine = await raise({ key: 'k-skip', waiting: 'f-skip-b' });
    expect(mine.id).not.toBe(older.id);
    const joined = await inboxRaise('f-skip-b', 'k-skip', { expiresAt: r.iso(minutes(10)) });
    expect(joined).toMatchObject({ id: mine.id, joined: true });
  });

  test('a part joins no ferret row, promoted or not (round 3 re-rules the round-2 "a promoted row is joinable")', async () => {
    r.rig.leads.set('f-pj', 'f-pj-lead');
    const item = await inboxRaise('f-pj', 'k-pj');
    expect((await raise({ key: 'k-pj' })).id).not.toBe(item.id);
    expect((await promote('f-pj-lead', item.id, { problemKey: 'k-pj' })).status).toBe(400);
    const other = await inboxRaise('f-pj', 'k-pj-2');
    expect((await promote('f-pj-lead', other.id, { problemKey: 'k-pj-3' })).status).toBe(200);
    const mine = await raise({ key: 'k-pj-3', waiting: 'api-fix' });
    expect(mine).toMatchObject({ joined: false, covered: false });
    expect(mine.id).not.toBe(other.id);
  });

  test('a ferret squatting a key does not block its lead’s promotion of another ferret’s item that names it', async () => {
    r.rig.leads.set('f-sq', 'f-sq-lead');
    await inboxRaise('f-squatter', 'k-sq');
    const item = await inboxRaise('f-sq', 'k-sq-other');
    expect((await promote('f-sq-lead', item.id, { problemKey: 'k-sq' })).status).toBe(200);
  });
});

describe('a ferret’s raise waits at most a day (class: a stale row of a ferret holds no key for long)', () => {
  test('a year is kept at 24 hours; a shorter one is kept as it is; a lead’s promotion is capped too; a part’s is not', async () => {
    const year = await inboxRaise('f-cap', 'k-cap-year', { expiresAt: r.iso(minutes(60 * 24 * 365)) });
    expect((await read(year.id)).request.expiresAt).toBe(r.iso(minutes(60 * 24)));
    const short = await inboxRaise('f-cap', 'k-cap-short', { expiresAt: r.iso(minutes(90)) });
    expect((await read(short.id)).request.expiresAt).toBe(r.iso(minutes(90)));
    r.rig.leads.set('f-cap', 'f-cap-lead');
    const item = await inboxRaise('f-cap', 'k-cap-promote');
    expect((await promote('f-cap-lead', item.id, { expiresAt: r.iso(minutes(60 * 24 * 30)) })).status).toBe(200);
    expect((await read(item.id)).request.expiresAt).toBe(r.iso(minutes(60 * 24)));
    const part = await raise({ key: 'k-cap-part', request: { expiresAt: r.iso(minutes(60 * 24 * 7)) } });
    expect((await read(part.id)).request.expiresAt).toBe(r.iso(minutes(60 * 24 * 7)));
  });
});

describe('ending a Request stops its cover (class: an old yes covers nothing once its cause ended)', () => {
  test('an answered Request that ended no longer covers or takes a raise; a new cause with the key makes its own, and a second end says so', async () => {
    const made = await raise({ key: 'k-cover' });
    expect((await answer(made.id, made.etag, { type: 'choice', choice: 'allow' })).status).toBe(200);
    expect(await raise({ key: 'k-cover', waiting: 'f-c' })).toMatchObject({ id: made.id, joined: true, covered: true });
    const ended = await r.send('POST', `/v1/requests/${made.id}/end`, human, { reason: 'reset' });
    expect([ended.status, bodyOf(ended) as unknown]).toEqual([200, { ended: true }]);
    expect((await read(made.id)).request.ended).toMatchObject({ reason: 'reset' });
    const fresh = await raise({ key: 'k-cover' });
    expect(fresh).toMatchObject({ joined: false, covered: false });
    expect(fresh.id).not.toBe(made.id);
    expect(bodyOf(await r.send('POST', `/v1/requests/${made.id}/end`, human, { reason: 'reset' })) as unknown).toEqual({
      ended: false,
      reason: expect.stringContaining('already ended'),
    });
  });
});

describe('only the owner closes a Request the owner is asked (class: a lead acts on its sub-ferret, never for the owner)', () => {
  const dismiss = (id: string, by: string) =>
    r.rig
      .service()
      .view('asks')
      .close(id as never, { reason: 'dismissed' }, { requestId: rid(), by })
      .then(
        () => '',
        (error: Error) => error.message,
      );

  test('a lead cannot dismiss a promoted Request or an expired one; it still dismisses its sub-ferret’s plain Inbox ask; the owner can close any', async () => {
    r.rig.leads.set('f-cl', 'f-cl-lead');
    const promoted = await inboxRaise('f-cl', 'k-cl-1');
    expect((await promote('f-cl-lead', promoted.id, {})).status).toBe(200);
    expect(await dismiss(promoted.id, 'f-cl-lead')).toContain('A lead cannot close a Request');
    expect((await read(promoted.id)).state).toBe('open');
    const expiring = await inboxRaise('f-cl', 'k-cl-2', { expiresAt: r.iso(minutes(5)) });
    r.at += minutes(6);
    await r.requests.expireDue();
    expect(await dismiss(expiring.id, 'f-cl-lead')).toContain('A lead cannot close a Request');
    r.at -= minutes(6);
    const plain = await inboxRaise('f-cl', 'k-cl-3');
    expect(await dismiss(plain.id, 'f-cl-lead')).toBe('');
    expect(await dismiss(promoted.id, 'host')).toBe('');
    expect((await read(promoted.id)).state).toBe('dismissed');
    // an agenda that carries no Request fields is any lead's to dismiss, as before
    const topic = bodyOf(
      await r.send('POST', '/v1/topics', agentIn('f-cl'), { topic: { title: 'T', premise: 'P', tabs: [] } }),
    ) as { id: string };
    const bare = bodyOf(
      await r.send('POST', '/v1/agendas', agentIn('f-cl'), {
        agenda: { title: 'Bare', topic: topic.id, premise: 'P', whereWeAre: 'W', rounds: [CHOICE] },
      }),
    ) as { id: string };
    expect(await dismiss(bare.id, 'f-cl-lead')).toBe('');
  });
});

describe('a refusal and an expiry are never a yes (moved from the probe files)', () => {
  test('an owner NO covers nobody: a late joiner on that key is told it is not covered', async () => {
    const first = await raise({ key: 'k-no' });
    expect((await answer(first.id, first.etag, { type: 'choice', choice: 'deny' })).status).toBe(200);
    expect((await raise({ key: 'k-no', waiting: 'f-late' })).covered).toBe(false);
  });

  test('an expired inbox Request promoted never expires again and is never pushed', async () => {
    r.rig.leads.set('f-p2', 'f-p2-lead');
    const made = await inboxRaise('f-p2', 'k-p2', { expiresAt: r.iso(minutes(5)), default: 'park' });
    r.at += minutes(6);
    expect(await r.requests.expireDue()).toBe(1);
    const promoted = await promote('f-p2-lead', made.id, { expiresAt: r.iso(minutes(10)), problemKey: 'k-p2b' });
    await r.requests.push(made.id as never);
    r.at += minutes(11);
    await r.requests.expireDue();
    const stack = (bodyOf(await r.send('GET', '/v1/requests', human)) as { rows: { id: string }[] }).rows.map(
      x => x.id,
    );
    expect(promoted.status === 200 ? stack.includes(made.id) : false).toBe(false);
    r.at -= minutes(17);
  });
});

describe('an answer left out never freezes the default (class: a round answering for too long is settled in-process, as at a restart)', () => {
  type Apply = (applying: { readonly ask: string }) => Promise<AppliedAnswer>;
  let apply: Apply = async () => 'applied';
  let calls = 0;
  const source = () =>
    r.rig
      .service()
      .view('warden')
      .registerSource({
        apply: async (applying: { readonly ask: string }) => {
          calls += 1;
          return await apply(applying);
        },
      } as never);
  const stuckAnswer = async (key: string, request: Partial<RequestInput> = {}) => {
    apply = () => new Promise(() => undefined);
    source();
    const made = await raise({ key, request });
    expect((await answer(made.id, made.etag, { type: 'choice', choice: 'allow' })).status).toBe(503);
    expect((await read(made.id)).answering).toBe(true);
    return made;
  };

  test('past the apply deadline and a margin, the sweep settles it: the raiser lands the yes (no default follows it) …', async () => {
    const made = await stuckAnswer('k-ov-1');
    r.at += minutes(11);
    // the raiser still has not answered: the round stays answering and the next sweep asks again
    await r.requests.expireDue();
    expect((await read(made.id)).answering).toBe(true);
    expect(JSON.stringify(await feed(made.id))).not.toContain('expired:');
    apply = async () => 'applied';
    await r.requests.expireDue();
    expect((await read(made.id)).state).toBe('answered');
    expect(JSON.stringify(await feed(made.id))).not.toContain('expired:');
    r.at -= minutes(11);
  });

  test('… and a yes that says what came of it is a yes there too, never read as a refusal', async () => {
    const made = await stuckAnswer('k-ov-did');
    r.at += minutes(11);
    apply = async () => ({ did: 'Started: Wren' });
    await r.requests.expireDue();
    expect((await read(made.id)).state).toBe('answered');
    r.at -= minutes(11);
  });

  test('a Request that never expires is settled the same way (no default to apply, but its answering round is not left for ever)', async () => {
    calls = 0;
    const made = await stuckAnswer('k-ov-never', { expiresAt: 'never', default: 'wait-for-reset', cause: 'disk-full' });
    expect(calls).toBe(1);
    // young: left to its raiser
    r.at += 6_000;
    await r.requests.expireDue();
    expect(calls).toBe(1);
    r.at += minutes(11);
    // overdue, the raiser still silent: tried once, the round stays answering
    await r.requests.expireDue();
    expect(calls).toBe(2);
    expect((await read(made.id)).answering).toBe(true);
    apply = async () => 'applied';
    await r.requests.expireDue();
    expect((await read(made.id)).state).toBe('answered');
    expect(calls).toBe(3);
    expect(JSON.stringify(await feed(made.id))).not.toContain('expired:');
    r.at -= minutes(11) + 6_000;
  });

  test('one silent application does not starve the others: every overdue round of a Request that never expires is tried on its own', async () => {
    const never = { expiresAt: 'never', default: 'wait-for-reset', cause: 'disk-full' } as const;
    const first = await stuckAnswer('k-ov-never-a', never);
    const second = await stuckAnswer('k-ov-never-b', never);
    r.at += minutes(11);
    // the raiser can now apply the SECOND answer, and stays silent on the first
    apply = async applying => (applying.ask === second.id ? 'applied' : await new Promise<never>(() => undefined));
    calls = 0;
    await r.requests.expireDue();
    expect((await read(second.id)).state).toBe('answered');
    expect((await read(first.id)).answering).toBe(true);
    // the first is still retried, sweep after sweep
    const tried = calls;
    await r.requests.expireDue();
    expect(calls).toBeGreaterThan(tried);
    expect((await read(first.id)).answering).toBe(true);
    r.at -= minutes(11);
  });

  test('… or the raiser refuses it, the round is open again and the default applies, once', async () => {
    const made = await stuckAnswer('k-ov-2');
    r.at += minutes(11);
    apply = async () => ({ refused: 'not now' });
    await r.requests.expireDue();
    expect(JSON.stringify(await feed(made.id))).toContain('expired: deny was used');
    await r.requests.expireDue();
    expect((await feed(made.id)).filter(act => JSON.stringify(act).includes('expired:'))).toHaveLength(1);
    r.at -= minutes(11);
  });

  test('a young answer (inside the deadline and margin) is left to its raiser: the sweep does not apply it again', async () => {
    calls = 0;
    const made = await stuckAnswer('k-ov-3', { expiresAt: r.iso(5_000) });
    expect(calls).toBe(1);
    r.at += 6_000;
    await r.requests.expireDue();
    expect(calls).toBe(1);
    expect((await read(made.id)).answering).toBe(true);
    r.at -= 6_000;
  });
});
