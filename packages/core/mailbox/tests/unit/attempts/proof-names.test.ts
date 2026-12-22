import { expect, test } from 'bun:test';
import type { SendProof, TailRecord, TranscriptEntry } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { proofNames } from '../../../daemon/lib/attempts/proof-names.ts';

const user = (recordId: string): Pick<TailRecord, 'recordId' | 'kind'> => ({ recordId, kind: 'user' });
const entry = (id: string, data?: TranscriptEntry['data']): TranscriptEntry => ({
  id,
  role: 'user',
  at: instantFromEpochMs(1000),
  text: 'Invented equal words.',
  ...(data === undefined ? {} : { data }),
});
const proof = (key: string, recordId: string): SendProof => ({ key, recordId, via: 'transcript' });

test('a native id and an explicit protocol or typed proof key are exact names of one canonical user record', () => {
  const names = proofNames(
    [user('native-user')],
    [proof('client-message', 'native-user')],
    [entry('old-reader-key', { itemId: 'native-user' })],
  );
  expect(names.canonical.get('old-reader-key')).toBe('native-user');
  expect(names.canonical.get('client-message')).toBe('native-user');
  expect([...names.aliases.get('native-user')!]).toEqual(['native-user', 'client-message', 'old-reader-key']);
});

test('a typed proof explicitly connects a multi-part Claude user record to its old base key', () => {
  const names = proofNames([user('native-uuid:1')], [proof('native-uuid', 'native-uuid:1')], [entry('native-uuid')]);
  expect(names.canonical.get('native-uuid')).toBe('native-uuid:1');
});

test('channel metadata links a reader key through the wrapper proof, without using equal words', () => {
  const names = proofNames(
    [user('native-uuid:1')],
    [proof('send-a', 'native-uuid:1')],
    [entry('old-key', { channelSendId: 'send-a' })],
  );
  expect(names.canonical.get('old-key')).toBe('native-uuid:1');
});

test('equal words, a missing native id, partial metadata and non-user records never invent a mapping', () => {
  const names = proofNames(
    [user('native-a'), { recordId: 'assistant', kind: 'assistant-text' }],
    [proof('tool-key', 'assistant')],
    [
      entry('unrelated-key'),
      entry('array', []),
      entry('null', null),
      entry('missing', { itemId: 3 }),
      { ...entry('ignored', { itemId: 'native-a' }), role: 'assistant' },
    ],
  );
  for (const key of ['unrelated-key', 'array', 'null', 'missing', 'ignored', 'tool-key'])
    expect(names.canonical.has(key)).toBe(false);
});

test('ambiguous native ids or a reused wrapper key are not guessed; an exact native id still wins', () => {
  const proofs = [proof('shared', 'native-a'), proof('shared', 'native-b')];
  const names = proofNames([user('native-a'), user('native-b')], proofs, [
    entry('ambiguous', { itemId: 'native-a', messageId: 'native-b' }),
    entry('indirect', { channelSendId: 'shared' }),
    entry('exact', { itemId: 'native-a', channelSendId: 'shared' }),
  ]);
  expect(names.canonical.has('shared')).toBe(false);
  expect(names.canonical.has('ambiguous')).toBe(false);
  expect(names.canonical.has('indirect')).toBe(false);
  expect(names.canonical.get('exact')).toBe('native-a');
});

test('a reused reader key has no canonical owner, and an indirect alias never overwrites an exact native id', () => {
  const names = proofNames(
    [user('native-a'), user('native-b')],
    [proof('native-a', 'native-b')],
    [
      entry('reused', { itemId: 'native-a' }),
      entry('reused', { itemId: 'native-b' }),
      entry('reused', { itemId: 'native-a' }),
    ],
  );
  expect(names.canonical.has('reused')).toBe(false);
  expect(names.canonical.get('native-a')).toBe('native-a');
});
