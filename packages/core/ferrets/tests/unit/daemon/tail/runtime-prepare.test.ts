import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { DbResult } from '@ferretry/kernel/worker-db';
import { err, ok } from '@ferretry/std';
import type { FerretId, Translator, TranslatorInput, TranslatorOutput } from '../../../../contract/index.ts';
import type { Masker } from '../../../../daemon/lib/tail/conversation.ts';
import { createTailRuntime, cursorStrings } from '../../../../daemon/lib/tail/runtime.ts';
import { createMaskSupply, MASK_CUT_BYTES, type MaskTransport } from '../../../../tail/lib/remote-masker.ts';
import type { TailAppended, TailCheckpoint, TailEntry } from '../../../../daemon/lib/tail-log/writer.ts';

const ferret = 'oak' as FerretId;
const output = (over: Partial<TranslatorOutput> = {}): TranslatorOutput => ({
  records: [],
  registers: [],
  proofs: [],
  gaps: [],
  cursor: '{"at":1}',
  consumed: 1,
  ...over,
});
const translator = (...outputs: TranslatorOutput[]): Translator<string> => ({
  harness: 'fake',
  translate: () => outputs.shift() ?? output(),
});
const input: TranslatorInput<string> = { input: { source: 'protocol', events: ['1'] } };

/** A masker that asks elsewhere: it is told the texts first and answers only those. */
function asking(answer: (texts: readonly string[]) => boolean | Promise<boolean>) {
  const told: (readonly string[])[] = [];
  let known = new Set<string>();
  const masker: Masker = {
    longest: 4,
    mask: text => (known.has(text) ? text.replaceAll('sk-x', '***') : '\u0000missing'),
    prepare: async texts => {
      told.push(texts);
      const yes = await answer(texts);
      known = yes ? new Set(texts) : new Set();
      return yes;
    },
  };
  return { masker, told };
}

function rig(masker: Masker, ...outputs: TranslatorOutput[]) {
  const entries: TailEntry[] = [];
  const checkpoints: TailCheckpoint[] = [];
  const runtime = createTailRuntime<string>({
    ferret,
    boot: 'b',
    translator: translator(...outputs),
    masker,
    log: {
      append: async (entry: TailEntry): Promise<DbResult<TailAppended>> => {
        entries.push(entry);
        return ok({ outcome: 'appended', head: { epoch: 1, seq: entries.length } });
      },
      checkpoint: async (saved: TailCheckpoint) => {
        checkpoints.push(saved);
        return ok(undefined);
      },
    },
    channel: { deliver: () => Promise.resolve({ result: 'refused', reason: 'none' }) },
    clock: fixedClock(),
  });
  return { runtime, entries, checkpoints };
}

