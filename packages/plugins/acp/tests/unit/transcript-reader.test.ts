import { describe, expect, test } from 'bun:test';
import type { FerretId, KernelPorts } from '@ferretry/kernel/contract';
import type { AcpApi, AcpRecord } from '../../contract/index.ts';
import {
  acpHarnessReaders,
  acpTranscriptEntries,
  acpTranscriptUsage,
  maskJson,
} from '../../contract/transcript-reader.ts';

const at = (second: number) => `2026-12-17T09:00:${String(second).padStart(2, '0')}.000Z`;
const RECORDS: readonly AcpRecord[] = [
  { v: 1, at: at(1), kind: 'user', text: 'say ok' },
  { v: 1, at: at(2), kind: 'turn', state: 'started' },
  { v: 1, at: at(3), kind: 'thought', text: 'thinking' },
  { v: 1, at: at(4), kind: 'tool', id: 't1', title: 'Read a.txt', tool: 'read', status: 'pending', input: '{"p":"a"}' },
  { v: 1, at: at(4), kind: 'tool', id: 't2' },
  { v: 1, at: at(5), kind: 'tool-update', id: 't1', status: 'completed', output: 'contents' },
  { v: 1, at: at(5), kind: 'tool-update', id: 't2' },
  { v: 1, at: at(6), kind: 'permission', tool: 'Run ls', asked: ['Allow once'], chose: 'Allow once', auto: true },
  { v: 1, at: at(7), kind: 'permission', tool: 'Run rm', asked: ['Allow once'] },
  { v: 1, at: at(8), kind: 'permission', tool: 'Run pwd', asked: ['Allow once'], chose: 'Reject' },
  { v: 1, at: at(9), kind: 'assistant', text: 'ok' },
  { v: 1, at: at(9), kind: 'assistant', text: 'ok' },
  { v: 1, at: at(10), kind: 'usage', used: 10, size: 1000 },
  { v: 1, at: at(11), kind: 'usage', inputTokens: 11, outputTokens: 7 },
  { v: 1, at: at(12), kind: 'usage', outputTokens: 5 },
  { v: 1, at: at(13), kind: 'error', message: 'the agent reported an error' },
];

const F = 'f1' as FerretId;
const SECRET = 'sk-PLANTED-0123456789';
function kernel(sleep: (signal: AbortSignal) => Promise<void> = async () => {}, withAsync = false) {
  const text = (value: string) => value.split(SECRET).join('***');
  return {
    redaction: {
      read: async (use: (scope: unknown) => Promise<unknown>) =>
        await use({ text, ...(withAsync ? { textAsync: async (value: string) => text(value) } : {}) }),
    },
    clock: { sleep: async (_ms: unknown, signal: AbortSignal) => await sleep(signal) },
  } as unknown as Pick<KernelPorts, 'redaction' | 'clock'>;
}
const port = (records: readonly AcpRecord[]): AcpApi =>
  ({ records: async (_f: string, limit: number) => records.slice(-limit) }) as unknown as AcpApi;

