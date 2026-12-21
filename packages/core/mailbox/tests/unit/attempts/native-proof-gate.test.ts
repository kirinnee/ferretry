import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { TailRecord } from '@ferretry/core-ferrets/contract';
import { parseSessionId, type LedgerRecord, type ObservedHumanInput } from '../../../contract/index.ts';
import { nativeProofGate } from '../../../daemon/lib/attempts/native-proof-gate.ts';
import { wordKey } from '../../../daemon/lib/attempts/words.ts';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';

const at = (ms: number) => instantFromEpochMs(1800000000000 + ms);
const words = 'Invented words.';
const row = (sendId: string, patch: Partial<LedgerRecord> = {}): LedgerRecord => ({
  sendId,
  acceptedAt: at(0),
  acceptedTurn: 0,
  path: 'direct',
  message: words,
  matchText: words,
  fate: 'accepted',
  ...patch,
});
const user = (recordId: string, patch: Partial<TailRecord> = {}): TailRecord => ({
  recordId,
  kind: 'user',
  text: words,
  at: at(20),
  version: { epoch: 1, seq: 1 },
  source: { via: 'transcript', identity: '0123456789abcdef', offset: 100, length: 50 },
  ...patch,
});
const input: ObservedHumanInput = {
  harness: 'claude',
  text: words,
  observedAt: at(20),
  proofKey: 'invented-old-key',
  proof: 'normal-user-record',
  shapeVersion: 1,
};
const tail = row('tail', { owner: 'tail', path: 'channel' });
const legacy = row('legacy');
const entry: SendEntry = {
  sendId: 'tail',
  text: words,
  words: wordKey(words),
  order: ['mcp-channel'],
  attempts: [
    { n: 1, channel: 'mcp-channel', phase: 'unknown', at: at(5), handedAt: at(5), processIdentity: 'invented-process' },
  ],
};
const snapshot = (records: readonly TailRecord[] = [], entries: readonly SendEntry[] = []) => ({
  records,
  entries,
  consumedRecords: [] as readonly string[],
  wordsUntrusted: null as number | null,
  aliases: (_id: string): readonly string[] => [],
  harness: 'claude',
  now: at(30),
});
const query = (rows: readonly LedgerRecord[] = [tail, legacy], inputs: readonly ObservedHumanInput[] = [input]) => ({
  ferret: parseSessionId('invented-ferret'),
  rows,
  inputs,
});

test('a ferret with only Mailbox rows retains its ordinary matcher', () => {
  expect(nativeProofGate(query([legacy]), snapshot())).toBeUndefined();
});

test('complete Codex keyed records retain the canonical response-item proof and key alias', () => {
  const channel = { ...legacy, path: 'channel' as const };
  const keyed = user('invented-codex-record', { sent: { key: channel.sendId, via: 'protocol-echo' } });
  const result = nativeProofGate(query([tail, channel], []), { ...snapshot([keyed]), harness: 'codex' })!;
  expect(result.delivered.get(channel.sendId)).toMatchObject({
    evidence: { key: keyed.recordId, kind: 'response_item' },
    aliases: [channel.sendId],
  });
});

test('an untrusted word record with no old-reader input holds the ordinary matcher off', () => {
  const result = nativeProofGate(query([tail, legacy], []), {
    ...snapshot([user('invented-untrusted')]),
    wordsUntrusted: 1,
  })!;
  expect(result.delivered.get(legacy.sendId)).toBeNull();
});

test('an unanswered native candidate keeps every compatible word record away from the Mailbox', () => {
  const result = nativeProofGate(query(), snapshot([user('invented-one'), user('invented-two')], [entry]))!;
  expect(result.delivered.get('legacy')).toBeNull();
  expect(result.claimed.has(input.proofKey)).toBe(true);
});

test('an exact native receipt reserves its record before ledger publication, and a distinct record proves Mailbox', () => {
  const records = [user('invented-native', { sent: { key: 'tail', via: 'transcript' } }), user('invented-legacy')];
  const result = nativeProofGate(query(), snapshot(records, [entry]))!;
  expect(result.claimed.has('invented-native')).toBe(true);
  expect(result.delivered.get('legacy')).toMatchObject({ evidence: { key: 'invented-legacy' }, aliases: [] });
});

