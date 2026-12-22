import { expect, test } from 'bun:test';
import { AGENT_ORIGIN } from '@ferretry/core-ferrets/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import type { LedgerRecord } from '../../../contract/index.ts';
import { sendAcceptance } from '../../../daemon/lib/attempts/acceptance.ts';

test('one new combined send keeps both original member IDs and senders for later delivery notices', () => {
  const at = fixedClock().now();
  const parts = [
    {
      queueId: 'invented-first',
      senderReference: 'invented-first-sender',
      text: 'Invented first words.',
      replyExpected: false,
    },
    {
      queueId: 'invented-second',
      senderReference: 'invented-second-sender',
      text: 'Invented second words.',
      replyExpected: false,
    },
  ];
  const row = sendAcceptance(
    {
      origin: AGENT_ORIGIN,
      sendId: 'invented-combined',
      message: 'Invented combined words.',
      senderSessionId: 'invented-first-sender',
      parts,
    },
    'Invented rendered combined words.',
    'Invented first sender',
    { path: 'native-inline' },
    at,
  );
  expect(row).toMatchObject({
    sendId: 'invented-combined',
    senderKind: 'agent',
    from: 'invented-first-sender',
    batch: [
      { queueId: 'invented-first', from: 'invented-first-sender' },
      { queueId: 'invented-second', from: 'invented-second-sender' },
    ],
  });
  expect(row.batch).not.toBe(parts);
});

test('a mixed owner-and-ferret burst keeps delivery notices only for the ferret member', () => {
  const parts = [
    { queueId: 'invented-owner-part', senderReference: '', text: 'Invented owner words.', replyExpected: false },
    {
      queueId: 'invented-ferret-part',
      senderReference: 'invented-ferret',
      text: 'Invented ferret words.',
      replyExpected: false,
    },
  ];
  const row = sendAcceptance(
    { origin: AGENT_ORIGIN, sendId: 'invented-mixed-burst', message: 'Invented combined words.', parts },
    'Invented combined words.',
    undefined,
    { path: 'native-inline' },
    fixedClock().now(),
  );
  expect(row.batch).toEqual([{ queueId: 'invented-ferret-part', from: 'invented-ferret' }]);
  expect(parts[0]?.senderReference).toBe('');
});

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
