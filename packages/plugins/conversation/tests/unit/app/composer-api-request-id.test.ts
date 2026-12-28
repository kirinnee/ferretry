import { describe, expect, it } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { composerApi } from '../../../app/composer/composer-api.ts';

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

describe('a machine one version older that refuses the field naming the files gets the same send without it', () => {
  it('is sent once more without attachmentNames under the same request id, and not again for another refusal', async () => {
    const refused = Object.assign(new Error('unrecognized key attachmentNames'), { status: 400 });
    const { client, calls } = build([refused]);
    const api = composerApi(client, { requestId: () => 'm-1' });
    const id = `att_${'a'.repeat(64)}`;
    await api.send('f1', { message: 'x', attachmentIds: [id], attachmentNames: ['picture-3-lamp.jpg'] });
    expect(calls.length).toBe(2);
    expect(calls[1]?.init?.body).toEqual({ message: 'x', attachmentIds: [id], sendId: 'm-1' });
    expect(calls[1]?.init?.headers).toEqual({ 'x-fy-request-id': 'm-1' });
    // A refusal of a send that names no files is not retried.
    const other = build([refused]);
    await expect(composerApi(other.client, { requestId: () => 'm-2' }).send('f1', { message: 'x' })).rejects.toThrow();
    expect(other.calls.length).toBe(1);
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
