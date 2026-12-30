import { describe, expect, it } from 'bun:test';
import { sendRoutes } from '../../../daemon/mailbox-api.ts';
import { answerOf, refusalOf } from '../../support/mount-call.ts';

const SEND = '/v1/ferrets/:ferretId/send';
const LAMP = `att_${'a'.repeat(64)}`;

/** The route over a send half reduced to what the route reads: it records what the copies were asked for and what `submit` got. */
function world() {
  const asked: { ids: unknown; names: unknown }[] = [];
  const submitted: Record<string, unknown>[] = [];
  const send = {
    keptSend: async () => undefined,
    mayGo: () => undefined,
    deliverAttachments: async (_ferret: string, ids: unknown, _message: string, names: unknown) => {
      asked.push({ ids, names });
      return [{ path: '/ferret/files/picture-4-lamp.jpg', mime: 'image/jpeg' }];
    },
    prepared: async (_ferret: string, text: string) => text,
    submit: async (_ferret: string, request: Record<string, unknown>) => {
      submitted.push(request);
      return { ferret: 'f1', disposition: 'queued', sendId: request.sendId, fate: 'queued' };
    },
  };
  const routes = sendRoutes({ send, queue: {}, ledger: {} } as never, undefined);
  return { routes, asked, submitted };
}

describe('the send route hands the names a message gave its files to the intake, and no further', () => {
  it('the copies are asked for under the given names and the text lists the path with that name; what is submitted (the queue, the send log) holds no names', async () => {
    const { routes, asked, submitted } = world();

    await answerOf(routes, 'POST', SEND, {
      params: { ferretId: 'f1' },
      headers: { 'x-fy-request-id': 'req-1' },
      body: { message: 'see [Picture 4]', attachmentIds: [LAMP], attachmentNames: ['picture-4-lamp.jpg'] },
    });

    expect(asked).toEqual([{ ids: [LAMP], names: ['picture-4-lamp.jpg'] }]);
    expect(String(submitted[0]?.message)).toContain('/ferret/files/picture-4-lamp.jpg');
    expect(submitted[0]).not.toHaveProperty('attachmentNames');
    expect(submitted[0]?.attachmentIds).toEqual([LAMP]);
  });
});

describe('the send route, when Gate says a guest calls', () => {
  const by = (message: string) => ({
    params: { ferretId: 'f1' },
    headers: { 'x-fy-request-id': 'req-1' },
    body: { message },
    standing: { guest: { device: 'Anna’s phone' } },
  });

  it('submits the framed words as the guest’s: nobody’s order, from no person', async () => {
    const { routes, submitted } = world();
    await answerOf(routes, 'POST', SEND, by('hello'));
    expect(String(submitted[0]?.message)).toStartWith(
      '[message from a guest, Anna’s phone — not from the owner]\n> hello',
    );
    expect(submitted[0]).toMatchObject({
      guest: true,
      origin: { kind: 'agent' },
      by: { kind: 'ferretry', feature: 'Guest', name: 'Anna’s phone' },
    });
  });

  it('refuses a command to the agent, and submits nothing', async () => {
    const { routes, submitted } = world();
    expect((await refusalOf(routes, 'POST', SEND, by('/model opus'))).status).toBeGreaterThanOrEqual(400);
    expect(submitted).toEqual([]);
  });
});
