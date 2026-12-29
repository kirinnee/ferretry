/**
 * The two acts of the Requests page that no other core route does, and the one list it reads: Later (for every Request, notices included),
 * put away (ONLY an ended login and a signed-out GitHub account) and the rows. The owner's alone, and refused on the server where the page
 * does not offer them. The reads are a stand-in over the store's own shapes: what is under test is the routes' rules.
 */
import { describe, expect, it } from 'bun:test';
import type { AskRow } from '../../../../contract/v2/index.ts';
import { requestRoutes, type RequestRows } from '../../../../daemon/lib/routes/request-routes.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

type Stored = { kind: AskRow['type']; raised_by: AskRow['raisedBy']; raiser: string; raise_key: string | null };

const STORED: Readonly<Record<string, Stored>> = {
  A1: { kind: 'notice', raised_by: 'daemon', raiser: 'logins', raise_key: 'logins.login-ended:example' },
  A2: {
    kind: 'notice',
    raised_by: 'daemon',
    raiser: 'git-accounts',
    raise_key: 'git-accounts.signed-out:example-user',
  },
  A3: { kind: 'notice', raised_by: 'daemon', raiser: 'accounts', raise_key: 'accounts.sign-in-approval:phone' },
  A4: { kind: 'notice', raised_by: 'daemon', raiser: 'accounts', raise_key: 'accounts.device-code:abcd' },
  A5: { kind: 'input', raised_by: 'daemon', raiser: 'vault', raise_key: 'vault.input:token' },
  A6: { kind: 'choice', raised_by: 'agent', raiser: 'ferret-1', raise_key: null },
  A7: { kind: 'notice', raised_by: 'daemon', raiser: 'logins', raise_key: 'logins.something-else:x' },
};

function rig() {
  const done: { act: string; ref: string; input: unknown; meta: unknown }[] = [];
  const asked: unknown[] = [];
  const reads: RequestRows = {
    find: async query => {
      asked.push(query);
      return { rows: [], next: null } as never;
    },
    row: async ref => STORED[ref],
    snooze: async (ref, input, meta) => void done.push({ act: 'snooze', ref, input, meta }),
    close: async (ref, input, meta) => void done.push({ act: 'close', ref, input, meta }),
    showButton: async (ref, meta) => void done.push({ act: 'show-button', ref, input: undefined, meta }),
  };
  const call = routeDispatcher({ ...requestRoutes({} as never, reads) });
  const post = (path: string, who: object, body: unknown) =>
    call({ method: 'POST', path, headers: who as never, body: JSON.stringify(body) });
  return { done, asked, post, call };
}

const FUTURE = '2027-01-01T09:00:00.000Z';

describe('Later, for every Request', () => {
  it('parks an ended login, an approval on the phone and a code (notices too) until the instant, and takes it back with null', async () => {
    const r = rig();
    for (const id of ['A1', 'A3', 'A4', 'A5']) {
      const response = await r.post(`/v1/requests/${id}/later`, human, { until: FUTURE });
      expect(response.status, id).toBe(200);
      expect(jsonBody(response)).toEqual({ later: FUTURE });
    }
    expect((await r.post('/v1/requests/A1/later', human, { until: null })).status).toBe(200);
    expect(
      r.done
        .filter(each => each.act === 'snooze')
        .map(each => [each.ref, (each.input as { until: string | null }).until]),
    ).toEqual([
      ['A1', FUTURE],
      ['A3', FUTURE],
      ['A4', FUTURE],
      ['A5', FUTURE],
      ['A1', null],
    ]);
  });

  it('refuses what is no Request (a ferret’s own question), an unknown id, a stranger and a body that is not an instant', async () => {
    const r = rig();
    expect((await r.post('/v1/requests/A6/later', human, { until: FUTURE })).status).toBe(409);
    expect((await r.post('/v1/requests/A99/later', human, { until: FUTURE })).status).toBe(404);
    expect((await r.post('/v1/requests/A1/later', agentIn('ferret-1'), { until: FUTURE })).status).toBe(404);
    expect((await r.post('/v1/requests/A1/later', human, { until: 'tomorrow' })).status).toBe(400);
    expect(r.done).toEqual([]);
  });
});

