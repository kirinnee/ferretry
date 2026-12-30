import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { parseSessionId, type LedgerRecord } from '../../../contract/index.ts';
import { retryRequest, retryShape, retryWords } from '../../../daemon/lib/attempts/retry-source.ts';
import { sendAcceptance } from '../../../daemon/lib/attempts/acceptance.ts';

const ferret = parseSessionId('invented-recipient');
const source = (change: Partial<LedgerRecord> = {}): LedgerRecord => ({
  sendId: 'invented-original',
  owner: 'tail',
  acceptedAt: fixedClock().now(),
  acceptedTurn: 0,
  path: 'channel',
  fate: 'unaccounted',
  message: 'Invented original banner\nInvented words.\n',
  senderKind: 'agent',
  from: 'invented-sender',
  fromName: 'Original Name',
  by: { kind: 'ferret', name: 'Original Name' },
  attachmentIds: ['invented-file'],
  replyExpected: true,
  batch: [{ queueId: 'invented-old-member', from: 'invented-sender' }],
  ...change,
});

test('retry rendering uses the exact original row relation, keeps its banner once and retains immutable attribution', async () => {
  const old = source();
  const before = structuredClone(old);
  const request = retryRequest(old, 'invented-child');
  const words = await retryWords({ list: async () => [old] }, ferret, request);
  const accepted = sendAcceptance(
    request,
    words.text,
    words.fromName,
    { path: 'native-inline', ...retryShape(words) },
    fixedClock().now(),
  );
  expect(accepted).toMatchObject({
    sendId: 'invented-child',
    retryOf: old.sendId,
    message: old.message,
    senderKind: old.senderKind,
    from: old.from,
    fromName: old.fromName,
    by: old.by,
    attachmentIds: old.attachmentIds,
    batch: old.batch,
    replyExpected: true,
    fate: 'accepted',
  });
  expect(accepted.evidence).toBeUndefined();
  expect(old).toEqual(before);
  expect(request).not.toHaveProperty('force');
});

test('a late original proof changes no retry words or sender facts and supplies no evidence to the child', async () => {
  const old = source({
    fate: 'delivered',
    evidence: {
      key: 'invented-original-proof',
      harness: 'claude',
      kind: 'chat.user',
      proof: 'normal-user-record',
      observedAt: fixedClock().now(),
      shapeVersion: 1,
      matchedTurn: 0,
      tier: 'queue-file-id',
    },
  });
  const request = retryRequest(old, 'invented-child');
  const words = await retryWords({ list: async () => [old] }, ferret, request);
  const accepted = sendAcceptance(
    request,
    words.text,
    'Changed live name',
    { path: 'channel', ...retryShape(words) },
    fixedClock().now(),
  );
  expect(accepted.fromName).toBe('Original Name');
  expect(accepted.evidence).toBeUndefined();
  expect(accepted.fate).toBe('accepted');
});

test('a missing, changed-owner, changed-body or changed-sender source never grants a retry delivery', async () => {
  const old = source();
  const request = retryRequest(old, 'invented-child');
  for (const [rows, input] of [
    [[], request],
    [[{ ...old, owner: 'mailbox' as const }], request],
    [[old], { ...request, message: 'Changed words.' }],
    [[old], { ...request, senderSessionId: 'invented-other' }],
  ] as const)
    await expect(retryWords({ list: async () => rows }, ferret, input)).rejects.toThrow('no longer matches');
});

test('human and daemon retry requests keep their original admission policy and ordinary words carry no retry metadata', () => {
  expect(
    retryRequest(source({ senderKind: 'human', from: undefined, by: undefined }), 'invented-human').origin.kind,
  ).toBe('person');
  const warden = retryRequest(
    source({ senderKind: 'daemon', from: undefined, by: { kind: 'ferretry', feature: 'Warden' } }),
    'invented-warden',
  );
  expect(warden).toMatchObject({ warden: true, notice: true, origin: { kind: 'agent' } });
  const by = { kind: 'ferretry' as const, feature: 'Guest', name: 'Invented phone' };
  const guest = retryRequest(source({ senderKind: 'daemon', from: undefined, by }), 'invented-guest');
  expect(guest).toMatchObject({ guest: true, by, origin: { kind: 'agent' } });
  expect(guest).not.toHaveProperty('notice');
  expect(retryShape({ text: 'Ordinary words.' })).toEqual({});
});