describe('a masker that asks elsewhere', () => {
  test('only a complete user record gets a short source identity, without a host path or offset', async () => {
    const { runtime, entries } = rig(
      { longest: 0, mask: text => text },
      output({
        records: [
          { recordId: 'invented-user', kind: 'user', text: 'Invented input.' },
          { recordId: 'invented-assistant', kind: 'assistant-text', text: 'Invented answer.' },
          { recordId: 'invented-tool', kind: 'tool-call', text: 'Invented tool.' },
        ],
      }),
    );
    expect(
      (
        await runtime.ingest({
          input: {
            source: 'transcript',
            bytes: new Uint8Array([10]),
            from: 0,
            file: '/invented-transcript',
            identity: '0123456789abcdef',
          },
        })
      ).ok,
    ).toBe(true);
    const rows = entries.map(entry => JSON.parse(entry.body));
    expect(rows[0].source).toEqual({ via: 'transcript', identity: '0123456789abcdef' });
    expect(rows[1].source).toBeUndefined();
    expect(rows[2].source).toBeUndefined();
    const { source, ...plain } = rows[0];
    console.log(
      JSON.stringify({
        completeUserSourceBytes:
          Buffer.byteLength(JSON.stringify({ ...plain, source })) - Buffer.byteLength(JSON.stringify(plain)),
      }),
    );
  });

  test('without a proved file generation a full user record gets no invented source', async () => {
    const { runtime, entries } = rig(
      { longest: 0, mask: text => text },
      output({ records: [{ recordId: 'invented-user', kind: 'user', text: 'Invented input.' }] }),
    );
    expect(
      (
        await runtime.ingest({
          input: { source: 'transcript', bytes: new Uint8Array([10]), from: 0, file: '/invented-transcript' },
        })
      ).ok,
    ).toBe(true);
    expect(JSON.parse(entries[0]?.body ?? '{}').source).toBeUndefined();
  });

  test('a shortened user record keeps its existing original length instead of a complete identity', async () => {
    const text = 'x'.repeat(70_000);
    const { runtime, entries } = rig(
      { longest: 0, mask: text => text },
      output({ records: [{ recordId: 'invented-cut-user', kind: 'user', text }] }),
    );
    expect(
      (
        await runtime.ingest({
          input: {
            source: 'transcript',
            bytes: new Uint8Array([10]),
            from: 0,
            file: '/invented-transcript',
            identity: '0123456789abcdef',
          },
        })
      ).ok,
    ).toBe(true);
    expect(JSON.parse(entries[0]?.body ?? '{}').source).toEqual({
      via: 'transcript',
      file: '/invented-transcript',
      offset: 0,
      length: text.length,
    });
  });

  test('is told every text of the input before any is masked: records, gaps, approvals, partials, cursors', async () => {
    const { masker, told } = asking(() => true);
    const { runtime, entries } = rig(
      masker,
      output({
        records: [{ recordId: 'r1', kind: 'assistant-text', text: 'key sk-x' }],
        gaps: [{ reason: 'reconnect' }, { reason: 'too-large', filledBy: 'r9' }],
        registers: [
          { register: 'approvals', upsert: { id: 'a', kind: 'command', summary: 'run sk-x', options: ['accept'] } },
          { register: 'approvals', remove: 'z' },
          { register: 'partial', value: { recordId: 'p', text: 'draft sk-x' } },
          { register: 'partial', value: null },
        ],
      }),
    );
    const result = await runtime.ingest(input);
    expect(result.ok).toBe(true);
    const texts = told.flat();
    for (const wanted of ['key sk-x', 'gap:reconnect', 'gap:too-large:r9', 'run sk-x', 'draft sk-x', '{"at":1}'])
      expect(texts).toContain(wanted);
    expect(entries.map(entry => JSON.stringify(entry))).not.toContain('"key sk-x"');
    expect(JSON.stringify(entries)).toContain('key ***');
  });

  test('a saved cursor is told too, before the translator sees it', async () => {
    const { masker, told } = asking(() => true);
    const { runtime } = rig(masker, output(), output({ cursor: '{"at":2}' }));
    await runtime.ingest(input);
    await runtime.ingest(input);
    expect(told.flat().filter(text => text === '{"at":1}').length).toBeGreaterThanOrEqual(2);
  });

  test('one that cannot answer, rejects or says no leaves nothing logged, saves no progress and does not run twice over', async () => {
    for (const answer of [() => false, () => Promise.reject(new Error('link down'))]) {
      const { masker } = asking(answer);
      const { runtime, entries, checkpoints } = rig(
        masker,
        output({ records: [{ recordId: 'r1', kind: 'assistant-text', text: 'a' }] }),
      );
      const result = await runtime.ingest(input);
      expect(result).toEqual(err({ kind: 'masks-unavailable' }));
      expect(entries).toEqual([]);
      expect(checkpoints).toEqual([]);
    }
  });

  test('one that answers for the translator output but not for the saved cursor refuses before the translator runs', async () => {
    let calls = 0;
    const { masker } = asking(() => {
      calls += 1;
      return calls === 1;
    });
    const { runtime, entries } = rig(
      masker,
      output({ records: [{ recordId: 'r1', kind: 'assistant-text', text: 'a' }] }),
      output(),
    );
    await runtime.ingest(input);
    expect(entries).toHaveLength(1);
    const next = await runtime.ingest(input);
    expect(next).toEqual(err({ kind: 'masks-unavailable' }));
    expect(entries).toHaveLength(1);
  });
});

describe('every string a cursor check masks', () => {
  test('is the cursor, each quoted token in it and each of those decoded in turn', () => {
    expect(cursorStrings('{"a":"b"}')).toEqual(['{"a":"b"}', 'b', 'a']);
    expect(cursorStrings('plain')).toEqual(['plain']);
  });

  test('is nothing for a cursor that is too long, has too many strings or holds a token that does not decode', () => {
    expect(cursorStrings('x'.repeat(20), 10)).toBeUndefined();
    expect(cursorStrings(`[${Array.from({ length: 1100 }, () => '"a"').join(',')}]`, 64 * 1024)).toBeUndefined();
    expect(cursorStrings('"\\u12"')).toBeUndefined();
  });
});