describe('the ACP transcript a harness reads', () => {
  test('every kind a person reads becomes an entry; reasoning, usage and turn markers do not, and a repeat is counted', async () => {
    const entries = await acpTranscriptEntries(RECORDS);
    expect(entries.map(entry => entry.role)).toEqual([
      'user',
      'tool',
      'tool',
      'tool',
      'tool',
      'system',
      'system',
      'system',
      'assistant',
      'assistant',
      'system',
    ]);
    expect(entries[2]?.text).toBe('tool call');
    expect(entries[4]?.text).toBe('');
    expect(entries.slice(5, 8).map(entry => entry.text)).toEqual([
      'Allowed once “Allow once” for: Run ls',
      'Asked to allow: Run rm',
      'Chose “Reject” for: Run pwd',
    ]);
    expect(entries[9]?.id).toBe(`${entries[8]?.id}-2`);
  });
  test('usage counts only turns that reported tokens', () => {
    expect(acpTranscriptUsage(RECORDS).map(turn => [turn.inputTokens, turn.outputTokens])).toEqual([
      [11, 7],
      [0, 5],
    ]);
  });
  test('reads are masked (sliced when the scope slices), paged by cursor, and found by id', async () => {
    const secret: readonly AcpRecord[] = [
      { v: 1, at: at(1), kind: 'user', text: `key ${SECRET}` },
      { v: 1, at: at(2), kind: 'tool', id: 't', title: 'x', input: `{"k":"${SECRET}"}` },
      { v: 1, at: at(3), kind: 'assistant', text: 'done' },
    ];
    for (const sliced of [false, true]) {
      const { transcript, usage } = acpHarnessReaders(
        kernel(async () => {}, sliced),
        () => port(secret),
      );
      const all = await transcript.read(F);
      expect(all[0]?.text).toBe('key ***');
      expect(JSON.stringify(all[1]?.data)).not.toContain(SECRET);
      expect(await transcript.read(F, all[0]?.id, 1)).toEqual(all.slice(1, 2));
      expect(await transcript.read(F, 'no-such-entry')).toEqual([]);
      expect(await transcript.find(F, all[2]?.id ?? '')).toEqual(all[2]);
      expect(await usage.turns(F)).toEqual([]);
    }
  });
  test('usage turns since an instant, and no port reads as empty', async () => {
    const { usage, transcript } = acpHarnessReaders(kernel(), () => port(RECORDS));
    const turns = await usage.turns(F);
    expect(await usage.turns(F, turns[1]?.at)).toHaveLength(1);
    const none = acpHarnessReaders(kernel(), () => undefined);
    expect(await none.transcript.read(F)).toEqual([]);
    expect(await transcript.read(F, undefined, 2)).toHaveLength(2);
  });
  test('follow yields each entry once, sleeps between polls, and ends on an abort without an error', async () => {
    const readers = acpHarnessReaders(
      kernel(async signal => {
        await new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
      }),
      () => port(RECORDS.slice(0, 1)),
    );
    const abort = new AbortController();
    const iterator = readers.transcript.follow(F, abort.signal)[Symbol.asyncIterator]();
    expect((await iterator.next()).done).toBe(false);
    const idle = iterator.next();
    await Bun.sleep(5);
    abort.abort();
    expect((await idle).done).toBe(true);
    const stopped = new AbortController();
    stopped.abort();
    for await (const _ of readers.transcript.follow(F, stopped.signal)) throw new Error('read after abort');
  });
  test('an abort between entries ends the read, and a sleep that fails for another reason is raised', async () => {
    const records: readonly AcpRecord[] = [
      { v: 1, at: at(1), kind: 'user', text: 'a' },
      { v: 1, at: at(2), kind: 'user', text: 'b' },
    ];
    const abort = new AbortController();
    const seen: string[] = [];
    for await (const entry of acpHarnessReaders(kernel(), () => port(records)).transcript.follow(F, abort.signal)) {
      seen.push(entry.id);
      abort.abort();
    }
    expect(seen).toHaveLength(1);
    const failing = acpHarnessReaders(
      kernel(async () => {
        throw new Error('clock broke');
      }),
      () => port(records.slice(0, 1)),
    );
    const live = new AbortController();
    await expect(
      (async () => {
        for await (const _ of failing.transcript.follow(F, live.signal)) {
          /* drain */
        }
      })(),
    ).rejects.toThrow('clock broke');
  });
});

describe('masking a JSON value', () => {
  test('strings are masked wherever they sit, other values pass through', async () => {
    const mask = async (text: string) => text.split(SECRET).join('***');
    expect(await maskJson({ a: [SECRET, 1, null, { b: `x${SECRET}` }], c: true }, mask)).toEqual({
      a: ['***', 1, null, { b: 'x***' }],
      c: true,
    });
  });
});
