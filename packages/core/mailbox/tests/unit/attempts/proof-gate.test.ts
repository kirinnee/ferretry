import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { parseSessionId, type LedgerRecord, type SendEvidence } from '../../../contract/index.ts';
import { evidenceClaims, gateProofs, type ProofGateQuery } from '../../../daemon/lib/attempts/proof-gate.ts';

const at = instantFromEpochMs(1_800_000_000_000);
const row = (sendId: string, change: Partial<LedgerRecord> = {}): LedgerRecord => ({
  sendId,
  acceptedAt: at,
  acceptedTurn: 0,
  path: 'direct',
  message: 'Invented words.',
  matchText: 'Invented words.',
  fate: 'accepted',
  senderKind: 'human',
  attempt: 1,
  attemptAt: at,
  ...change,
});
const query = (rows: readonly LedgerRecord[] = []): ProofGateQuery => ({
  ferret: parseSessionId('invented-ferret'),
  rows,
  inputs: [],
});
const evidence: SendEvidence = {
  key: 'canonical-record',
  harness: 'claude',
  kind: 'chat.user',
  proof: 'normal-user-record',
  observedAt: at,
  shapeVersion: 1,
  matchedTurn: 0,
  tier: 'exact-text',
};

test('without a gate the ordinary matcher keeps ownership of the decision', async () => {
  expect(await gateProofs(undefined, query())).toBeUndefined();
});

test('the gate receives the complete query and returns canonical assignments unchanged', async () => {
  const wanted = query([row('a'), row('b', { owner: 'tail' })]);
  const result = {
    claimed: new Set(['canonical-record']),
    delivered: new Map([['a', { evidence, aliases: ['old-key'] }]]),
  };
  let heard: ProofGateQuery | undefined;
  expect(
    await gateProofs(async value => {
      heard = value;
      return result;
    }, wanted),
  ).toBe(result);
  expect(heard).toBe(wanted);
});

test('canonical keys and aliases stay claimed after rows finish, deduplicated in stable order', () => {
  expect([
    ...evidenceClaims([
      row('empty'),
      row('a', { fate: 'delivered', evidence, evidenceAliases: ['old-key', 'canonical-record'] }),
      row('b', { evidenceAliases: ['old-key', 'another-old-key'] }),
    ]),
  ]).toEqual(['canonical-record', 'old-key', 'another-old-key']);
});

test('a broken mixed read withholds only typed unfinished Mailbox candidates and preserves all consumed names', async () => {
  const rows = [
    row('tail', { owner: 'tail', evidence }),
    row('open'),
    row('uncertain', { fate: 'unaccounted' }),
    row('untyped', { untyped: true }),
    row('done', { fate: 'delivered', evidenceAliases: ['old-key'] }),
    row('withdrawn', { fate: 'withdrawn' }),
  ];
  const result = await gateProofs(async () => {
    throw new Error('invented read failure');
  }, query(rows));
  expect([...result!.claimed]).toEqual(['canonical-record', 'old-key']);
  expect([...result!.delivered]).toEqual([
    ['open', null],
    ['uncertain', null],
  ]);
});

test('a broken read with only Mailbox rows retains the ordinary behavior', async () => {
  expect(
    await gateProofs(
      async () => {
        throw new Error('invented read failure');
      },
      query([row('a')]),
    ),
  ).toBeUndefined();
});
