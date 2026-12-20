import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { LedgerRecord, SendSettlement } from '../../../contract/index.ts';
import { publishNativeAlias } from '../../../daemon/lib/attempts/native-aliases.ts';

const at = instantFromEpochMs(1000);
const proof = { key: 'invented-alias', recordId: 'invented-canonical', via: 'transcript' as const };
const row = (patch: Partial<LedgerRecord> = {}): LedgerRecord => ({
  sendId: 'invented-send',
  owner: 'tail',
  fate: 'delivered',
  path: 'channel',
  message: 'Invented words.',
  acceptedAt: at,
  acceptedTurn: 0,
  evidence: {
    key: proof.recordId,
    harness: 'invented-harness',
    kind: 'chat.user',
    proof: 'normal-user-record',
    observedAt: at,
    shapeVersion: 1,
    matchedTurn: 0,
    tier: 'exact-text',
  },
  ...patch,
});

test('only the exact canonical delivered Tail row receives a new alias, and repetition writes nothing', async () => {
  let current = row({ evidenceAliases: ['invented-earlier'] });
  const patches: SendSettlement[] = [];
  const deps = {
    rows: async () => [current],
    settle: async (sendId: string, patch: SendSettlement) => {
      expect(sendId).toBe(current.sendId);
      patches.push(patch);
      current = { ...current, ...patch };
      return current;
    },
  };
  await publishNativeAlias(proof, deps);
  await publishNativeAlias(proof, deps);
  await publishNativeAlias({ ...proof, key: proof.recordId }, deps);
  expect(patches).toEqual([{ evidenceAliases: ['invented-earlier', proof.key] }]);
});

test('ordinary, uncertain, pending or unrelated canonical rows are never relabelled by the callback', async () => {
  for (const current of [
    row({ owner: 'mailbox' }),
    row({ fate: 'accepted' }),
    row({ fate: 'unaccounted' }),
    row({ evidence: undefined }),
    row({ evidence: { ...row().evidence!, key: 'invented-other' } }),
  ])
    await publishNativeAlias(proof, {
      rows: async () => [current],
      settle: async () => {
        throw new Error('must not write');
      },
    });
});

test('ambiguous canonical owners and failed or changed publications retain retry work instead of choosing a row', async () => {
  await expect(
    publishNativeAlias(proof, {
      rows: async () => [row(), row({ sendId: 'invented-other' })],
      settle: async () => {
        throw new Error('must not choose');
      },
    }),
  ).rejects.toThrow('more than one public owner');
  for (const result of [
    undefined,
    row({ fate: 'cancelled' }),
    row({ owner: 'mailbox' }),
    row({ evidence: { ...row().evidence!, key: 'invented-changed' } }),
    row(),
  ])
    await expect(publishNativeAlias(proof, { rows: async () => [row()], settle: async () => result })).rejects.toThrow(
      'could not be published',
    );
});
