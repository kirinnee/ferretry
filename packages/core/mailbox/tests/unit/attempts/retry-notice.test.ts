import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { parseSessionId, type LedgerRecord } from '../../../contract/index.ts';
import { AgentSendFailureNotifier } from '../../../daemon/lib/delivery/notifier.ts';
import type { SendMessageRequest } from '../../../daemon/lib/delivery/service.ts';

test('retry notice deduplication is private while the words identify the actual new child send', async () => {
  const recipient = parseSessionId('invented-recipient');
  const sender = parseSessionId('invented-sender');
  const requests: SendMessageRequest[] = [];
  const notifier = new AgentSendFailureNotifier(
    {
      send: async request => {
        requests.push(request);
      },
    },
    {
      resolveSender: async () => ({ id: sender }),
      read: async () => ({ id: recipient, teammate: 'Invented Recipient' }),
    } as unknown as ConstructorParameters<typeof AgentSendFailureNotifier>[1],
    'fy',
    async () => true,
  );
  const row: LedgerRecord = {
    sendId: 'invented-child',
    retryOf: 'invented-parent',
    owner: 'tail',
    acceptedAt: fixedClock().now(),
    acceptedTurn: 0,
    path: 'channel',
    message: 'Invented words.',
    fate: 'unaccounted',
    attempt: 1,
  };
  const first = JSON.stringify([row.sendId, 'invented-first-member']);
  await notifier.notify(sender, recipient, row, first);
  await notifier.notify(sender, recipient, row, JSON.stringify([row.sendId, 'invented-second-member']));
  await notifier.notify(sender, recipient, row, first);
  expect(requests[0]?.sendId).toBe(requests[2]?.sendId);
  expect(requests[0]?.sendId).not.toBe(requests[1]?.sendId);
  for (const request of requests) {
    expect(request.message).toContain('send invented-child');
    expect(request.message).not.toContain('invented-first-member');
  }
});
