import { describe, expect, it } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { DaemonCallError } from '@ferretry/app';
import { composerApi } from '../../../app/composer/composer-api.ts';
import { fakeClient } from '../../support/app/fake-client.ts';

type Init = NonNullable<Parameters<PluginClient['call']>[1]>;

const RESULT = { ferret: 'f1', disposition: 'queued', sendId: 'req-1' };

/** A client that records each call and answers the send route, or throws the next queued failure. */
const build = (failures: Error[] = []) => {
  const calls: Array<{ route: string; init: Init | undefined }> = [];
  const client = {
    call: (async (route: string, init?: Init) => {
      calls.push({ route, init });
      const failure = failures.shift();
      if (failure !== undefined) throw failure;
      return RESULT;
    }) as unknown as PluginClient['call'],
  };
  return { client, calls };
};

describe('a failed send is tried again under its own id only for the same files under the same names', () => {
  it('the same picture sent as number 3 and as number 4 are two sends, not one', async () => {
    const { client, calls } = build([new Error('lost'), new Error('lost')]);
    let minted = 0;
    const api = composerApi(client, { requestId: () => `m-${++minted}` });
    const id = `att_${'a'.repeat(64)}`;
    await expect(
      api.send('f1', { message: 'x', attachmentIds: [id], attachmentNames: ['picture-3-lamp.jpg'] }),
    ).rejects.toThrow();
    await expect(
      api.send('f1', { message: 'x', attachmentIds: [id], attachmentNames: ['picture-4-lamp.jpg'] }),
    ).rejects.toThrow();
    // The same pair again: the id of the first try.
    await api.send('f1', { message: 'x', attachmentIds: [id], attachmentNames: ['picture-3-lamp.jpg'] });
    expect(minted).toBe(2);
    expect(calls.map(call => (call.init?.body as { sendId: string } | undefined)?.sendId)).toEqual([
      'm-1',
      'm-2',
      'm-1',
    ]);
    expect((calls[1]?.init?.body as { attachmentNames: string[] } | undefined)?.attachmentNames).toEqual([
      'picture-4-lamp.jpg',
    ]);
  });
});

describe('the composer’s send carries its idempotency key in the header the daemon requires', () => {
  it('sends x-fy-request-id equal to the body sendId, or the daemon refuses the send (missing_request_id)', async () => {
    const { client, calls } = build();
    await composerApi(client, { requestId: () => 'req-1' }).send('f1', { message: 'hello' });
    expect(calls[0]?.route).toBe('POST /v1/ferrets/:ferretId/send');
    expect(calls[0]?.init?.body).toEqual({ message: 'hello', sendId: 'req-1' });
    expect(calls[0]?.init?.headers).toEqual({ 'x-fy-request-id': 'req-1' });
  });

  it('puts a caller-chosen request id in both places, and a retry of a failed send reuses the same one in both', async () => {
    const { client, calls } = build([new Error('lost answer')]);
    let minted = 0;
    const api = composerApi(client, {
      requestId: () => {
        minted += 1;
        return `minted-${minted}`;
      },
    });
    await expect(api.send('f1', { message: 'again' })).rejects.toThrow('lost answer');
    await api.send('f1', { message: 'again' });
    expect(minted).toBe(1);
    for (const call of calls) {
      expect(call.init?.headers).toEqual({ 'x-fy-request-id': 'minted-1' });
      expect(call.init?.body).toEqual({ message: 'again', sendId: 'minted-1' });
    }
    await api.send('f1', { message: 'other' }, 'given-9');
    expect(calls[2]?.init?.headers).toEqual({ 'x-fy-request-id': 'given-9' });
    expect(calls[2]?.init?.body).toEqual({ message: 'other', sendId: 'given-9' });
  });
});

describe('after a refusal: does the chat keep the message as one that was never sent', () => {
  const queued = (state: string) => ({
    v: 1,
    id: 'req-1',
    sender: 'human',
    by: { kind: 'owner' },
    text: 'please',
    attachmentIds: [],
    enqueuedAt: '2026-10-30T10:00:00.000Z',
    state,
    stateAt: '2026-10-30T10:00:01.000Z',
    revision: 1,
  });
  const sent = (more: object) => ({
    v: 1,
    sendId: 'req-1',
    acceptedAt: '2026-10-30T10:00:00.000Z',
    acceptedTurn: 1,
    path: 'direct',
    message: 'please',
    attachmentIds: [],
    ...more,
  });
  const asked = async (messages: readonly object[], row: () => unknown) =>
    await composerApi(
      fakeClient({
        'GET /v1/ferrets/:ferretId/queue': () => ({ messages }),
        'GET /v1/ferrets/:ferretId/sends/:sendId': row,
      }),
    ).keptNotSent('f1', 'req-1');
  const refuse = (status: number) => () => {
    throw new DaemonCallError(status, 'x', 'no');
  };

  it('yes when the queue gave it up and nothing was typed: no row of it, or one that was taken back', async () => {
    expect(await asked([queued('failed')], refuse(404))).toBe(true);
    expect(await asked([queued('failed')], () => sent({ fate: 'accepted', withdrawn: true }))).toBe(true);
  });

  it('no when the queue does not hold it, still sends it, or it may have landed; a ledger that cannot be read proves nothing', async () => {
    expect(await asked([], refuse(404))).toBe(false);
    expect(await asked([queued('queued')], refuse(404))).toBe(false);
    expect(await asked([queued('failed')], () => sent({ fate: 'unaccounted' }))).toBe(false);
    await expect(asked([queued('failed')], refuse(500))).rejects.toThrow('no');
  });
});
