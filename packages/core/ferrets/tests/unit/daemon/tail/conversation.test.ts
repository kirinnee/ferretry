import { describe, expect, test } from 'bun:test';
import { literalMasker } from './masking.ts';
import { instantFromEpochMs } from '@ferretry/std';
import type { RegisterOp, UnifiedRecord } from '../../../../contract/index.ts';
import {
  correlationOf,
  createConversation,
  gapRecord,
  holdBack,
  maskOps,
  maskRecord,
  type Masker,
} from '../../../../daemon/lib/tail/conversation.ts';

/** Hides the word `sk-secret` and knows that the longest secret it can hide is 9 characters. */
const masker: Masker = literalMasker();

const record = (recordId: string, over: Partial<UnifiedRecord> = {}): UnifiedRecord => ({
  recordId,
  kind: 'assistant-text',
  text: recordId,
  ...over,
});

describe('masking', () => {
  const correlate = correlationOf('0123456789abcdef0123456789abcdef');
  test('an app whose csp names only resource domains is masked without a connect list', () => {
    const app = {
      server: 'srv',
      tool: 'show',
      resourceUri: 'ui://page',
      sha256: 'a'.repeat(64),
      bytes: 10,
      csp: { resourceDomains: ['cdn-sk-secret.test'] },
    };
    const masked = maskRecord(masker, record('app', { kind: 'tool-result', app }), correlate);
    expect(masked.app?.csp).toEqual({ resourceDomains: ['cdn-***.test'] });
  });
  test('transcript tool display names are masked like record text', () => {
    expect(
      maskRecord(masker, record('tool', { kind: 'tool-call', tool: { name: 'run-sk-secret', id: 'call' } }), correlate),
    ).toMatchObject({ tool: { name: 'run-***' } });
  });
  test('every tool call id is one opaque id on every row of the call, from its original id and the ferret’s salt', () => {
    const raw = { name: 'run', id: 'call-sk-secret-1' };
    const call = maskRecord(masker, record('a', { kind: 'tool-call', tool: raw }), correlate);
    const result = maskRecord(masker, record('b', { kind: 'tool-result', tool: raw }), correlate);
    expect(call.tool?.id).toBe(result.tool?.id);
    expect(call.tool?.id).toMatch(/^[0-9a-f]{32}$/u);
    expect(JSON.stringify(call)).not.toContain('secret');
    const elm = correlationOf('fedcba9876543210fedcba9876543210');
    expect(maskRecord(masker, record('c', { kind: 'tool-call', tool: raw }), elm).tool?.id).not.toBe(call.tool?.id);
    // An id nothing hides is just as opaque, and a different one is a different id.
    const plain = maskRecord(
      masker,
      record('d', { kind: 'tool-call', tool: { name: 'run', id: 'call-2' } }),
      correlate,
    );
    expect(plain.tool?.id).toMatch(/^[0-9a-f]{32}$/u);
    expect(plain.tool?.id).not.toBe(call.tool?.id);
  });
  test('a record text is masked and nothing else about it changes', () => {
    const tool = { name: 'bash', id: 't1' };
    const masked = maskRecord(masker, record('r', { text: 'key sk-secret ok', tool, kind: 'tool-result' }), correlate);
    expect(masked).toEqual({
      recordId: 'r',
      kind: 'tool-result',
      text: 'key *** ok',
      tool: { name: 'bash', id: correlate('t1') },
    });
    expect(maskRecord(masker, record('r', { text: undefined }), correlate)).toEqual({
      recordId: 'r',
      kind: 'assistant-text',
      text: undefined,
    });
  });

  test('a partial holds back the last L − 1 characters, so no prefix of a secret leaves', () => {
    // 'sk-secre' is 8 characters = L − 1: the longest prefix of the secret that has not yet become a whole secret.
    expect(holdBack(masker, 'hello sk-secre')).toBe('hello ');
    // The cutoff is in original coordinates; the completed secret is masked once.
    expect(holdBack(masker, 'hello sk-secret and more words')).toBe('hello *** and mo');
    // Shorter than the hold-back: nothing leaves yet.
    expect(holdBack(masker, 'sk-')).toBe('');
  });

  test('register ops: an approval summary is masked and a partial is masked and held back; other ops pass through', () => {
    const ops: RegisterOp[] = [
      { register: 'approvals', upsert: { id: 'a', kind: 'command', summary: 'curl sk-secret', options: ['accept'] } },
      { register: 'approvals', remove: 'b' },
      { register: 'partial', value: { recordId: 'r', text: 'say sk-secret now ok' } },
      { register: 'partial', value: null },
      { register: 'usage', value: { at: instantFromEpochMs(1) } },
    ];
    const masked = maskOps(masker, ops);
    expect(masked[0]).toEqual({
      register: 'approvals',
      upsert: { id: 'a', kind: 'command', summary: 'curl ***', options: ['accept'] },
    });
    expect(masked[1]).toEqual(ops[1]!);
    expect(masked[2]).toEqual({ register: 'partial', value: { recordId: 'r', text: 'say ' } });
    expect(masked.slice(3)).toEqual(ops.slice(3));
  });
});

