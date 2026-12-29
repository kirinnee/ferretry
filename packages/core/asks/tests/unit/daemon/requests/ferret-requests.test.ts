/**
 * A ferret's own Requests for its chat (`GET /v1/ferrets/:ferretId/requests`): the owner reads any ferret's; a ferret reads its own and those of a ferret it
 * started, and every other id gets one same sentence; each row says how it stands and how it ended from the one `requestSaid`; the newest come first and
 * nothing of what was asked is in a row.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  FerretRequestsSchema,
  notYourRequests,
  RequestEndsSchema,
  type RequestRaiseInput,
} from '../../../../contract/v2/index.ts';
import { requestRoutes } from '../../../../daemon/lib/routes/request-routes.ts';
import { agentIn, device, human, jsonBody, routeDispatcher } from '../routes/support.ts';
import { CHOICE, minutes, type RequestsRig, requestsRig } from './support.ts';

let r: RequestsRig;
let seq = 0;
beforeAll(async () => {
  r = await requestsRig();
});
afterAll(async () => await r.dispose());

/** A merge's question: its machine-known no is the option "no" (`rightNo`). */
const MERGE_ROUND: RequestRaiseInput['round'] = {
  ...CHOICE,
  action: {
    type: 'choice',
    options: [
      { id: 'allow', label: 'Allow once' },
      { id: 'no', label: 'No' },
    ],
    recommended: 'no',
    why: 'No is the safe side.',
  },
};

const raise = (ferret: string, title: string, key: string) => {
  seq += 1;
  return r.requests.raise(
    'git-accounts',
    {
      title,
      premise: 'wants to run something.',
      round: MERGE_ROUND,
      waiting: ferret,
      // A key the machine's own table calls a Request (a merge's yes): nothing else is one.
      raiseKey: `merge-press:${key}`,
      request: { expiresAt: r.iso(minutes(10)), default: 'deny', problemKey: key, yes: ['allow'] },
    } as RequestRaiseInput,
    { requestId: `fr-${seq}` },
  );
};
const answer = async (id: string, etag: string, choice: string) =>
  expect(
    (await r.send('POST', `/v1/agendas/${id}/answer`, device(), { etag, reply: { type: 'choice', choice } })).status,
  ).toBe(200);

/** The routes with a lineage over the rig's own leads: a ferret reaches itself and the ferrets it started. */
const reached = () =>
  routeDispatcher({
    ...requestRoutes(r.requests, undefined, {
      mayTouch: async (caller, target) => caller === target || r.rig.leads.get(target) === caller,
      startedByWarden: async () => false,
    }),
  });
const read = (who: object, ferret: string) =>
  reached()({ method: 'GET', path: `/v1/ferrets/${ferret}/requests`, headers: who as never });

