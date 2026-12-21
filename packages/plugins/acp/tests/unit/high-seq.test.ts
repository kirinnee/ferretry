import { realClock } from '../support/clock.ts';
import { describe, expect, test } from 'bun:test';
import type { Redaction, StatePort } from '@ferretry/kernel/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { AcpRecord } from '../../contract/index.ts';
import { TranscriptFiles } from '../../daemon/adapters/transcripts.ts';

const FERRET = ferretId('f-high-seq');
const NOW = '2026-12-08T00:00:00.000Z';
const hide: Redaction = {
  read: async (fn: (scope: { text: (value: string) => string }) => unknown) => fn({ text: (value: string) => value }),
} as unknown as Redaction;

/** A state whose transcript tail is bounded like the real store's: only the newest records that fit `maxBytes` come back. */
function boundedState(): StatePort {
  const lines = new Map<string, unknown[]>();
  const documents = new Map<string, unknown>();
  const at = (file: { name: string }, name?: string) => `${file.name}/${name ?? ''}`;
  return {
    async append(file: { name: string }, entry: unknown, name?: string) {
      lines.set(at(file, name), [...(lines.get(at(file, name)) ?? []), entry]);
    },
    async tail(file: { name: string }, options: { name?: string; maxBytes: number }) {
      const kept: unknown[] = [];
      let bytes = 0;
      for (const record of [...(lines.get(at(file, options.name)) ?? [])].reverse()) {
        bytes += JSON.stringify(record).length + 1;
        if (bytes > options.maxBytes) break;
        kept.unshift(record);
      }
      return { records: kept, unreadable: 0 };
    },
    async read(file: { name: string }, name?: string) {
      return { ok: true, value: documents.get(at(file, name)) };
    },
    async update(file: { name: string }, fn: (current: unknown) => unknown, name?: string) {
      const current = documents.get(at(file, name));
      const next = fn(current);
      if (next !== current) documents.set(at(file, name), next);
      return { ok: true, value: next };
    },
  } as unknown as StatePort;
}

const numbered = (seq: number): AcpRecord => ({ v: 1, at: NOW, kind: 'usage', seq, used: 1, size: 2 }) as AcpRecord;
const huge = (): AcpRecord => ({ v: 1, at: NOW, kind: 'user', text: 'x'.repeat(1.2 * 1024 * 1024) }) as AcpRecord;

describe('the highest recorded seq', () => {
  test('survives a tail of more than 1 MiB that holds no numbered record', async () => {
    const files = new TranscriptFiles(realClock, boundedState(), hide);
    const name = files.nameOf(FERRET, 'sess-1');
    await files.append(name, [numbered(1), numbered(2), numbered(7)]);
    await files.append(name, [huge()]);
    // The tail read sees only the huge, unnumbered record...
    expect((await files.records(name, 50)).every(record => record.seq === undefined)).toBe(true);
    // ...and the kept marker still says where the agent's numbering stands.
    expect(await files.highSeq(name)).toBe(7);
  });

  test('never goes down, and a transcript with no numbered record reads 0', async () => {
    const files = new TranscriptFiles(realClock, boundedState(), hide);
    const name = files.nameOf(FERRET, 'sess-2');
    expect(await files.highSeq(name)).toBe(0);
    await files.append(name, [numbered(5)]);
    await files.append(name, [numbered(3)]);
    expect(await files.highSeq(name)).toBe(5);
  });

  test('a restarted reader (a new TranscriptFiles on the same state) reads the same number', async () => {
    const state = boundedState();
    const first = new TranscriptFiles(realClock, state, hide);
    const name = first.nameOf(FERRET, 'sess-3');
    await first.append(name, [numbered(4)]);
    await first.append(name, [huge()]);
    expect(await new TranscriptFiles(realClock, state, hide).highSeq(name)).toBe(4);
  });
});