test('a consumed native key reserves all its duplicate records even after the attempt was compacted', () => {
  const evidence = {
    key: 'invented-first',
    harness: 'claude',
    kind: 'chat.user' as const,
    proof: 'normal-user-record' as const,
    observedAt: at(10),
    shapeVersion: 1,
    matchedTurn: 0,
    tier: 'queue-file-id' as const,
  };
  const done = row('tail', {
    owner: 'tail',
    fate: 'delivered',
    fateAt: at(10),
    evidence,
    evidenceAliases: ['invented-key'],
  });
  const records = [
    user('invented-first', { sent: { key: 'invented-key', via: 'transcript' } }),
    user('invented-copy', { sent: { key: 'invented-key', via: 'transcript' } }),
    user('invented-new'),
  ];
  const result = nativeProofGate(query([done, legacy]), snapshot(records))!;
  expect(result.claimed.has('invented-copy')).toBe(true);
  expect(result.delivered.get('legacy')).toMatchObject({ evidence: { key: 'invented-new' } });
});

test('canonical names and explicit wrapper relations survive without assigning an alias by words', () => {
  const done = {
    ...tail,
    fate: 'delivered' as const,
    fateAt: at(10),
    evidenceAliases: ['invented-exact-key'],
    evidence: {
      key: 'invented-native',
      harness: 'claude',
      kind: 'chat.user' as const,
      proof: 'normal-user-record' as const,
      observedAt: at(10),
      shapeVersion: 1,
      matchedTurn: 0,
      tier: 'exact-text' as const,
    },
  };
  const state = {
    ...snapshot([user('invented-native'), user('invented-new')]),
    aliases: (id: string) => (id === 'invented-native' ? ['invented-exact-key'] : []),
  };
  const result = nativeProofGate(query([done, legacy], [{ ...input, channelSendId: 'invented-exact-key' }]), state)!;
  expect(result.claimed.has(input.proofKey)).toBe(true);
  const permitted = result.delivered.get('legacy');
  expect(permitted).toMatchObject({ evidence: { key: 'invented-new' }, aliases: [] });
});

test('missing identity, clipped text or missing own time never supply a keyless word proof', () => {
  for (const change of [
    { source: undefined },
    { source: { via: 'transcript' as const, identity: 'not-an-identity', offset: 0, length: 1 } },
    { clipped: 1000 },
    { at: undefined },
    { text: undefined },
  ]) {
    const result = nativeProofGate(query(), snapshot([user('invented-record', change)]))!;
    expect(result.delivered.get('legacy')).toBeNull();
  }
});

test('the barrier withholds word evidence while an exact channel receipt needs no text, identity or timestamp', () => {
  const state = { ...snapshot([user('invented-record')]), wordsUntrusted: 1 };
  expect(nativeProofGate(query(), state)!.delivered.get('legacy')).toBeNull();
  const channel = { ...legacy, path: 'channel' as const };
  const keyed = user('invented-keyed', {
    text: undefined,
    at: undefined,
    source: undefined,
    sent: { key: channel.sendId, via: 'transcript' },
  });
  expect(
    nativeProofGate(query([tail, channel]), { ...state, records: [keyed] })!.delivered.get('legacy'),
  ).toMatchObject({ evidence: { key: keyed.recordId, observedAt: at(30) }, aliases: [channel.sendId] });
});

test('a record before a native hand cannot be that native candidate, and no record preserves ordinary absence', () => {
  const earlier = user('invented-early', { at: at(2) });
  expect(nativeProofGate(query(), snapshot([earlier], [entry]))!.delivered.get('legacy')).toMatchObject({
    evidence: { key: earlier.recordId },
  });
  expect(nativeProofGate(query(undefined, []), snapshot())!.delivered.size).toBe(0);
});

test('an unmapped consumed old key withholds compatible history, while a later own record remains usable', () => {
  const older = row('older-mailbox', {
    fate: 'delivered',
    fateAt: at(10),
    evidence: {
      key: 'invented-unmapped',
      harness: 'claude',
      kind: 'chat.user',
      proof: 'normal-user-record',
      observedAt: at(8),
      shapeVersion: 1,
      matchedTurn: 0,
      tier: 'exact-text',
    },
  });
  const old = user('invented-history', { at: at(8) });
  expect(nativeProofGate(query([tail, older, legacy]), snapshot([old]))!.delivered.get('legacy')).toBeNull();
  expect(
    nativeProofGate(query([tail, older, legacy]), snapshot([old, user('invented-later')]))!.delivered.get('legacy'),
  ).toMatchObject({ evidence: { key: 'invented-later' } });
});