describe("a ferret's Requests", () => {
  test('are its own (raised by it, about it or waiting on it), each once, newest first, each saying how it stands and how it ended', async () => {
    r.rig.leads.set('f-help', 'f-lead');
    const waits = await raise('f-lead', 'Allow npm publish?', 'k-wait');
    const allowed = await raise('f-lead', 'Allow a push?', 'k-yes');
    await answer(allowed.id, allowed.etag, 'allow');
    const denied = await raise('f-lead', 'Allow a delete?', 'k-no');
    await answer(denied.id, denied.etag, 'no');
    const helps = await raise('f-help', 'Allow a build?', 'k-help');
    // The lead waits on its helper's Request too: it comes from both of its reads and stands once.
    expect((await raise('f-lead', 'Allow a build?', 'k-help')).id).toBe(helps.id);
    await raise('f-other', 'Allow somebody else’s?', 'k-other');
    const onlyHelps = await raise('f-help', 'Only the helper waits', 'k-help-only');

    const response = await read(human, 'f-lead');
    expect(response.status).toBe(200);
    const body = FerretRequestsSchema.parse(jsonBody(response));
    // Its own only, each once: the lead waits on its helper's Request too (one card), and the helper's others are not here.
    expect(body.requests.map(each => each.id)).toEqual([helps.id, denied.id, allowed.id, waits.id]);
    expect(body.more).toBeUndefined();
    expect(body.requests.some(each => each.id === onlyHelps.id)).toBe(false);
    const ofHelper = FerretRequestsSchema.parse(jsonBody(await read(human, 'f-help'))).requests.map(each => each.id);
    expect(ofHelper).toEqual([onlyHelps.id, helps.id]);
    const by = Object.fromEntries(body.requests.map(each => [each.title, each]));
    expect(by['Allow npm publish?'], JSON.stringify(body.requests)).toMatchObject({ state: 'open' });
    expect(by['Allow npm publish?']?.ended).toBeUndefined();
    expect(by['Allow a push?'], JSON.stringify(body.requests)).toMatchObject({
      state: 'ended',
      ended: { said: 'yes' },
    });
    expect(by['Allow a delete?'], JSON.stringify(body.requests)).toMatchObject({
      state: 'ended',
      ended: { said: 'no' },
    });
    // Nothing of what was asked: a row holds only these keys.
    for (const row of body.requests)
      for (const key of Object.keys(row)) expect(['at', 'ended', 'id', 'state', 'title']).toContain(key);
  });

  test('are read by the ferret itself and by its lead, and by nobody else of the ferrets: one same sentence, also for one that is not there', async () => {
    const own = await read(agentIn('f-lead'), 'f-lead');
    expect(own.status).toBe(200);
    const asLead = await read(agentIn('f-lead'), 'f-help');
    expect(asLead.status).toBe(200);
    const aHelperOfAnother = await read(agentIn('f-help'), 'f-lead');
    expect(aHelperOfAnother.status).toBe(404);
    expect(String(aHelperOfAnother.body)).toContain(notYourRequests('f-lead'));
    const stranger = await read(agentIn('f-other'), 'f-lead');
    expect(stranger.status).toBe(404);
    const none = await read(agentIn('f-other'), 'f-nobody');
    expect(none.status).toBe(404);
    expect(String(none.body).replace('f-nobody', 'X')).toBe(String(stranger.body).replace('f-lead', 'X'));
  });

  test('a ferret id that cannot be read is refused as such, not as an unknown ferret', async () => {
    const response = await read(human, '%E0%A4%A');
    expect(response.status, String(response.body)).toBe(400);
  });

  test('a ferret with none gets an empty list', async () => {
    const response = await read(human, 'f-none');
    expect(response.status).toBe(200);
    expect(jsonBody(response)).toEqual({ requests: [] });
  });
});

describe('the ends of Requests by their numbers', () => {
  const ends = (who: object, ids: string) =>
    reached()({ method: 'GET', path: '/v1/requests/ends', query: [['ids', ids]], headers: who as never });

  test('say open or how each ended (the same word as the one-ferret list), also when it has left every list; a number that is no Request is left out', async () => {
    const waits = await raise('f-ends', 'Allow a read?', 'k-e-wait');
    const yes = await raise('f-ends', 'Allow a write?', 'k-e-yes');
    await answer(yes.id, yes.etag, 'allow');
    const no = await raise('f-ends', 'Allow a rm?', 'k-e-no');
    await answer(no.id, no.etag, 'no');
    const response = await ends(human, `${waits.id},${yes.id},${no.id},A9999999`);
    expect(response.status, String(response.body)).toBe(200);
    const rows = RequestEndsSchema.parse(jsonBody(response)).requests;
    expect(rows.map(each => [each.id, each.state, each.ended?.said])).toEqual([
      [waits.id, 'open', undefined],
      [yes.id, 'ended', 'yes'],
      [no.id, 'ended', 'no'],
    ]);
    const list = FerretRequestsSchema.parse(jsonBody(await read(human, 'f-ends'))).requests;
    for (const row of rows) {
      const same = list.find(each => each.id === row.id);
      expect(same?.state, JSON.stringify([row, list])).toBe(row.state);
      expect(same?.ended, JSON.stringify([row, list])).toEqual(row.ended);
    }
  });

  test('are the owner’s alone, and refuse no number, too many and a thing that is no number', async () => {
    expect((await ends(agentIn('f-ends'), 'A1')).status).toBe(404);
    expect((await ends(human, '')).status).toBe(400);
    expect((await ends(human, Array.from({ length: 21 }, (_, at) => `A${at + 1}`).join(','))).status).toBe(400);
    expect((await ends(human, 'nope')).status).toBe(400);
  });
});
