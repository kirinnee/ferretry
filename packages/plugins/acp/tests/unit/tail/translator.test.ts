/**
 * The runner's own record file into the Tail's log: invented records of every kind, read as the lines the runner writes, and
 * held against today's reader (`acpTranscriptEntries`): the same entries, none lost, none doubled.
 */
import { describe, expect, test } from 'bun:test';
import type { TranslatorOutput, UnifiedRecord } from '@ferretry/core-ferrets/contract';
import { acpTranscriptEntries } from '../../../contract/index.ts';
import type { AcpRecord } from '../../../contract/index.ts';
import { acpTailImplementation, ferretryAcpTailImplementation } from '../../../tail/index.ts';

const FILE = '/h/state/acp/transcripts/s1.0123456789abcdef.jsonl';
const AT = '2026-05-01T10:00:00.000Z';
const APP = {
  server: 'weather',
  tool: 'forecast',
  resourceUri: 'ui://weather/forecast',
  sha256: 'a'.repeat(64),
  bytes: 12,
};

/** One invented record of every kind the runner writes. */
const EVERY: readonly AcpRecord[] = [
  { v: 1, at: AT, kind: 'user', text: 'plant the oak' },
  { v: 1, at: AT, kind: 'turn', state: 'started' },
  { v: 1, at: AT, kind: 'thought', text: 'secret musing' },
  { v: 1, at: AT, kind: 'assistant', text: 'digging', seq: 1 },
  {
    v: 1,
    at: AT,
    kind: 'tool',
    id: 'c1',
    title: 'Read soil',
    tool: 'read',
    status: 'pending',
    input: '{"p":1}',
    seq: 2,
  },
  { v: 1, at: AT, kind: 'tool-update', id: 'c1', status: 'in_progress', seq: 3 },
  { v: 1, at: AT, kind: 'tool-update', id: 'c1', status: 'failed', output: 'rocky', seq: 4 },
  { v: 1, at: AT, kind: 'app', id: 'c1', app: APP, seq: 4 },
  { v: 1, at: AT, kind: 'permission', tool: 'Water', asked: ['Allow', 'Deny'] },
  { v: 1, at: AT, kind: 'permission', tool: 'Water', asked: [], chose: 'Allow' },
  { v: 1, at: AT, kind: 'permission', tool: 'Prune', asked: [], chose: 'Allow', auto: true },
  { v: 1, at: AT, kind: 'compaction', trigger: 'auto', tokensBefore: 90, seq: 5 },
  { v: 1, at: AT, kind: 'usage', used: 10, size: 100 },
  { v: 1, at: AT, kind: 'usage', inputTokens: 7, outputTokens: 3 },
  { v: 1, at: AT, kind: 'error', message: 'the agent reported an error' },
  { v: 1, at: AT, kind: 'turn', state: 'completed', stopReason: 'end_turn' },
];

/** The line the state port writes for one record. */
const lineOf = (record: AcpRecord): string => `${JSON.stringify({ format: 1, ...record })}\n`;
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

const read = (
  text: string,
  { from = 0, cursor, half = acpTailImplementation, file = FILE } = {} as {
    from?: number;
    cursor?: string;
    half?: typeof acpTailImplementation;
    file?: string;
  },
): TranslatorOutput =>
  half.translator.translate({
    input: { source: 'transcript', bytes: bytesOf(text), from, file },
    ...(cursor === undefined ? {} : { cursor }),
  });

const all = EVERY.map(lineOf).join('');
const turns = (out: TranslatorOutput) => out.records.filter(record => record.kind === 'turn');
const shown = (out: TranslatorOutput): readonly UnifiedRecord[] => out.records.filter(record => record.kind !== 'turn');
/** What a row and a reader's entry both say: who, the words and the call. */
const rowSays = (record: UnifiedRecord) => ({
  role:
    record.kind === 'user'
      ? 'user'
      : record.kind === 'assistant-text'
        ? 'assistant'
        : record.kind === 'tool-call' || record.kind === 'tool-result'
          ? 'tool'
          : 'system',
  text: record.kind === 'tool-call' ? record.tool?.name : record.text,
  call: record.tool?.id,
});