describe('gap markers', () => {
  test('a gap is a visible record, never a silent hole, and its id is stable for the same cursor', () => {
    const first = gapRecord({ reason: 'reconnect' }, 'c1');
    expect(first).toMatchObject({ kind: 'turn', text: 'gap:reconnect' });
    expect(first.recordId).toMatch(/^gap:reconnect:[a-f0-9]{64}$/);
    expect(gapRecord({ reason: 'reconnect' }, 'c1').recordId).toBe(first.recordId);
    expect(gapRecord({ reason: 'too-large', filledBy: 'item-9' }, 'c2')).toEqual({
      recordId: expect.stringMatching(/^gap:too-large:[a-f0-9]{64}$/),
      kind: 'turn',
      text: 'gap:too-large:item-9',
    });
  });
});

describe('the unified conversation keeps one row per record id (T2)', () => {
  test('a record seen for the first time is fresh and carries where it was seen', () => {
    const conversation = createConversation();
    expect(conversation.classify([record('a')], 'transcript')).toEqual({
      fresh: [{ ...record('a'), seenVia: ['transcript'] }],
      merged: [],
    });
  });

  test('the same id twice in one batch is one record that remembers both sightings', () => {
    const conversation = createConversation();
    const { fresh } = conversation.classify(
      [record('a', { seenVia: ['pane'] }), record('a', { text: 'later' })],
      'protocol',
    );
    expect(fresh).toEqual([{ ...record('a'), seenVia: ['pane', 'protocol'] }]);
  });

  test('the same thing seen later by another source adds provenance and adds no row', () => {
    const conversation = createConversation();
    conversation.commit(conversation.classify([record('a')], 'protocol').fresh, 'protocol');

    const seen = conversation.classify([record('a'), record('b')], 'transcript');
    expect(seen.fresh.map(r => r.recordId)).toEqual(['b']);
    expect(seen.merged).toEqual(['a']);

    conversation.commit([record('a'), ...seen.fresh], 'transcript');
    // Seen by the same source again: nothing new at all.
    expect(conversation.classify([record('a')], 'protocol')).toEqual({ fresh: [], merged: [] });
    expect(conversation.sightings('a')).toEqual(['protocol', 'transcript']);
  });

  test('classifying alone remembers nothing: a record whose write failed is fresh when it comes again', () => {
    const conversation = createConversation();
    conversation.classify([record('a')], 'transcript');
    expect(conversation.classify([record('a')], 'transcript').fresh).toHaveLength(1);
    expect(conversation.sightings('a')).toBeUndefined();
  });

  test('the memory is bounded: the oldest ids are forgotten first (the log refuses a repeat anyway)', () => {
    const conversation = createConversation(2);
    for (const id of ['a', 'b', 'c']) conversation.commit([record(id)], 'transcript');
    expect(conversation.sightings('a')).toBeUndefined();
    expect(conversation.sightings('b')).toEqual(['transcript']);
    // A record sighted again moves to the newest end.
    conversation.commit([record('b')], 'protocol');
    conversation.commit([record('d')], 'transcript');
    expect(conversation.sightings('c')).toBeUndefined();
    expect(conversation.sightings('b')).toEqual(['transcript', 'protocol']);
  });
});