describe('put away', () => {
  it('closes an ended login and a signed-out GitHub account as dismissed, and says so', async () => {
    const r = rig();
    for (const id of ['A1', 'A2']) {
      const response = await r.post(`/v1/requests/${id}/put-away`, human, {});
      expect(response.status, id).toBe(200);
      expect(jsonBody(response)).toEqual({ putAway: true });
    }
    expect(r.done.map(each => [each.act, each.ref, each.input])).toEqual([
      ['close', 'A1', { reason: 'dismissed' }],
      ['close', 'A2', { reason: 'dismissed' }],
    ]);
  });

  it('refuses an approval on the phone, a device code, a code, a login notice of another kind and a ferret’s question: the ferret still waits for them', async () => {
    const r = rig();
    for (const id of ['A3', 'A4', 'A5', 'A6', 'A7'])
      expect((await r.post(`/v1/requests/${id}/put-away`, human, {})).status, id).toBe(409);
    expect((await r.post('/v1/requests/A99/put-away', human, {})).status).toBe(404);
    expect((await r.post('/v1/requests/A1/put-away', agentIn('ferret-1'), {})).status).toBe(404);
    expect(r.done).toEqual([]);
  });
});

describe('the button of a yes that rests', () => {
  it('is asked for by the owner alone: a ferret, and a daemon that gave the routes no reads, get a 404', async () => {
    const r = rig();
    expect((await r.post('/v1/agendas/A1/show-button', agentIn('ferret-1'), {})).status).toBe(404);
    expect(r.done).toEqual([]);
    expect(jsonBody(await r.post('/v1/agendas/A1/show-button', human, {}))).toEqual({ shown: true });
    expect(r.done).toMatchObject([{ act: 'show-button', ref: 'A1' }]);
    const bare = routeDispatcher({ ...requestRoutes({} as never) });
    expect(
      (await bare({ method: 'POST', path: '/v1/agendas/A1/show-button', headers: human as never, body: '{}' })).status,
    ).toBe(404);
  });
});

describe('the Requests page list', () => {
  it('is the owner’s alone, and asks for Requests only: the open ones waiting on him, and the ended ones newest first', async () => {
    const r = rig();
    const ok = await r.call({ method: 'GET', path: '/v1/requests/rows', headers: human as never });
    expect(ok.status).toBe(200);
    expect(jsonBody(ok)).toEqual({ open: [], later: [], ended: [] });
    expect(r.asked).toMatchObject([
      { requests: 'only', state: ['open'], in: 'me', sort: '-urgency' },
      { requests: 'only', state: ['open'], sort: '-at' },
      { requests: 'only', state: ['answered', 'dismissed'], sort: '-at' },
    ]);
    expect(
      (await r.call({ method: 'GET', path: '/v1/requests/rows', headers: agentIn('ferret-1') as never })).status,
    ).toBe(404);
  });

  it('lists a Request the owner parked in a Later group of its own (soonest back first), never among the open ones', async () => {
    const parked = (id: string, until: string) => ({ id, waiting: 'snoozed', snoozedUntil: until, state: 'open' });
    const reads: RequestRows = {
      find: async query =>
        ((query as { in?: string }).in === 'me'
          ? { rows: [{ id: 'A1', waiting: 'owner', state: 'open' }], next: null }
          : {
              rows: [
                { id: 'A1', waiting: 'owner', state: 'open' },
                parked('A9', '2027-01-03T09:00:00.000Z'),
                { id: 'A5', waiting: 'ferret', state: 'open' },
                parked('A8', '2027-01-02T09:00:00.000Z'),
              ],
              next: null,
            }) as never,
      row: async () => undefined,
      snooze: async () => undefined,
      close: async () => undefined,
      showButton: async () => undefined,
    };
    const call = routeDispatcher({ ...requestRoutes({} as never, reads) });
    const body = jsonBody(await call({ method: 'GET', path: '/v1/requests/rows', headers: human as never })) as {
      open: { id: string }[];
      later: { id: string }[];
    };
    expect(body.open.map(row => row.id)).toEqual(['A1']);
    expect(body.later.map(row => row.id)).toEqual(['A8', 'A9']);
  });

  it('says there are more open Requests than one read gives, when the store says the list goes on', async () => {
    const reads: RequestRows = {
      find: async () => ({ rows: [], next: 'more' }) as never,
      row: async () => undefined,
      snooze: async () => undefined,
      close: async () => undefined,
      showButton: async () => undefined,
    };
    const call = routeDispatcher({ ...requestRoutes({} as never, reads) });
    const response = await call({ method: 'GET', path: '/v1/requests/rows', headers: human as never });
    expect(jsonBody(response)).toMatchObject({ moreOpen: true });
  });

  it('is not there at all where the daemon gave the routes no reads', async () => {
    const call = routeDispatcher({ ...requestRoutes({} as never) });
    expect((await call({ method: 'GET', path: '/v1/requests/rows', headers: human as never })).status).toBe(404);
    expect(
      (
        await call({
          method: 'POST',
          path: '/v1/requests/A1/later',
          headers: human as never,
          body: JSON.stringify({ until: null }),
        })
      ).status,
    ).toBe(404);
    expect(
      (await call({ method: 'POST', path: '/v1/requests/A1/put-away', headers: human as never, body: '{}' })).status,
    ).toBe(404);
  });
});
