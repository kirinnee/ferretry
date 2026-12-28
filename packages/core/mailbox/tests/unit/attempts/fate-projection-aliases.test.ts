import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { LedgerRecord, SendSettlement } from '../../../contract/index.ts';
import { projectAttemptFate } from '../../../daemon/lib/attempts/fate-projection.ts';

test('replaying an already published proof still durably claims newly learned exact aliases', async () => {
  const at = instantFromEpochMs(1800000000000);
  const proof = {
    key: 'invented-canonical',
    harness: 'invented-harness',
    kind: 'chat.user' as const,
    proof: 'normal-user-record' as const,
    observedAt: at,
    shapeVersion: 1,
    matchedTurn: 0,
    tier: 'queue-file-id' as const,
  };
  let row: LedgerRecord = {
    sendId: 'invented-send',
    owner: 'tail',
    acceptedAt: at,
    acceptedTurn: 0,
    path: 'channel',
    message: 'Invented words.',
    fate: 'delivered',
    evidence: proof,
    evidenceAliases: ['invented-old'],
  };
  const patches: SendSettlement[] = [];
  const entry = {
    sendId: row.sendId,
    projectionPending: true as const,
    order: ['mcp-channel' as const],
    attempts: [
      {
        n: 1,
        channel: 'mcp-channel' as const,
        phase: 'proven' as const,
        at,
        recordId: proof.key,
      },
    ],
  };
  const deps = {
    row: async () => row,
    settle: async (patch: SendSettlement) => {
      patches.push(patch);
      row = { ...row, ...patch };
      return row;
    },
    evidence: async () => {
      throw new Error('the published canonical evidence needs no new lookup');
    },
    aliases: async () => ['invented-new', 'invented-old'],
    received: () => {},
    broken: () => {},
    notify: async () => {
      throw new Error('a delivered send owes no failure notice');
    },
    arrived: async () => {
      throw new Error('a send delivered at once owes no correction');
    },
    returnRefused: async () => false,
  };
  expect(await projectAttemptFate(entry, deps)).toBe(true);
  expect(row.evidenceAliases).toEqual(['invented-old', 'invented-new']);
  expect(patches).toEqual([{ evidenceAliases: ['invented-old', 'invented-new'] }]);
  await projectAttemptFate(entry, deps);
  expect(patches).toHaveLength(1);
});
