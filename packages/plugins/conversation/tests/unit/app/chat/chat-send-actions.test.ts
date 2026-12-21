import { describe, expect, test } from 'bun:test';
import { queueWatcher, sendCanceller, sendRetrier, sendSubmitter } from '../../../../app/chat/chat-send-actions.ts';
import { fakeClient } from '../../../support/app/fake-client.ts';

const SEND_RECORD = {
  v: 1,
  sendId: 'send-1',
  acceptedAt: '2026-10-18T12:00:00.000Z',
  acceptedTurn: 1,
  path: 'direct',
  message: 'hi',
  attachmentIds: [],
  fate: 'queued',
};

describe('sendRetrier', () => {
  test('re-sends under the original id and refreshes, and does nothing without a client', async () => {
    const calls: unknown[] = [];
    let refreshed = 0;
    const client = fakeClient({
      'POST /v1/ferrets/:ferretId/sends/:sendId/retry': call => {
        calls.push([call.params['ferretId'], call.params['sendId'], call.body]);
        return SEND_RECORD;
      },
    });
    const retry = sendRetrier(client, 's-1', () => (refreshed += 1));

    expect(await retry({ sendId: 'send-1' }, true)).toBe(true);
    expect(await sendRetrier(null, 's-1', () => (refreshed += 1))({ sendId: 'send-1' }, false)).toBe(false);
    expect(calls).toEqual([['s-1', 'send-1', { force: true }]]);
    expect(refreshed).toBe(1);
  });
});

describe('sendCanceller and sendSubmitter', () => {
  test('cancel the send, or press Enter for it, by its id and refresh; nothing happens without a client', async () => {
    const calls: unknown[] = [];
    let refreshed = 0;
    const client = fakeClient({
      'POST /v1/ferrets/:ferretId/sends/:sendId/cancel': call => {
        calls.push(['cancel', call.params['ferretId'], call.params['sendId']]);
        return SEND_RECORD;
      },
      'POST /v1/ferrets/:ferretId/sends/:sendId/enter': call => {
        calls.push(['enter', call.params['ferretId'], call.params['sendId']]);
        return SEND_RECORD;
      },
    });

    expect(await sendCanceller(client, 's-1', () => (refreshed += 1))({ sendId: 'send-1' })).toBe(true);
    expect(await sendSubmitter(client, 's-1', () => (refreshed += 1))({ sendId: 'send-2' })).toBe(true);
    expect(await sendCanceller(null, 's-1', () => (refreshed += 1))({ sendId: 'send-1' })).toBe(false);
    expect(await sendSubmitter(null, 's-1', () => (refreshed += 1))({ sendId: 'send-1' })).toBe(false);
    expect(calls).toEqual([
      ['cancel', 's-1', 'send-1'],
      ['enter', 's-1', 'send-2'],
    ]);
    expect(refreshed).toBe(2);
  });

  test("lets the daemon's refusal through and does not refresh on it", async () => {
    let refreshed = 0;
    const refuse = async (): Promise<never> => {
      throw new Error('it is still typed in the composer');
    };
    await expect(
      sendCanceller(
        fakeClient({ 'POST /v1/ferrets/:ferretId/sends/:sendId/cancel': refuse }),
        's-1',
        () => (refreshed += 1),
      )({
        sendId: 'send-1',
      }),
    ).rejects.toThrow('still typed');
    await expect(
      sendSubmitter(
        fakeClient({ 'POST /v1/ferrets/:ferretId/sends/:sendId/enter': refuse }),
        's-1',
        () => (refreshed += 1),
      )({
        sendId: 'send-1',
      }),
    ).rejects.toThrow('still typed');
    expect(refreshed).toBe(0);
  });
});

describe('queueWatcher', () => {
  test('asks the control that is current at the call to watch the queue, and hands back its release', () => {
    const released: string[] = [];
    const holder: { current: { watchQueue: () => () => void } | null } = { current: null };
    const watch = queueWatcher(holder);

    const idle = watch();
    holder.current = {
      watchQueue: () => () => {
        released.push('released');
      },
    };
    watch()();

    expect(idle()).toBeUndefined();
    expect(released).toEqual(['released']);
  });
});