describe('the ACP record file as log rows', () => {
  test('parity with today’s reader: the same entries in the same order, none lost and none doubled, but no row for a tool the launch allowed by itself', async () => {
    const entries = (await acpTranscriptEntries(EVERY)).filter(entry => !entry.text?.startsWith('Allowed once'));
    expect(shown(read(all)).map(rowSays)).toEqual(
      entries.map(entry => ({
        role: entry.role,
        text: entry.text,
        call: entry.tools?.calls?.[0] ?? entry.tools?.results?.[0],
      })),
    );
    expect(new Set(read(all).records.map(record => record.recordId)).size).toBe(read(all).records.length);
  });

  test('kinds, the failed mark, the note’s speaker and the turn’s borders', () => {
    const out = read(all);
    expect(shown(out).map(record => record.kind)).toEqual([
      'user',
      'assistant-text',
      'tool-call',
      'tool-result',
      'tool-result',
      'note',
      'note',
      'error',
    ]);
    expect(shown(out)[2]).toMatchObject({ text: '{"p":1}', tool: { name: 'Read soil', id: 'c1' } });
    expect(shown(out)[3]?.failed).toBeUndefined();
    expect(shown(out)[4]?.failed).toBe(true);
    expect(shown(out)[5]?.by).toBe('harness');
    expect(turns(out).map(record => record.text)).toEqual(['start', 'end']);
    expect(out.records.some(record => record.text === 'secret musing')).toBe(false);
  });

  test('each row names its own line: where it starts and how long it is', () => {
    const [user] = read(all).records;
    expect(user?.source).toEqual({ via: 'transcript', offset: 0, length: bytesOf(lineOf(EVERY[0]!)).length - 1 });
    const later = read(lineOf(EVERY[0]!), { from: 500 }).records[0];
    expect(later?.source?.offset).toBe(500);
  });

  test('the person’s words prove the send', () => {
    const out = read(all);
    expect(out.proofs).toEqual([
      { key: out.records[0]!.recordId, recordId: out.records[0]!.recordId, via: 'transcript' },
    ]);
  });

  test('the same words twice are two records; a numbered update sent again is one id', () => {
    const twice = { v: 1, at: AT, kind: 'user', text: 'again' } as const;
    const ids = read(lineOf(twice) + lineOf(twice)).records.map(record => record.recordId);
    expect(new Set(ids).size).toBe(2);
    const resent = read(lineOf(EVERY[3]!) + lineOf(EVERY[3]!)).records.map(record => record.recordId);
    expect(new Set(resent).size).toBe(1);
    // Another session's file numbers its own updates: never the same row.
    const other = read(lineOf(EVERY[3]!), { file: '/h/state/acp/transcripts/s1.ffffffffffffffff.jsonl' }).records[0];
    expect(other?.recordId).not.toBe(resent[0]);
  });

  test('only Ferretry’s own agent’s record names an app or tells of a compaction', () => {
    const plain = read(all);
    expect(plain.records.some(record => record.app !== undefined)).toBe(false);
    const own = read(all, { half: ferretryAcpTailImplementation });
    const app = own.records.find(record => record.app !== undefined);
    expect(app).toMatchObject({ kind: 'tool-result', tool: { name: 'forecast', id: 'c1' }, app: APP });
    // The chat REPLACES a call's real output with a tool-result's text: the app-only row says nothing in words.
    expect(app?.text).toBeUndefined();
    expect(shown(own).map(record => record.text)).toContain(
      'Context compacted (auto): 90 tokens before, unknown after',
    );
    expect(app?.recordId).not.toBe(own.records.find(record => record.failed === true)?.recordId);
  });

  test('the turn register follows the record: at work, waiting for a person, at work again, over', () => {
    const state = (...records: AcpRecord[]) =>
      read(records.map(lineOf).join('')).registers.find(op => op.register === 'turn');
    const turn = (s: 'started' | 'completed' | 'aborted', cause?: 'agent-exited' | 'daemon-restart' | 'agent-error') =>
      ({ v: 1, at: AT, kind: 'turn', state: s, ...(cause === undefined ? {} : { cause }) }) as AcpRecord;
    expect(state(EVERY[1]!)).toMatchObject({ value: { state: 'working', since: AT } });
    expect(state(EVERY[8]!)).toMatchObject({ value: { state: 'waiting_approval' } });
    expect(state(EVERY[9]!)).toMatchObject({ value: { state: 'working' } });
    expect(state(EVERY[10]!)).toBeUndefined();
    expect(state(turn('completed'))).toMatchObject({ value: { state: 'idle' } });
    expect(state(turn('aborted'))).toMatchObject({ value: { state: 'idle' } });
    expect(state(turn('aborted', 'agent-error'))).toMatchObject({ value: { state: 'idle' } });
    expect(state(turn('aborted', 'agent-exited'))).toMatchObject({ value: { state: 'exited' } });
    expect(state(turn('aborted', 'daemon-restart'))).toMatchObject({ value: { state: 'exited' } });
  });

  test('token counts set the usage register; the context size alone does not', () => {
    expect(read(all).registers.find(op => op.register === 'usage')).toEqual({
      register: 'usage',
      value: { inputTokens: 7, outputTokens: 3, at: AT as never },
    });
    expect(read(lineOf(EVERY[12]!)).registers).toEqual([]);
    const oneSide = { v: 1, at: AT, kind: 'usage', outputTokens: 4 } as const;
    expect(read(lineOf(oneSide)).registers[0]).toEqual({
      register: 'usage',
      value: { outputTokens: 4, at: AT as never },
    });
  });

  test('a line is read when its newline is written', () => {
    const half = lineOf(EVERY[0]!).slice(0, 20);
    expect(read(half)).toMatchObject({ records: [], consumed: 0 });
    const noisy = `\n${lineOf(EVERY[0]!)}${half}`;
    const out = read(noisy);
    expect(out.records.map(record => record.text)).toEqual(['plant the oak']);
    expect(out.gaps).toEqual([]);
    expect(out.consumed).toBe(bytesOf(noisy).length - bytesOf(half).length);
    // The place is counted in bytes, past lines that hold more bytes than characters.
    const wide = lineOf({ v: 1, at: AT, kind: 'user', text: 'é' });
    expect(read(wide + wide).records[1]?.source?.offset).toBe(bytesOf(wide).length);
  });

  test('a complete line that is no record of the runner is a gap, said once per read, and the rows around it stay', () => {
    const noisy = `not json\n{"format":1,"v":1,"kind":"new-thing"}\nnull\n${lineOf(EVERY[0]!)}`;
    const out = read(noisy);
    expect(out.records.map(record => record.text)).toEqual(['plant the oak']);
    expect(out.gaps).toEqual([{ reason: 'source-rotated' }]);
    // The cursor steps over it only because the gap says so.
    expect(out.consumed).toBe(bytesOf(noisy).length);
    // A blank line is no line of the runner's and loses nothing.
    expect(read('\n\n').gaps).toEqual([]);
  });

  test('every piece of a long message has its own stable id, so a replay after a crash shows each once', () => {
    const piece = (index: number, text: string) =>
      lineOf({ v: 1, at: AT, kind: 'assistant', text, seq: 9, piece: { index, of: 2 } } as unknown as AcpRecord);
    const first = read(piece(0, 'one '));
    const whole = read(piece(0, 'one ') + piece(1, 'two'));
    expect(whole.records.map(record => record.recordId)).toEqual([
      first.records[0]?.recordId,
      expect.stringMatching(/:s9:assistant:1$/u),
    ]);
    expect(new Set(whole.records.map(record => record.recordId)).size).toBe(2);
    // The replay writes piece 0 again at another place: the same id, not a second row.
    const replay = read(piece(0, 'one ') + piece(0, 'one ') + piece(1, 'two'));
    expect(new Set(replay.records.map(record => record.recordId)).size).toBe(2);
  });

  test('a complete line with bytes that are not UTF-8 is a gap, never a record with replacement characters', () => {
    // A valid record whose text holds a lone 0xff byte: lenient decoding would turn it into U+FFFD and keep the row.
    const bad = [...bytesOf(`{"format":1,"v":1,"at":"${AT}","kind":"user","text":"x`), 0xff, ...bytesOf('"}\n')];
    const joined = new Uint8Array([...bad, ...bytesOf(lineOf(EVERY[0]!))]);
    const out = acpTailImplementation.translator.translate({
      input: { source: 'transcript', bytes: joined, from: 0, file: FILE },
    });
    expect(out.records.map(record => record.text)).toEqual(['plant the oak']);
    expect(out.gaps).toEqual([{ reason: 'source-rotated' }]);
    expect(out.consumed).toBe(joined.length);
  });

  test('a blank complete line (empty or only spaces) is ignored: the runner never writes one and it carries no data', () => {
    expect(read('\n').gaps).toEqual([]);
    expect(read('  \t \r\n').gaps).toEqual([]);
    expect(read(`   \n${lineOf(EVERY[0]!)}`).records).toHaveLength(1);
  });

  test('records the runner could not write are a gap row in their place, and a note that says how many', () => {
    const out = read(lineOf({ v: 1, at: AT, kind: 'gap', missing: 12, bytes: 40_000 }));
    expect(out.gaps).toEqual([{ reason: 'source-rotated' }]);
    expect(out.records).toMatchObject([{ kind: 'note', by: 'harness' }]);
    expect(out.records[0]?.text).toContain('12 records');
    expect(out.records[0]?.text).toContain('40 KiB');
  });

  test('a gap that says the tool pairing was reset is a note that says so, not a count of lost records', () => {
    const out = read(lineOf({ v: 1, at: AT, kind: 'gap', missing: 0, bytes: 0, reason: 'tool-ids-reset' }));
    expect(out.gaps).toEqual([{ reason: 'source-rotated' }]);
    expect(out.records).toMatchObject([{ kind: 'note', by: 'harness' }]);
    expect(out.records[0]?.text).toContain('Tool pairing was reset');
  });

  test('a restart in the middle goes on from the cursor; a jump inside one file is a gap', () => {
    const first = lineOf(EVERY[0]!);
    const before = read(first);
    const next = read(lineOf(EVERY[3]!), { from: before.consumed, cursor: before.cursor });
    expect(next.gaps).toEqual([]);
    expect(read(first, { from: 0, cursor: before.cursor }).gaps).toEqual([{ reason: 'source-rotated' }]);
    // Another file is another session, not a gap; a cursor this reader did not write starts afresh.
    const elsewhere = read(first, { cursor: before.cursor, file: '/h/other.0123456789abcdef.jsonl' });
    expect(elsewhere.gaps).toEqual([]);
    expect(read(first, { cursor: 'not mine' }).gaps).toEqual([]);
    expect(read(first, { cursor: '{"v":9}' }).gaps).toEqual([]);
  });

  test('a pane look and a protocol batch say nothing: the file is the whole conversation', () => {
    for (const input of [
      { source: 'pane', look: 'a screen', at: AT as never },
      { source: 'protocol', events: [] },
    ] as const) {
      expect(acpTailImplementation.translator.translate({ input })).toMatchObject({ records: [], consumed: 0 });
      expect(acpTailImplementation.translator.translate({ input, cursor: 'kept' }).cursor).toBe('kept');
    }
  });

  test('the two halves are told apart by their formats, and a send goes over the protocol', () => {
    expect([acpTailImplementation.format, ferretryAcpTailImplementation.format]).toEqual(['acp-v1', 'ferretry-acp-v1']);
    expect(acpTailImplementation.channels).toEqual(['acp']);
  });
});
