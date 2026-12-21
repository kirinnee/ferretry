import { expect, test } from 'bun:test';
import { AGENT_ORIGIN } from '@ferretry/core-ferrets/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import type { LedgerRecord } from '../../../contract/index.ts';
import { sendAcceptance } from '../../../daemon/lib/attempts/acceptance.ts';

test('new-id Retry keeps the original batch attribution and copies its mutable containers', () => {
  const at = fixedClock().now();
  const source: LedgerRecord = {
    sendId: 'invented-parent',
    acceptedAt: at,
    acceptedTurn: 0,
    path: 'channel',
    fate: 'unaccounted',
    message: 'Invented original prose.',
    senderKind: 'agent',
    from: 'invented-sender',
    fromName: 'Invented Name',
    attachmentIds: ['invented-attachment'],
    batch: [{ queueId: 'invented-member', from: 'invented-sender' }],
  };
  const child = sendAcceptance(
    { origin: AGENT_ORIGIN, sendId: 'invented-child', message: 'Invented replacement.' },
    'Invented replacement.',
    'Invented replacement name',
    { path: 'direct', retry: source },
    at,
  );
  expect(child).toMatchObject({
    sendId: 'invented-child',
    retryOf: source.sendId,
    message: source.message,
    from: source.from,
    fromName: source.fromName,
    senderKind: source.senderKind,
    attachmentIds: source.attachmentIds,
    batch: source.batch,
    fate: 'accepted',
  });
  expect(child.attachmentIds).not.toBe(source.attachmentIds);
  expect(child.batch).not.toBe(source.batch);
  expect(child.batch?.[0]).not.toBe(source.batch?.[0]);
});
