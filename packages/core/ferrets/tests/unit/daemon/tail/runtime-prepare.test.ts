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

function rig(masker: Masker, ...rest: (TranslatorOutput | string | undefined)[]) {
  const outputs = rest.filter((item): item is TranslatorOutput => typeof item === 'object');
  const cursor = rest.find((item): item is string => typeof item === 'string');
  const entries: TailEntry[] = [];
  const checkpoints: TailCheckpoint[] = [];
  const runtime = createTailRuntime<string>({
    ferret,
    boot: 'b',
    translator: translator(...outputs),
    masker,
    ...(cursor === undefined ? {} : { cursor }),
    log: {
      head: async () => ok({ epoch: 1, seq: entries.length }),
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
  test('prepares tool names and persists only the masked display metadata', async () => {
    const { masker, told } = asking(() => true);
    const { runtime, entries } = rig(
      masker,
      output({
        records: [{ recordId: 'call', kind: 'tool-call', tool: { name: 'run-sk-x', id: 'call' } }],
      }),
    );
    expect((await runtime.ingest(input)).ok).toBe(true);
    expect(told.flat()).toContain('run-sk-x');
    expect(JSON.parse(entries[0]!.body).tool).toMatchObject({ name: 'run-***' });
    // Every id is opaque: nothing of the raw one is stored.
    expect(JSON.parse(entries[0]!.body).tool.id).toMatch(/^[0-9a-f]{32}$/u);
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
    const first = JSON.parse(entries[0]?.body ?? '{}') as { text: string; clipped?: number };
    expect(first.clipped).toBe(big.length);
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
    const stored = JSON.parse(entries[0]?.body ?? '{}') as { text: string; clipped?: number };
    expect(stored.clipped).toBe(text.length);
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

describe('a masker that asks elsewhere is told every word a row stores', () => {
  const transcript: TranslatorInput<string> = {
    input: { source: 'transcript', bytes: new Uint8Array(), from: 0, file: 'a.jsonl' },
  };

  test('the key of a send proof is prepared, so `sent` stays on the row', async () => {
    const { masker, told } = asking(() => true);
    const { runtime, entries } = rig(
      masker,
      output({
        records: [{ recordId: 'u1', kind: 'user', text: 'hi' }],
        proofs: [{ key: 'send-key-1', recordId: 'u1', via: 'protocol-echo' }],
      }),
    );
    expect((await runtime.ingest(transcript)).ok).toBe(true);
    expect(told.flat()).toContain('send-key-1');
    expect(JSON.parse(entries[0]!.body).sent).toEqual({ key: 'send-key-1', via: 'protocol-echo' });
  });

  test('a tool call id is masked like text: told first, never stored with a secret in it, and one stable id pairs the call, its result and its app', async () => {
    const { masker, told } = asking(() => true);
    const raw = 'call-sk-x-1';
    const { runtime, entries } = rig(
      masker,
      output({
        records: [
          { recordId: 'a', kind: 'tool-call', tool: { name: 'run', id: raw } },
          { recordId: 'b', kind: 'tool-result', tool: { name: 'run', id: raw } },
          {
            recordId: 'c',
            kind: 'tool-result',
            tool: { name: 'chart', id: raw },
            app: { server: 's', tool: 'chart', resourceUri: 'ui://s/chart', sha256: 'a'.repeat(64), bytes: 3 },
          },
          { recordId: 'd', kind: 'tool-call', tool: { name: 'run', id: 'plain' } },
        ],
      }),
    );
    expect((await runtime.ingest(input)).ok).toBe(true);
    expect(told.flat()).toContain(raw);
    const ids = entries.map(entry => (JSON.parse(entry.body) as { tool?: { id: string } }).tool?.id);
    expect(JSON.stringify(entries.map(entry => entry.body))).not.toContain('sk-x');
    // The three rows of the one call carry ONE id, which is neither the raw one nor the masked words; so does every other id.
    expect(new Set(ids.slice(0, 3)).size).toBe(1);
    expect(ids[0]).not.toBe(raw);
    expect(ids[0]).toMatch(/^[0-9a-f]{16,}$/u);
    expect(ids[3]).toMatch(/^[0-9a-f]{16,}$/u);
    expect(ids[3]).not.toBe('plain');
    expect(ids[3]).not.toBe(ids[0]);
  });

  test('an id masked on a LATER read than the one that wrote the call still never shows the secret', async () => {
    // The secret was registered after the call row was written: the result of the same call, read now, is the one the masker changes.
    const { masker } = asking(() => true);
    const { runtime, entries } = rig(
      masker,
      output({ records: [{ recordId: 'later', kind: 'tool-result', tool: { name: 'run', id: 'call-sk-x-9' } }] }),
    );
    expect((await runtime.ingest(input)).ok).toBe(true);
    expect(entries[0]!.body).not.toContain('sk-x');
  });

  test('every word of an app is prepared, so the app stays and is masked word by word', async () => {
    const { masker, told } = asking(() => true);
    const app = {
      server: 'srv-sk-x',
      tool: 'chart',
      resourceUri: 'ui://srv/chart',
      sha256: 'a'.repeat(64),
      serverDigest: 'digest-12345',
      bytes: 3,
      csp: { connectDomains: ['api.example.test'], resourceDomains: ['cdn.example.test'] },
    };
    const { runtime, entries } = rig(
      masker,
      output({ records: [{ recordId: 'r1', kind: 'tool-result', tool: { name: 't', id: 'c' }, app }] }),
    );
    expect((await runtime.ingest(transcript)).ok).toBe(true);
    for (const wanted of [
      'srv-sk-x',
      'chart',
      'ui://srv/chart',
      'digest-12345',
      'api.example.test',
      'cdn.example.test',
    ])
      expect(told.flat()).toContain(wanted);
    expect(JSON.parse(entries[0]!.body).app).toMatchObject({
      server: 'srv-***',
      csp: { connectDomains: ['api.example.test'] },
    });
  });

  test('a masker that cannot be prepared leaves the field off rather than guessing', async () => {
    const { masker } = asking(() => false);
    const { runtime, entries } = rig(
      masker,
      output({
        records: [{ recordId: 'u1', kind: 'user', text: 'hi' }],
        proofs: [{ key: 'send-key-1', recordId: 'u1', via: 'transcript' }],
      }),
    );
    expect((await runtime.ingest(transcript)).ok).toBe(false);
    expect(entries).toEqual([]);
  });
});

describe('one opaque correlation id per tool call, from its ORIGINAL id (F3)', () => {
  const idOf = (entry: TailEntry) => (JSON.parse(entry.body) as { tool?: { id: string } }).tool?.id;
  /** A masker that hides every `sk-x` and `sk-y` (both become the same words) from the moment it is switched on. */
  function switchable() {
    const state = { on: false };
    const masker: Masker = { longest: 4, mask: text => (state.on ? text.replace(/sk-[xy]/gu, '***') : text) };
    return { state, masker };
  }

  test('two raw ids that mask to the same words keep two ids', async () => {
    const { state, masker } = switchable();
    state.on = true;
    const { runtime, entries } = rig(
      masker,
      output({
        records: [
          { recordId: 'a', kind: 'tool-call', tool: { name: 'run', id: 'call-sk-x-1' } },
          { recordId: 'b', kind: 'tool-call', tool: { name: 'run', id: 'call-sk-y-1' } },
        ],
      }),
    );
    expect((await runtime.ingest(input)).ok).toBe(true);
    expect(new Set(entries.map(idOf)).size).toBe(2);
  });

  test('a mask that arrives between the call and its result does not break the pairing', async () => {
    const { state, masker } = switchable();
    const { runtime, entries } = rig(
      masker,
      output({ records: [{ recordId: 'call', kind: 'tool-call', tool: { name: 'run', id: 'call-sk-x-1' } }] }),
      output({ records: [{ recordId: 'result', kind: 'tool-result', tool: { name: 'run', id: 'call-sk-x-1' } }] }),
    );
    expect((await runtime.ingest(input)).ok).toBe(true);
    state.on = true;
    expect((await runtime.ingest(input)).ok).toBe(true);
    expect(entries.map(idOf)[0]).toBe(entries.map(idOf)[1]);
    expect(JSON.stringify(entries.map(entry => entry.body))).not.toContain('sk-x');
  });

  test('the salt is kept in the checkpoint: a restart gives the same id, another ferret’s checkpoint another', async () => {
    const { masker } = switchable();
    const first = rig(
      masker,
      output({ records: [{ recordId: 'c', kind: 'tool-call', tool: { name: 'r', id: 'raw-1' } }] }),
    );
    expect((await first.runtime.ingest(input)).ok).toBe(true);
    const saved = first.checkpoints.at(-1)?.cursors;
    expect(saved).toMatch(/"salt":"[0-9a-f]{32}"/u);
    // The raw id is never saved, and the salt is no secret of anyone's.
    expect(saved).not.toContain('raw-1');
    const again = rig(
      masker,
      output({ records: [{ recordId: 'd', kind: 'tool-result', tool: { name: 'r', id: 'raw-1' } }] }),
      saved,
    );
    expect((await again.runtime.ingest(input)).ok).toBe(true);
    expect(idOf(again.entries[0]!)).toBe(idOf(first.entries[0]!));
    const other = rig(
      masker,
      output({ records: [{ recordId: 'e', kind: 'tool-call', tool: { name: 'r', id: 'raw-1' } }] }),
    );
    expect((await other.runtime.ingest(input)).ok).toBe(true);
    expect(idOf(other.entries[0]!)).not.toBe(idOf(first.entries[0]!));
  });
});
