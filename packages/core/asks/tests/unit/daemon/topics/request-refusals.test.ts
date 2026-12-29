import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { agentIn } from '../routes/support.ts';
import { CHOICE, bodyOf, minutes, type RequestsRig, requestsRig } from '../requests/support.ts';

let r: RequestsRig;
beforeAll(async () => {
  r = await requestsRig();
});
afterAll(async () => await r.dispose());

const FERRET = 'f-req-refuse';

/** A ferret's own topic, and on it an agenda that carries Request fields (an expiry, a default, which option is a yes). */
const requestOn = async (key: string) => {
  const who = agentIn(FERRET);
  const topic = bodyOf(
    await r.send('POST', '/v1/topics', who, { topic: { title: `Requests ${key}`, premise: 'P', tabs: [] } }),
  ) as { id: string };
  const made = bodyOf(
    await r.send('POST', '/v1/agendas', who, {
      agenda: { title: 'Allow it?', topic: topic.id, premise: 'P', whereWeAre: 'W', rounds: [CHOICE] },
      request: { expiresAt: r.iso(minutes(30)), default: 'park', problemKey: key, yes: ['allow'] },
    }),
  ) as { id: string; etag: string };
  return { topic: topic.id, ...made };
};
const readOf = async (id: string) =>
  bodyOf(await r.send('GET', `/v1/agendas/${id}`, agentIn(FERRET))) as { etag: string; state: string };

describe('a Request is not an ordinary item: what a ferret cannot do to it', () => {
  test('done --result on a Request is refused, says it ends with its own verbs, and leaves it open', async () => {
    const made = await requestOn('k-finish-refused');
    let refused = '';
    try {
      await r.topics.finishAgenda(made.id as never, 'It is fine now.', { requestId: 'req-fin-1', by: FERRET });
    } catch (error) {
      refused = (error as Error).message;
    }
    expect(refused).toContain('is a Request (it has an expiry): it ends with its own verbs, not with --result');
    const after = await readOf(made.id);
    expect(after.state).toBe('open');
    expect(after.etag).toBe(made.etag);
  });

  test('writing a Request as an item is refused with the way to write it, and the Request is unchanged', async () => {
    const made = await requestOn('k-put-refused');
    const put = await r.send('PUT', `/v1/agendas/${made.id}`, agentIn(FERRET), {
      etag: made.etag,
      item: itemFile({
        topic: made.topic,
        title: 'Allow it?',
        type: 'got-it',
        about: 'Why it matters.',
        where: 'Where it stands.',
        need: 'not-needed',
        tabs: 'not-needed',
        after: 'It will be done.',
      }),
    });
    expect(put.status).toBe(400);
    expect(JSON.stringify(put.body)).toContain('carries request fields');
    expect((await readOf(made.id)).etag).toBe(made.etag);
  });
});
