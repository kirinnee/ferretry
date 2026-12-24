/** A `later` reply with no time returns after LATER_DEFAULT_DAYS (14) from the injected clock; with a time it keeps that time. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { LATER_DEFAULT_DAYS } from '../../../../contract/v2/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { human, jsonBody, routeDispatcher } from '../routes/support.ts';

const NOW = '2026-12-17T10:00:00.000Z';
let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;

beforeAll(async () => {
  rig = await asksRig({ now: () => NOW });
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => NOW },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const send = (method: string, path: string, body?: unknown, headers: object = {}) =>
  call({
    method,
    path,
    headers: { ...(human as object), ...headers } as never,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const later = async () => {
  const topic = jsonBody(
    await send('POST', '/v1/topics', { topic: { title: 'T', premise: 'P', context: '', tabs: [] } }),
  ) as { id: string };
  const made = jsonBody(
    await send('POST', '/v1/agendas', {
      agenda: {
        title: 'A',
        topic: topic.id,
        premise: 'P',
        whereWeAre: 'W',
        rounds: [{ action: { type: 'later' }, after: 'It comes back.' }],
      },
    }),
  ) as { id: string; etag: string };
  return made;
};

describe('a later reply', () => {
  test('says the default is a named constant of 14 days', () => {
    expect(LATER_DEFAULT_DAYS).toBe(14);
  });

  test('with no time returns after 14 days from the clock, and the time is recorded and answered', async () => {
    const made = await later();
    const answered = await send('POST', `/v1/agendas/${made.id}/answer`, { etag: made.etag, reply: { type: 'later' } });
    expect(jsonBody(answered)).toEqual({ answered: true, until: '2026-12-31T10:00:00.000Z' });
    const read = jsonBody(await send('GET', `/v1/agendas/${made.id}`)) as { state: string; waiting: string };
    expect(read).toMatchObject({ state: 'open', waiting: 'snoozed' });
    expect((await rig.service().show(made.id as never))?.snoozedUntil).toBe('2026-12-31T10:00:00.000Z');
  });

  test('with a time keeps that time', async () => {
    const made = await later();
    const answered = await send('POST', `/v1/agendas/${made.id}/answer`, {
      etag: made.etag,
      reply: { type: 'later', until: '2027-02-01T00:00:00.000Z' },
    });
    expect(jsonBody(answered)).toEqual({ answered: true, until: '2027-02-01T00:00:00.000Z' });
  });

  test('a retry of the same request is the same request: the first time is the one recorded', async () => {
    const made = await later();
    const headers = { 'x-fy-request-id': crypto.randomUUID() };
    const first = await send(
      'POST',
      `/v1/agendas/${made.id}/answer`,
      { etag: made.etag, reply: { type: 'later' } },
      headers,
    );
    const again = await send(
      'POST',
      `/v1/agendas/${made.id}/answer`,
      { etag: made.etag, reply: { type: 'later' } },
      headers,
    );
    expect(jsonBody(again)).toEqual(jsonBody(first));
  });

  test('a later fits a round of any type (the owner, 2026-12-23): it parks a got-it round too', async () => {
    const topic = jsonBody(
      await send('POST', '/v1/topics', { topic: { title: 'T', premise: 'P', context: '', tabs: [] } }),
    ) as { id: string };
    const made = jsonBody(
      await send('POST', '/v1/agendas', {
        agenda: {
          title: 'A',
          topic: topic.id,
          premise: 'P',
          whereWeAre: 'W',
          rounds: [{ action: { type: 'got-it' }, after: 'x' }],
        },
      }),
    ) as { id: string; etag: string };
    expect(
      (await send('POST', `/v1/agendas/${made.id}/answer`, { etag: made.etag, reply: { type: 'later' } })).status,
    ).toBe(200);
  });
});
