/**
 * Review round 3 of the Requests (PR 3760), over real SQLite. The class is WHO MAY JOIN a keyed Request and so share the owner's yes (round 1:
 * ferret joiners; round 2: a part joining a ferret's raise; round 3: a part joining a LEAD-PROMOTED ferret row whose key the lead chose).
 * ONE RULE: a daemon part (and the owner's own path) joins only a row a daemon part raised; a ferret's row, promoted or not, never shares a yes
 * with a part, and on a key shared by design a ferret never joins ANOTHER ferret's row. Then the sweep: one dead raiser starves nobody's expiry.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RequestInput, RequestRaiseInput } from '../../../../contract/v2/index.ts';
import { SHARED_KEY_PROMOTION } from '../../../../contract/v2/index.ts';
import { setRequest } from '../../../../daemon/lib/requests/statements.ts';
import { agentIn, human } from '../routes/support.ts';
import { CHOICE, bodyOf, minutes, type RequestsRig, requestsRig } from './support.ts';

let r: RequestsRig;
let seq = 0;
const rid = (): string => `r3-${++seq}`;
beforeAll(async () => {
  r = await requestsRig({ applyDeadlineMs: 60 });
});
afterAll(async () => await r.dispose());

const partRaise = (
  caller: string,
  over: { title?: string; key: string; request?: Partial<RequestInput> },
): Promise<{ id: string; etag: string; joined: boolean; covered: boolean }> =>
  r.requests.raise(
    caller,
    {
      title: over.title ?? 'Allow npm publish?',
      premise: 'P',
      round: CHOICE,
      request: {
        expiresAt: r.iso(minutes(10)),
        default: 'deny',
        problemKey: over.key,
        yes: ['allow'],
        ...over.request,
      },
    } as RequestRaiseInput,
    { requestId: rid() },
  );
const signIn = (key: string) =>
  partRaise('logins', {
    title: 'Sign in to GitHub',
    key,
    request: { cause: 'code', default: 'wait-for-reset' },
  });
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const read = async (id: string) => bodyOf(await r.send('GET', `/v1/agendas/${id}`, human)) as any;
const yes = async (id: string) => {
  const seen = await read(id);
  return await r.send('POST', `/v1/agendas/${id}/answer`, human, {
    etag: seen.etag,
    reply: { type: 'choice', choice: 'allow' },
  });
};
const inboxRaise = async (ferret: string, key: string, title = 'Can I read the log?') => {
  const topic = bodyOf(
    await r.send('POST', '/v1/topics', agentIn(ferret), { topic: { title: 'T', premise: 'P', tabs: [] } }),
  ) as { id: string };
  return bodyOf(
    await r.send('POST', '/v1/agendas', agentIn(ferret), {
      agenda: { title, topic: topic.id, premise: 'P', whereWeAre: 'W', rounds: [CHOICE] },
      request: { expiresAt: r.iso(minutes(30)), default: 'park', problemKey: key, yes: ['allow'] },
    }),
  ) as { id: string; etag: string; joined?: boolean; covered?: boolean };
};
const promote = (lead: string, id: string, problemKey: string) =>
  r.send('POST', `/v1/agendas/${id}/promote`, agentIn(lead), {
    request: { expiresAt: r.iso(minutes(60 * 24)), default: 'deny', problemKey, yes: ['allow'] },
  });

describe('a part never shares a yes with a ferret’s row, promoted or not (class: who may join a keyed Request)', () => {
  test('P3: a lead promotes a ferret’s row onto the sign-in key: refused with a sentence, so the logins part raises its OWN Request, first in the stack, cause code', async () => {
    r.rig.leads.set('f-sub', 'f-lead');
    const item = await inboxRaise('f-sub', 'k-unrelated');
    const refused = await promote('f-lead', item.id, 'signin:github:owner');
    expect(refused.status).toBe(400);
    expect(JSON.stringify(bodyOf(refused))).toContain(SHARED_KEY_PROMOTION);
    const mine = await signIn('signin:github:owner');
    expect(mine).toMatchObject({ joined: false, covered: false });
    expect(mine.id).not.toBe(item.id);
    const [first] = await r.requests.list();
    expect(first).toMatchObject({ id: mine.id, title: 'Sign in to GitHub', cause: 'code' });
    expect((await yes(item.id)).status).toBe(200);
    expect(await signIn('signin:github:owner')).toMatchObject({ id: mine.id, joined: true, covered: false });
  });

  test('P3 on a row promoted BEFORE the refusal existed (a stored promotion on a sign-in key): the part still raises its own Request and the owner’s yes to it never covers the sign-in', async () => {
    r.rig.leads.set('f-old', 'f-old-lead');
    const item = await inboxRaise('f-old', 'k-old');
    expect((await promote('f-old-lead', item.id, 'k-old-promoted')).status).toBe(200);
    // the key is rewritten the way an older daemon would have stored it
    const stored = (await r.rig.store().one<{ request_json: string }>({
      sql: 'SELECT request_json FROM ask_requests WHERE ask_id = ?',
      params: [Number(item.id.slice(1))],
    })) as { request_json: string };
    const next = { ...JSON.parse(stored.request_json), problemKey: 'signin:github:legacy' };
    const done = await r.rig.store().commit({
      request: { caller: 'test', requestId: rid(), digest: 'd', result: '{}' },
      statements: [setRequest(Number(item.id.slice(1)), stored.request_json, next)],
    });
    expect(done.ok).toBe(true);
    const mine = await signIn('signin:github:legacy');
    expect(mine).toMatchObject({ joined: false, covered: false });
    expect(mine.id).not.toBe(item.id);
    expect((await yes(item.id)).status).toBe(200);
    expect(await signIn('signin:github:legacy')).toMatchObject({ id: mine.id, covered: false });
  });

  test('the same on any key a lead may choose: a promoted `warden:npm-publish` row never covers the Warden’s own Request', async () => {
    r.rig.leads.set('f-w', 'f-w-lead');
    const item = await inboxRaise('f-w', 'k-w', 'Read the build log?');
    expect((await promote('f-w-lead', item.id, 'warden:npm-publish')).status).toBe(200);
    const mine = await partRaise('warden', { key: 'warden:npm-publish' });
    expect(mine).toMatchObject({ joined: false, covered: false });
    expect(mine.id).not.toBe(item.id);
    // …and it is not put on the topic of the ferret's row either
    expect((await read(mine.id)).topic).not.toBe((await read(item.id)).topic);
    expect((await yes(item.id)).status).toBe(200);
    expect(await partRaise('warden', { key: 'warden:npm-publish' })).toMatchObject({ id: mine.id, covered: false });
    // both stay in the owner's hands: the part's Request is still on the stack
    expect((await r.requests.list()).map(each => each.id)).toContain(mine.id);
  });

  test('a promotion still refuses a key that a part’s Request or another promotion already holds in the Requests', async () => {
    r.rig.leads.set('f-h', 'f-h-lead');
    const first = await inboxRaise('f-h', 'k-h-1');
    const second = await inboxRaise('f-h', 'k-h-2');
    const third = await inboxRaise('f-h', 'k-h-3');
    const held = await partRaise('warden', { key: 'warden:held' });
    expect((await promote('f-h-lead', first.id, 'warden:held')).status).toBe(400);
    expect((await promote('f-h-lead', second.id, 'k-h-shared')).status).toBe(200);
    expect((await promote('f-h-lead', third.id, 'k-h-shared')).status).toBe(400);
    expect(held.joined).toBe(false);
  });
});

describe('on a key shared by design a ferret never joins ANOTHER ferret’s row (class: who may join)', () => {
  test('ferret B and ferret A on one sign-in key get two rows, and A’s yes never covers B; the logins part’s row is what B joins when it is first', async () => {
    const a = await inboxRaise('f-sa', 'signin:x');
    const b = await inboxRaise('f-sb', 'signin:x', 'Sign in to X?');
    expect(b.joined).toBeFalsy();
    expect(b.id).not.toBe(a.id);
    expect((await yes(a.id)).status).toBe(200);
    expect(b.covered).toBeFalsy();
    // the part raises its own; a third ferret joins THAT row (a shared key is shared with the logins part), not a ferret's
    const mine = await signIn('signin:x');
    expect(mine.joined).toBe(false);
    const c = await inboxRaise('f-sc', 'signin:x', 'Sign in to X too?');
    expect(c).toMatchObject({ id: mine.id, joined: true });
  });

  test('a ferret still joins the row of its own lineage on a shared key', async () => {
    r.rig.leads.set('f-ln-sub', 'f-ln-lead');
    const lead = await inboxRaise('f-ln-lead', 'signin:lineage');
    const sub = await inboxRaise('f-ln-sub', 'signin:lineage');
    expect(sub).toMatchObject({ id: lead.id, joined: true });
  });
});

describe('one dead raiser starves nobody’s expiry (class: the sweep)', () => {
  type Apply = () => Promise<'applied' | { readonly refused: string }>;
  const sources = new Map<string, { apply: Apply; calls: number }>();
  const source = (name: string, apply: Apply): void => {
    const entry = { apply, calls: 0 };
    sources.set(name, entry);
    r.rig
      .service()
      .view(name)
      .registerSource({
        apply: async () => {
          entry.calls += 1;
          return await entry.apply();
        },
      } as never);
  };
  const dead: Apply = () => new Promise(() => undefined);
  const stuck = async (caller: string, key: string, minutesLeft: number) => {
    const made = await partRaise(caller, { key, request: { expiresAt: r.iso(minutes(minutesLeft)) } });
    expect((await yes(made.id)).status).toBe(503);
    return made;
  };

  test('rounds stuck behind a raiser that never answers hold nothing back: the other Requests expire in the same sweep, and the dead raiser is asked once per sweep', async () => {
    source('warden', dead);
    source('board', async () => 'applied');
    const pile = [];
    for (let n = 0; n < 3; n += 1) pile.push(await stuck('warden', `k-dead-${n}`, 1 + n));
    const later = await partRaise('board', { key: 'k-live', request: { expiresAt: r.iso(minutes(9)) } });
    r.at += minutes(15);
    await r.requests.expireDue();
    expect(sources.get('warden')?.calls).toBe(4);
    expect((await read(later.id)).request.expired).toBeDefined();
    for (const each of pile) expect((await read(each.id)).answering).toBe(true);
    // the next sweep asks the dead raiser once more (one row, not the pile), and no stuck round is expired over its yes
    await r.requests.expireDue();
    expect(sources.get('warden')?.calls).toBe(5);
    for (const each of pile) expect((await read(each.id)).request.expired).toBeUndefined();
    r.at -= minutes(15);
  });

  test('a raiser whose `apply` throws refuses the overdue round: it is open again and the default applies once', async () => {
    source('accounts', dead);
    const made = await stuck('accounts', 'k-throws', 2);
    (sources.get('accounts') as { apply: Apply }).apply = () => Promise.reject(new Error('down'));
    r.at += minutes(15);
    await r.requests.expireDue();
    const seen = await read(made.id);
    expect(seen.answering).toBeFalsy();
    expect(seen.request.expired).toBeDefined();
    r.at -= minutes(15);
  });

  test('a raiser that no longer has an `apply` (re-registered without one) leaves its overdue round answering: nothing is asked, nothing expires over the yes', async () => {
    source('vault', dead);
    const made = await stuck('vault', 'k-mute', 2);
    r.rig
      .service()
      .view('vault')
      .registerSource({} as never);
    const before = sources.get('vault')?.calls;
    r.at += minutes(15);
    await r.requests.expireDue();
    expect(sources.get('vault')?.calls).toBe(before);
    expect((await read(made.id)).request.expired).toBeUndefined();
    expect((await read(made.id)).answering).toBe(true);
    r.at -= minutes(15);
  });
});