describe('a record too large to mask whole (review of part 2)', () => {
  const SECRET = 'sk-live-0123456789abcdef';
  const daemon = (down = false): MaskTransport => ({
    ask: async (_ferret, texts) =>
      down
        ? { ok: false, error: { code: 'closed', sentence: 'closed' } }
        : {
            ok: true,
            value: {
              masked: texts.map(text => text.replaceAll(SECRET, '[MASKED]')),
              partial: texts.map(text => text.replaceAll(SECRET, '[MASKED]').slice(0, Math.max(0, text.length - 11))),
            },
          },
  });
  const big = `${'x'.repeat(MASK_CUT_BYTES - 4 - 10)}${SECRET}${'y'.repeat(600 * 1024)}`;

  test('is stored cut and marked, the next record is stored after it, and a secret across the cut shows nowhere', async () => {
    const supply = createMaskSupply({ transport: daemon(), clock: fixedClock() });
    const { runtime, entries } = rig(
      supply.forFerret('oak'),
      output({ records: [{ recordId: 'r1', kind: 'assistant-text', text: big }], cursor: '{"at":1}' }),
      output({ records: [{ recordId: 'r2', kind: 'assistant-text', text: 'hello' }], cursor: '{"at":2}' }),
    );
    expect((await runtime.ingest(input)).ok).toBe(true);
    expect((await runtime.ingest(input)).ok).toBe(true);
    expect(entries.map(entry => entry.recordId)).toEqual(['r1', 'r2']);
    const first = JSON.parse(entries[0]?.body ?? '{}') as { text: string; source?: { length: number } };
    expect(first.source?.length).toBe(big.length);
    expect(first.text.length).toBeLessThan(MASK_CUT_BYTES);
    expect(first.text).not.toContain('sk-live');
    expect(entries[0]?.body).not.toContain(SECRET);
    const second = JSON.parse(entries[1]?.body ?? '{}') as { text: string; source?: unknown };
    expect(second.text).toBe('hello');
    expect(second.source).toBeUndefined();
  });

  test('a daemon that calls a long prefix too large gets a shorter one: the stored text is that safe prefix, marked, not cut again', async () => {
    const limited: MaskTransport = {
      ask: async (_ferret, texts) =>
        texts.some(text => text.length > 40 * 1024)
          ? { ok: false, error: { code: 'too-large', sentence: 'too large' } }
          : {
              ok: true,
              value: { masked: texts.map(text => text), partial: texts.map(text => text.slice(0, text.length - 11)) },
            },
    };
    const supply = createMaskSupply({ transport: limited, clock: fixedClock() });
    const text = 'z'.repeat(300 * 1024);
    const { runtime, entries } = rig(
      supply.forFerret('oak'),
      output({ records: [{ recordId: 'r1', kind: 'assistant-text', text }] }),
    );
    expect((await runtime.ingest(input)).ok).toBe(true);
    const stored = JSON.parse(entries[0]?.body ?? '{}') as { text: string; source?: { length: number } };
    expect(stored.source?.length).toBe(text.length);
    expect(stored.text.length).toBeGreaterThan(1024);
    expect(stored.text.length).toBeLessThanOrEqual(40 * 1024);
    expect(stored.text).not.toContain('…');
  });

  test('what an ingest asked about is let go when it is over, and a daemon that is down still keeps the place and logs nothing', async () => {
    const supply = createMaskSupply({ transport: daemon(), clock: fixedClock() });
    const oak = supply.forFerret('oak');
    const { runtime } = rig(oak, output({ records: [{ recordId: 'r1', kind: 'assistant-text', text: 'quiet' }] }));
    await runtime.ingest(input);
    expect(oak.mask('quiet')).toBe('\u0000masks-missing\u0000');
    const down = createMaskSupply({ transport: daemon(true), clock: fixedClock() });
    const stopped = rig(
      down.forFerret('oak'),
      output({ records: [{ recordId: 'r1', kind: 'assistant-text', text: big }] }),
    );
    expect(await stopped.runtime.ingest(input)).toEqual(err({ kind: 'masks-unavailable' }));
    expect(stopped.entries).toEqual([]);
    expect(stopped.checkpoints).toEqual([]);
  });
});
