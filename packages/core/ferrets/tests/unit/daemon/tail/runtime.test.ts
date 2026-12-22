import { describe, expect, test } from 'bun:test';
import { literalMasker } from './masking.ts';
import { fixedClock } from '@ferretry/kernel/testing';
import type { DbFailure, DbResult } from '@ferretry/kernel/worker-db';
import { err, instantFromEpochMs, ok } from '@ferretry/std';
import type {
  AttemptSettled,
  DeliverRequest,
  FerretId,
  RegisterOp,
  SendProof,
  Translator,
  TranslatorInput,
  TranslatorOutput,
  UnifiedRecord,
} from '../../../../contract/index.ts';
import type { Masker } from '../../../../daemon/lib/tail/conversation.ts';
import { LANE_LIMITS } from '../../../../daemon/lib/tail/lanes.ts';
import {
  BODY_KEEP_OVER,
  CHECKPOINT_COALESCE_MS,
  MAX_TRANSCRIPT_SOURCES,
  createTailRuntime,
  type TailRuntimeDeps,
} from '../../../../daemon/lib/tail/runtime.ts';
import { parseSavedRegisters, savedRegisters } from '../../../../daemon/lib/tail/registers.ts';
import type { TailAppended, TailCheckpoint, TailEntry } from '../../../../daemon/lib/tail-log/writer.ts';

const ferret = 'oak' as FerretId;
const masker: Masker = literalMasker();

const rec = (recordId: string, over: Partial<UnifiedRecord> = {}): UnifiedRecord => ({
  recordId,
  kind: 'assistant-text',
  text: `text of ${recordId}`,
  ...over,
});
const out = (over: Partial<TranslatorOutput> = {}): TranslatorOutput => ({
  records: [],
  registers: [],
  proofs: [],
  gaps: [],
  cursor: 'c1',
  consumed: 1,
  ...over,
});

/** A translator that answers the outputs it is given, one per call, and remembers what it was asked. */
const scripted = (
  ...outputs: (TranslatorOutput | Error)[]
): Translator<string> & { readonly asked: TranslatorInput<string>[] } => {
  const asked: TranslatorInput<string>[] = [];
  return {
    harness: 'fake',
    asked,
    translate: input => {
      asked.push(input);
      const next = outputs.shift();
      if (next === undefined) throw new Error('script ran out');
      if (next instanceof Error) throw next;
      return next;
    },
  };
};

const protocol = (...events: string[]): TranslatorInput<string> => ({ input: { source: 'protocol', events } });
const transcript = (from: number): TranslatorInput<string> => ({
  input: { source: 'transcript', bytes: new Uint8Array(), from, file: 'a.jsonl' },
});

/** A log that remembers ids like the real one: a second entry with a known id is a `duplicate`. */
const fakeLog = () => {
  const entries: TailEntry[] = [];
  const fail: DbFailure[] = [];
  const hold: { gate?: Promise<void>; checkpoint?: Promise<void>; failCheckpoint?: boolean } = {};
  const checkpoints: TailCheckpoint[] = [];
  const pending = new Set<string>();
  return {
    head: async () => ok({ epoch: 1, seq: entries.length }),
    entries,
    fail,
    checkpoints,
    checkpoint: async (saved: TailCheckpoint) => {
      checkpoints.push(saved);
      await hold.checkpoint;
      if (hold.failCheckpoint === true) return err<DbFailure>({ kind: 'failed', message: 'disk' });
      const last = entries.at(-1);
      if (last !== undefined)
        entries[entries.length - 1] = {
          ...last,
          sourceOffset: saved.sourceOffset,
          view: { registers: saved.registers, cursors: saved.cursors },
        };
      for (const record of saved.records) pending.delete(record.recordId);
      return ok(undefined);
    },
    hold,
    append: async (entry: TailEntry): Promise<DbResult<TailAppended>> => {
      await hold.gate;
      const failure = fail.shift();
      if (failure !== undefined) return err(failure);
      const known = entries.some(e => e.recordId === entry.recordId);
      if (!known) {
        entries.push(entry);
        pending.add(entry.recordId);
      }
      if (known && pending.has(entry.recordId))
        return ok({ outcome: 'replayed', head: { epoch: 1, seq: entries.length }, sent: JSON.parse(entry.body).sent });
      return ok({ outcome: known ? 'duplicate' : 'appended', head: { epoch: 1, seq: entries.length } });
    },
  };
};

const rig = (translator: Translator<string>, over: Partial<TailRuntimeDeps<string>> = {}) => {
  const log = fakeLog();
  const time = fixedClock();
  const delivered: DeliverRequest[] = [];
  const channel = {
    answer: (): Promise<AttemptSettled['result']> => Promise.resolve({ result: 'acked', key: 'k1' }),
    deliver(request: DeliverRequest) {
      delivered.push(request);
      return this.answer();
    },
  };
  const runtime = createTailRuntime<string>({
    ferret,
    boot: 'boot-a',
    translator,
    masker,
    log,
    channel,
    clock: time,
    ...over,
  });
  return { runtime, log, time, channel, delivered };
};

describe('ingest: translate → mask → log', () => {
  test('records are masked once, written as rows with the source offset kept in the LAST row, and the view saved with it', async () => {
    // Arrange
    const translator = scripted(
      out({
        records: [rec('r1', { text: 'the key is sk-secret' }), rec('r2', { at: instantFromEpochMs(5_000) })],
        registers: [{ register: 'turn', value: { state: 'working', since: instantFromEpochMs(1) } }],
        consumed: 120,
        cursor: 'c-9',
      }),
    );
    const { runtime, log, time } = rig(translator);

    // Act
    const result = await runtime.ingest(transcript(1_000));

    // Assert
    expect(result).toEqual({
      ok: true,
      value: {
        stored: 2,
        duplicates: 0,
        merged: 0,
        gaps: 0,
        proofs: 0,
        changed: ['turn'],
        cursor: 'c-9',
        offset: 1_120,
      },
    });
    expect(log.entries.map(e => [e.recordId, e.sourceOffset, e.atMs])).toEqual([
      ['r1', 0, time.nowMs()],
      ['r2', 1_120, 5_000],
    ]);
    expect(JSON.parse(log.entries[0]!.body)).toEqual({
      recordId: 'r1',
      kind: 'assistant-text',
      text: 'the key is ***',
      seenVia: ['transcript'],
    });
    expect(log.entries[0]!.view).toBeUndefined();
    expect(Object.values(JSON.parse(log.entries[1]!.view!.cursors!).sources)).toEqual([
      { offset: 1_120, cursor: 'c-9', file: 'a.jsonl' },
    ]);
    expect(parseSavedRegisters(log.entries[1]!.view!.registers!).turn?.value.state).toBe('working');
  });

  test('the same record seen by the protocol first and the transcript later is ONE row (T2)', async () => {
    const translator = scripted(
      out({ records: [rec('item-1')] }),
      out({ records: [rec('item-1'), rec('item-2')], cursor: 'c2' }),
    );
    const { runtime, log } = rig(translator);

    await runtime.ingest(protocol('e1'));
    const second = await runtime.ingest(transcript(0));

    expect(log.entries.map(e => e.recordId)).toEqual(['item-1', 'item-2']);
    expect(second).toMatchObject({ ok: true, value: { stored: 1, merged: 1 } });
  });

  test('a record the log already holds (the memory is gone) is a duplicate, never a second row', async () => {
    const same = out({ records: [rec('a')] });
    const first = rig(scripted(same, same), { remember: 1 });
    await first.runtime.ingest(protocol('e'));
    // A second runtime with an empty memory over the same log.
    const second = createTailRuntime<string>({
      ferret,
      boot: 'b2',
      translator: scripted(same),
      masker,
      log: first.log,
      channel: first.channel,
      clock: first.time,
    });
    expect(await second.ingest(protocol('e'))).toMatchObject({ ok: true, value: { stored: 0, duplicates: 1 } });
    expect(first.log.entries).toHaveLength(1);
  });

  test('a gap becomes a record before the records that follow it, with the same id when read again', async () => {
    const gapped = out({ gaps: [{ reason: 'reconnect', filledBy: 'item-3' }], records: [rec('item-3')], cursor: 'c5' });
    const { runtime, log } = rig(scripted(gapped, gapped));

    const first = await runtime.ingest({ ...protocol('e'), cursor: 'gap-start' });
    await runtime.ingest({ ...protocol('e'), cursor: 'gap-start' });

    expect(first).toMatchObject({ ok: true, value: { stored: 2, gaps: 1 } });
    expect(log.entries.map(e => e.recordId)).toEqual([expect.stringMatching(/^gap:reconnect:[a-f0-9]{64}$/), 'item-3']);
    expect(JSON.parse(log.entries[0]!.body).text).toBe('gap:reconnect:item-3');
  });

  test('registers are masked and a partial is held back; proofs reach listeners; a listener that throws harms nobody', async () => {
    // Arrange
    const proof: SendProof = { key: 'turn-1', recordId: 'r1', via: 'protocol-echo' };
    const ops: RegisterOp[] = [{ register: 'partial', value: { recordId: 'r1', text: 'say sk-secret now ok' } }];
    const { runtime } = rig(scripted(out({ records: [rec('r1')], registers: ops, proofs: [proof] })));
    const heard: SendProof[] = [];
    runtime.onProof(() => {
      throw new Error('bad listener');
    });
    const stop = runtime.onProof(p => heard.push(p));

    // Act
    const result = await runtime.ingest(protocol('e'));

    // Assert
    expect(heard).toEqual([proof]);
    expect(result).toMatchObject({ ok: true, value: { proofs: 1, changed: ['partial'] } });
    expect(runtime.registers().partial?.value?.text).toBe('say ');
    stop();
  });

  test('a re-read user record (a duplicate in the log) tells no second proof; a proof is told once, for the record the log appended (train 17)', async () => {
    const proof: SendProof = { key: 'u1', recordId: 'u1', via: 'transcript' };
    const again = out({ records: [rec('u1', { kind: 'user' })], proofs: [proof] });
    const { runtime, log } = rig(scripted(again, again, again));
    const heard: SendProof[] = [];
    runtime.onProof(p => heard.push(p));

    const first = await runtime.ingest(protocol('e'));
    const second = await runtime.ingest(protocol('e'));

    expect(first).toMatchObject({ ok: true, value: { stored: 1, proofs: 1 } });
    expect(second).toMatchObject({ ok: true, value: { proofs: 0 } });
    expect(heard).toEqual([proof]);
    // A completed checkpoint consumed the insertion: even a rebuilt runtime cannot tell it a second time.
    const rebuilt = createTailRuntime<string>({
      ferret,
      boot: 'second',
      translator: scripted(again),
      masker,
      log,
      channel: { deliver: async () => ({ result: 'refused', reason: 'x' }) },
      clock: fixedClock(),
    });
    const late: SendProof[] = [];
    rebuilt.onProof(p => late.push(p));
    expect(await rebuilt.ingest(protocol('e'))).toMatchObject({
      ok: true,
      value: { stored: 0, duplicates: 1, proofs: 0 },
    });
    expect(late).toEqual([]);
  });

  test('a proof owed by an ingest that appended but did not finish is told once, by the retry that finds the record a duplicate', async () => {
    const proof: SendProof = { key: 'u1', recordId: 'u1', via: 'transcript' };
    const same = out({ records: [rec('u1', { kind: 'user' })], proofs: [proof] });
    const { runtime, log } = rig(scripted(same, same, same));
    const heard: SendProof[] = [];
    runtime.onProof(p => heard.push(p));
    log.hold.failCheckpoint = true;

    expect((await runtime.ingest(protocol('e'))).ok).toBe(false);
    expect(heard).toEqual([]);
    log.hold.failCheckpoint = false;
    expect(await runtime.ingest(protocol('e'))).toMatchObject({ ok: true, value: { proofs: 1 } });
    expect(heard).toEqual([proof]);
    expect(await runtime.ingest(protocol('e'))).toMatchObject({ ok: true, value: { proofs: 0 } });
    expect(heard).toEqual([proof]);
  });

  test('a translator that throws answers with a safe diagnostic and writes nothing', async () => {
    const { runtime, log } = rig(scripted(new Error('bad line'), out()));
    expect(await runtime.ingest(protocol('e'))).toEqual({
      ok: false,
      error: { kind: 'translator', message: 'the translator could not read this input' },
    });
    expect(log.entries).toHaveLength(0);
    expect(await runtime.ingest(protocol('e'))).toMatchObject({ ok: true });
  });

  test('a failed write remembers nothing: the same input read again is stored', async () => {
    const same = out({ records: [rec('a')] });
    const { runtime, log } = rig(scripted(same, same));
    log.fail.push({ kind: 'failed', message: 'disk' });

    expect(await runtime.ingest(protocol('e'))).toEqual({
      ok: false,
      error: { kind: 'log', failure: { kind: 'failed', message: 'the tail log could not store this input' } },
    });
    expect(await runtime.ingest(protocol('e'))).toMatchObject({ ok: true, value: { stored: 1 } });
  });

  test('a raw receipt conflict cannot checkpoint without a resolved log outcome', async () => {
    const same = out({ records: [rec('a')] });
    const { runtime, log } = rig(scripted(same, same));
    log.fail.push({ kind: 'conflict' } as DbFailure);

    expect(await runtime.ingest(protocol('e'))).toMatchObject({ ok: false });
    expect(log.checkpoints).toHaveLength(0);
    expect(await runtime.ingest(protocol('e'))).toMatchObject({ ok: true, value: { stored: 1 } });
    expect(log.entries).toHaveLength(1);
  });

  test('row offsets remain transcript bytes while protocol and pane count separately', async () => {
    const { runtime, log } = rig(
      scripted(
        out({ records: [rec('a')], consumed: 3 }),
        out({ records: [rec('b')], consumed: 2 }),
        out({ records: [rec('c')], consumed: 0 }),
      ),
      { resumeAt: 10 },
    );
    await runtime.ingest(protocol('x'));
    await runtime.ingest(protocol('y'));
    await runtime.ingest({ input: { source: 'pane', look: 'screen', at: instantFromEpochMs(1) } });
    expect(log.entries.map(e => e.sourceOffset)).toEqual([10, 10, 10]);
  });

  test('the translator is given the cursor it returned last time, unless the caller names one', async () => {
    const translator = scripted(out({ cursor: 'one' }), out({ cursor: 'two' }), out());
    const { runtime } = rig(translator, { cursor: 'saved' });
    await runtime.ingest(protocol('a'));
    await runtime.ingest(protocol('b'));
    await runtime.ingest({ ...protocol('c'), cursor: 'explicit' });
    expect(translator.asked.map(a => a.cursor)).toEqual([undefined, 'one', 'explicit']);
  });

  test('a body over 64 KiB keeps its first and last 4 KiB and says where the whole of it is (T5)', async () => {
    const big = `${'h'.repeat(5_000)}${'m'.repeat(BODY_KEEP_OVER)}${'t'.repeat(5_000)}`;
    const { runtime, log } = rig(scripted(out({ records: [rec('big', { text: big }), rec('small')] })));
    await runtime.ingest(transcript(7));
    const body = JSON.parse(log.entries[0]!.body);
    expect(body.text).toBe(`${'h'.repeat(4096)}\n…\n${'t'.repeat(4096)}`);
    // The shortening is its own mark (the original length); the line's place is the translator's, and none was given.
    expect(body.clipped).toBe(big.length);
    expect(body.source).toBeUndefined();
    expect(JSON.parse(log.entries[1]!.body).clipped).toBeUndefined();
  });

  test('a record with no text is never shortened and the protocol source names no file', async () => {
    const { runtime, log } = rig(scripted(out({ records: [rec('t', { kind: 'turn', text: undefined })] })));
    await runtime.ingest(protocol('e'));
    expect(JSON.parse(log.entries[0]!.body).text).toBeUndefined();
  });

  test('a protocol body over the limit is marked clipped with its whole length and has no place', async () => {
    const big = 'x'.repeat(BODY_KEEP_OVER + 1);
    const { runtime, log } = rig(scripted(out({ records: [rec('big', { text: big })] })));
    await runtime.ingest(protocol('e'));
    const body = JSON.parse(log.entries[0]!.body);
    expect([body.clipped, body.source]).toEqual([big.length, undefined]);
  });

  test('a translate lane that is full answers busy and does not queue for ever', async () => {
    const same = out({ records: [rec('a')] });
    const limits = { ...LANE_LIMITS, translate: { running: 1, waiting: 1, deadlineMs: 5_000 } };
    const { runtime, log } = rig(scripted(same, out(), out()), { limits });
    let open!: () => void;
    log.hold.gate = new Promise<void>(resolve => (open = resolve));

    const first = runtime.ingest(protocol('1'));
    const second = runtime.ingest(protocol('2'));
    const third = await runtime.ingest(protocol('3'));
    open();

    expect(third).toEqual({ ok: false, error: { kind: 'busy', lane: 'translate' } });
    expect((await first).ok).toBe(true);
    expect((await second).ok).toBe(true);
  });
});

describe('registers on a new boot', () => {
  test('values saved by the last boot come back stamped with the new boot', () => {
    const old = rig(scripted()).runtime;
    expect(old.registers()).toEqual({});
    const saved = parseSavedRegisters(
      savedRegisters({
        turn: { version: { boot: 'old', n: 7 }, value: { state: 'idle', since: instantFromEpochMs(1) } },
      }),
    );
    const { runtime } = rig(scripted(), { restored: saved, boot: 'new' });
    expect(runtime.registers().turn?.version).toEqual({ boot: 'new', n: 1 });
  });
});

describe('send and the other lanes', () => {
  const request = (sendId: string, n = 1): DeliverRequest => ({
    sendId,
    attempt: { n, channel: 'typed', phase: 'handed', at: instantFromEpochMs(1) },
    text: 'hello',
  });
  const settledOf = (runtime: ReturnType<typeof rig>['runtime']) => {
    const settled: AttemptSettled[] = [];
    runtime.onSettled(s => settled.push(s));
    return settled;
  };
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));

  test('a send is answered once with what the channel said', async () => {
    const { runtime, delivered } = rig(scripted());
    const settled = settledOf(runtime);

    await runtime.deliver(request('s1', 2));
    await flush();

    expect(delivered.map(d => d.sendId)).toEqual(['s1']);
    expect(settled).toEqual([{ sendId: 's1', n: 2, result: { result: 'acked', key: 'k1' } }]);
  });

  test('a send that never returns is unknown after its deadline, and stop still goes while it hangs', async () => {
    const { runtime, channel, time } = rig(scripted());
    channel.answer = () => new Promise(() => undefined);
    const settled = settledOf(runtime);

    await runtime.deliver(request('hung'));
    const stopped = await runtime.run('stop', async () => 'stopped');
    expect(stopped).toEqual({ ok: true, value: 'stopped' });
    expect(settled).toEqual([]);

    await time.advance(LANE_LIMITS.send.deadlineMs);
    await flush();
    expect(settled).toEqual([
      { sendId: 'hung', n: 1, result: { result: 'unknown', reason: 'the channel did not answer in time' } },
    ]);
  });

  test('a send the channel throws on is unknown with a safe diagnostic', async () => {
    const { runtime, channel } = rig(scripted());
    channel.answer = () => Promise.reject(new Error('socket reset'));
    const settled = settledOf(runtime);
    await runtime.deliver(request('x'));
    await flush();
    expect(settled[0]?.result).toEqual({ result: 'unknown', reason: 'the channel could not confirm the send' });
  });

  test('an unknown channel result keeps its proof key while its diagnostic stays safe', async () => {
    const { runtime, channel } = rig(scripted());
    channel.answer = async () => ({ result: 'unknown', key: 'client-demo', reason: 'invented private diagnostic' });
    const settled = settledOf(runtime);
    await runtime.deliver(request('unknown-key'));
    await flush();
    expect(settled).toEqual([
      {
        sendId: 'unknown-key',
        n: 1,
        result: {
          result: 'unknown',
          key: 'client-demo',
          reason: 'the channel could not confirm the send',
        },
      },
    ]);
  });

  test('a send lane with no room refuses at once: provably nothing left', async () => {
    const limits = { ...LANE_LIMITS, send: { running: 1, waiting: 1, deadlineMs: 30_000 } };
    const { runtime, channel } = rig(scripted(), { limits });
    channel.answer = () => new Promise(() => undefined);
    const settled = settledOf(runtime);

    await runtime.deliver(request('a'));
    await runtime.deliver(request('b'));
    await runtime.deliver(request('c'));
    await flush();

    expect(settled).toEqual([{ sendId: 'c', n: 1, result: { result: 'refused', reason: 'the send lane is full' } }]);
  });

  test('a listener that stopped listening hears nothing more', async () => {
    const { runtime } = rig(scripted());
    const heard: AttemptSettled[] = [];
    const stop = runtime.onSettled(s => heard.push(s));
    runtime.onSettled(() => {
      throw new Error('bad listener');
    });
    await runtime.deliver(request('1'));
    await flush();
    stop();
    await runtime.deliver(request('2'));
    await flush();
    expect(heard.map(h => h.sendId)).toEqual(['1']);
  });
});

describe('FT-7b carry-overs', () => {
  const onFile = (file: string, from = 0): TranslatorInput<string> => ({
    input: { source: 'transcript', bytes: new Uint8Array(), from, file },
  });
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));

  test('the checkpoint keeps the newest transcript files and the protocol and pane entries, so it can never outgrow its limit', async () => {
    // Without the cap 700 files make the envelope past 64 KiB and every later ingest fails "unsafe" for ever.
    const outputs = [
      out({ cursor: 'p', consumed: 1 }),
      ...Array.from({ length: 700 }, (_, i) => out({ records: [rec(`f${i}`)], cursor: `c${i}`, consumed: 1 })),
    ];
    const { runtime, log } = rig(scripted(...outputs));
    await runtime.ingest(protocol('e'));
    let last: Awaited<ReturnType<typeof runtime.ingest>> | undefined;
    for (let i = 0; i < 700; i += 1) last = await runtime.ingest(onFile(`/t/${i}.jsonl`));
    expect(last).toMatchObject({ ok: true });
    const sources = Object.keys(JSON.parse(log.entries.at(-1)!.view!.cursors!).sources);
    expect(sources.filter(key => key.startsWith('transcript:'))).toHaveLength(MAX_TRANSCRIPT_SOURCES);
    expect(sources).toContain('protocol');
  });

  test('fat cursors never outgrow the envelope: the oldest files go first, by serialized bytes, so a new file always works', async () => {
    // Four 14 KiB cursors fit; the fifth would pass the 64 KiB limit that every later ingest is held to.
    const fat = (i: number) => out({ records: [rec(`f${i}`)], cursor: `${i}`.padEnd(14 * 1024, 'x'), consumed: 1 });
    const { runtime, log } = rig(scripted(...Array.from({ length: 12 }, (_, i) => fat(i))));
    const results: boolean[] = [];
    for (let i = 0; i < 12; i += 1) results.push((await runtime.ingest(onFile(`/t/${i}.jsonl`))).ok);
    expect(results).toEqual(Array.from({ length: 12 }, () => true));
    const saved = log.entries.at(-1)!.view!.cursors!;
    expect(saved.length).toBeLessThanOrEqual(64 * 1024);
    const kept = Object.values(JSON.parse(saved).sources as Record<string, { cursor: string }>).map(source =>
      source.cursor.slice(0, 2),
    );
    expect(kept.at(-1)).toBe('11'); // the newest file is always kept
    expect(kept.length).toBeLessThan(5);
  });

  test('fat CJK cursors are weighed in UTF-8 bytes: the saved checkpoint never passes 64 KiB, the oldest files go first', async () => {
    // 14 Ki UTF-16 units of CJK are 42 KiB of UTF-8: four of them passed a count of units and saved 172 KB.
    const fat = (i: number) => out({ records: [rec(`f${i}`)], cursor: `${i}`.padEnd(14 * 1024, '字'), consumed: 1 });
    const { runtime, log } = rig(scripted(...Array.from({ length: 6 }, (_, i) => fat(i))));
    const results: boolean[] = [];
    for (let i = 0; i < 6; i += 1) results.push((await runtime.ingest(onFile(`/t/${i}.jsonl`))).ok);
    expect(results).toEqual(Array.from({ length: 6 }, () => true));
    for (const saved of log.checkpoints.map(item => item.cursors).concat(log.entries.map(row => row.view!.cursors!)))
      expect(new TextEncoder().encode(saved).length).toBeLessThanOrEqual(64 * 1024);
    const kept = Object.values(
      JSON.parse(log.entries.at(-1)!.view!.cursors!).sources as Record<string, { cursor: string }>,
    );
    expect(kept.at(-1)?.cursor.slice(0, 1)).toBe('5');
    expect(kept.length).toBe(1);
  });

  test('entries that cannot be dropped and pass 64 KiB of UTF-8 are refused before any record is written', async () => {
    // Two 16 Ki-unit CJK cursors are 32 Ki units but 96 KiB of bytes; neither is a transcript file, so none can be dropped.
    const fat = (cursor: string) => out({ cursor: cursor.padEnd(16 * 1024, '字'), consumed: 1 });
    const { runtime, log } = rig(scripted(fat('p'), fat('q'), out({ records: [rec('a')] })), { checkpointEveryMs: 0 });
    expect(await runtime.ingest(protocol('e'))).toMatchObject({ ok: true });
    expect(await runtime.ingest({ input: { source: 'pane', look: 'hi', at: instantFromEpochMs(1) } })).toMatchObject({
      ok: false,
      error: { kind: 'translator' },
    });
    expect(log.entries).toEqual([]);
  });

  test('the protocol and pane entries are never the ones dropped to make room, however old', async () => {
    const fat = (cursor: string) => out({ cursor: cursor.padEnd(15 * 1024, 'x'), consumed: 1 });
    const { runtime, log } = rig(scripted(fat('p'), fat('q'), fat('a'), fat('b'), fat('c')), { checkpointEveryMs: 0 });
    await runtime.ingest(protocol('e'));
    await runtime.ingest({ input: { source: 'pane', look: 'hi', at: instantFromEpochMs(1) } });
    for (const name of ['a', 'b', 'c'])
      expect(await runtime.ingest(onFile(`/t/${name}.jsonl`))).toMatchObject({ ok: true });
    const sources = Object.keys(JSON.parse(log.checkpoints.at(-1)!.cursors).sources);
    expect(sources).toContain('protocol');
    expect(sources).toContain('pane');
    expect(sources.filter(key => key.startsWith('transcript:')).length).toBeLessThan(3);
    expect(log.checkpoints.at(-1)!.cursors.length).toBeLessThanOrEqual(64 * 1024);
  });

  test('an envelope that cannot be saved is refused BEFORE any record is written', async () => {
    // A masker that dislikes the envelope as a whole (its file keys) though every cursor in it is clean.
    const picky: Masker = { ...masker, mask: text => (text.includes('"transcript:') ? `${text}!` : masker.mask(text)) };
    const { runtime, log } = rig(scripted(out({ records: [rec('a'), rec('b')], cursor: 'c' })), { masker: picky });
    const result = await runtime.ingest(onFile('/t/a.jsonl'));
    expect(result).toMatchObject({ ok: false, error: { kind: 'translator' } });
    expect(log.entries).toEqual([]);
  });

  test("a NEW transcript file is handed the previous file's cursor, so its translator can say source-rotated", async () => {
    const translator = scripted(out({ cursor: 'cursor-a' }), out({ cursor: 'cursor-b' }), out({ cursor: 'cursor-b2' }));
    const { runtime } = rig(translator);
    await runtime.ingest(onFile('/t/a.jsonl'));
    await runtime.ingest(onFile('/t/b.jsonl'));
    await runtime.ingest(onFile('/t/b.jsonl', 1));
    expect(translator.asked.map(asked => asked.cursor)).toEqual([undefined, 'cursor-a', 'cursor-b']);
  });

  test('a send whose deadline fell while it still WAITED for a slot is refused: it never began, so nothing left (S-3)', async () => {
    const limits = { ...LANE_LIMITS, send: { running: 1, waiting: 1, deadlineMs: 30_000 } };
    const { runtime, channel, time } = rig(scripted(), { limits });
    channel.answer = () => new Promise(() => undefined);
    const settled: AttemptSettled[] = [];
    runtime.onSettled(s => settled.push(s));
    const request = (sendId: string): DeliverRequest => ({
      sendId,
      attempt: { n: 1, channel: 'typed', phase: 'handed', at: instantFromEpochMs(1) },
      text: 'hi',
    });

    await runtime.deliver(request('running'));
    await runtime.deliver(request('queued'));
    await time.advance(30_000);
    await flush();

    expect(settled.map(s => [s.sendId, s.result.result])).toEqual([
      ['running', 'unknown'],
      ['queued', 'refused'],
    ]);
  });

  test('a deadline that falls DURING the checkpoint save leaves memory with what the log holds, never behind it', async () => {
    const op: RegisterOp = { register: 'turn', value: { state: 'working', since: instantFromEpochMs(1) } };
    const { runtime, log, time } = rig(scripted(out({ records: [rec('a')], registers: [op], consumed: 40 })));
    let release!: () => void;
    log.hold.checkpoint = new Promise<void>(resolve => (release = resolve));

    const ingest = runtime.ingest(transcript(100));
    await flush();
    await time.advance(LANE_LIMITS.translate.deadlineMs);
    expect(await ingest).toEqual({ ok: false, error: { kind: 'timeout', lane: 'translate' } });
    expect(runtime.position('a.jsonl')).toBe(0);
    release();
    await flush();

    // The log saved it; memory has it too, so the next read starts after those bytes and the register is known.
    expect(runtime.position('a.jsonl')).toBe(140);
    expect(runtime.registers().turn?.value.state).toBe('working');
  });

  test('input that stored no row waits for company: one checkpoint after the pause, with the newest registers', async () => {
    const turn = (state: 'working' | 'idle'): RegisterOp => ({
      register: 'turn',
      value: { state, since: instantFromEpochMs(1) },
    });
    const { runtime, log, time } = rig(
      scripted(
        out({ registers: [turn('working')], consumed: 1 }),
        out({ registers: [turn('idle')], consumed: 1 }),
        out({ registers: [turn('working')], consumed: 1 }),
      ),
    );
    await runtime.ingest(protocol('1'));
    await runtime.ingest(protocol('2'));
    await runtime.ingest(protocol('3'));
    expect(log.checkpoints).toHaveLength(0);
    expect(runtime.registers().turn?.value.state).toBe('working');

    await time.advance(CHECKPOINT_COALESCE_MS);
    await flush();

    expect(log.checkpoints).toHaveLength(1);
    expect(parseSavedRegisters(log.checkpoints[0]!.registers).turn?.value.state).toBe('working');
    await runtime.flush();
    expect(log.checkpoints).toHaveLength(1); // nothing is owed any more
  });

  test('flush saves what waits at once, and a save the log refused stays owed until the next flush', async () => {
    const { runtime, log } = rig(scripted(out({ consumed: 1 }), out({ consumed: 1 })));
    await runtime.ingest(protocol('1'));
    log.hold.failCheckpoint = true;
    await runtime.flush();
    expect(log.checkpoints).toHaveLength(1);
    log.hold.failCheckpoint = false;
    await runtime.flush();
    expect(log.checkpoints).toHaveLength(2);
    await runtime.flush();
    expect(log.checkpoints).toHaveLength(2);
  });

  test('an input that stores a row saves at once and owes nothing', async () => {
    const { runtime, log, time } = rig(scripted(out({ consumed: 1 }), out({ records: [rec('a')], consumed: 1 })));
    await runtime.ingest(protocol('1'));
    await runtime.ingest(protocol('2'));
    expect(log.checkpoints).toHaveLength(1);
    await time.advance(CHECKPOINT_COALESCE_MS);
    await flush();
    expect(log.checkpoints).toHaveLength(1);
  });
});

describe('ingest: the order rule is given the arrival of each input', () => {
  const turnOp = (state: 'working' | 'idle', since: number): RegisterOp => ({
    register: 'turn',
    value: { state, since: instantFromEpochMs(since) },
  });
  const paneAt = (at: number): TranslatorInput<string> => ({
    input: { source: 'pane', look: 'screen', at: instantFromEpochMs(at) },
  });

  test('a file line written before a look but read after it does not take the turn back', async () => {
    // Arrange: an idle look at 5_000, then a line stamped 2_000 read late (the clock stands at its start time)
    const { runtime } = rig(
      scripted(
        out({ registers: [turnOp('idle', 5_000)] }),
        out({ registers: [turnOp('working', 2_000)], consumed: 10 }),
      ),
    );
    await runtime.ingest(paneAt(5_000));

    // Act
    const read = await runtime.ingest(transcript(0));

    // Assert
    expect(read).toMatchObject({ ok: true, value: { changed: [] } });
    expect(runtime.registers().turn?.value).toEqual({ state: 'idle', since: instantFromEpochMs(5_000) });
  });

  test('a look is dated by its own `at`, and a file read by the clock when it is read', async () => {
    // Arrange: a stamp far ahead of everything, from a pane look at 5_000 and then from a file read now
    const { runtime, time } = rig(
      scripted(
        out({ registers: [turnOp('working', 9_000_000_000_000)] }),
        out({ registers: [turnOp('idle', 9_000_000_000_001)], consumed: 10 }),
      ),
    );

    // Act
    await runtime.ingest(paneAt(5_000));
    const first = runtime.registers().turn?.value.since;
    await runtime.ingest(transcript(0));

    // Assert
    expect(first).toBe(instantFromEpochMs(5_000));
    expect(runtime.registers().turn?.value).toEqual({ state: 'idle', since: instantFromEpochMs(time.nowMs()) });
  });
});

describe('ingest: a look that changes nothing writes nothing', () => {
  const flushTurn = () => new Promise<void>(resolve => setImmediate(resolve));
  const pane = (at: number): TranslatorInput<string> => ({
    input: { source: 'pane', look: 'screen', at: instantFromEpochMs(at) },
  });
  const idle = (since: number): RegisterOp => ({
    register: 'turn',
    value: { state: 'idle', since: instantFromEpochMs(since) },
  });

  test('the same look again saves no checkpoint, whatever time it carries, however many times it comes', async () => {
    // Arrange: a first look that sets the idle turn, saved once
    const { runtime, log, time } = rig(
      scripted(
        out({ registers: [idle(1_000)], cursor: 'pane', consumed: 1 }),
        ...Array.from({ length: 5 }, () => out({ registers: [idle(1_000)], cursor: 'pane', consumed: 1 })),
      ),
    );
    await runtime.ingest(pane(1_000));
    await time.advance(CHECKPOINT_COALESCE_MS);
    await flushTurn();
    const saved = log.checkpoints.length;

    // Act: the same screen, five more times, 30 s apart
    for (let again = 1; again <= 5; again += 1) {
      await runtime.ingest(pane(1_000 + again * 30_000));
      await time.advance(30_000);
      await flushTurn();
    }
    await runtime.flush();

    // Assert
    expect(log.checkpoints).toHaveLength(saved);
    expect(runtime.registers().turn?.value.since).toBe(instantFromEpochMs(1_000));
  });

  test('a look that changes the turn is still saved', async () => {
    const { runtime, log, time } = rig(
      scripted(
        out({ registers: [idle(1_000)], cursor: 'pane', consumed: 1 }),
        out({
          registers: [{ register: 'turn', value: { state: 'working', since: instantFromEpochMs(2_000) } }],
          cursor: 'pane',
          consumed: 1,
        }),
      ),
    );
    await runtime.ingest(pane(1_000));
    await time.advance(CHECKPOINT_COALESCE_MS);
    await flushTurn();
    const saved = log.checkpoints.length;
    await runtime.ingest(pane(2_000));
    await time.advance(CHECKPOINT_COALESCE_MS);
    await flushTurn();
    expect(log.checkpoints).toHaveLength(saved + 1);
  });

  test('looks alternating with file reads of one file keep the order of the sources, so a look moves nothing', async () => {
    const { runtime, log, time } = rig(
      scripted(
        out({ cursor: 'pane', consumed: 1 }),
        out({ cursor: 'c1', consumed: 4 }),
        out({ cursor: 'pane', consumed: 1 }),
        out({ cursor: 'pane', consumed: 1 }),
      ),
    );
    await runtime.ingest(pane(1_000));
    await runtime.ingest(transcript(0));
    await runtime.ingest(pane(2_000));
    await time.advance(CHECKPOINT_COALESCE_MS);
    await flushTurn();
    const saved = log.checkpoints.length;
    await runtime.ingest(pane(3_000));
    await time.advance(CHECKPOINT_COALESCE_MS);
    await flushTurn();
    expect(log.checkpoints).toHaveLength(saved);
  });
});

describe('the row contract: a row says where its line is and what else it holds', () => {
  const IDENTITY = '0123456789abcdef';
  const place = { via: 'transcript', offset: 40, length: 90 } as const;
  const ofFile = (identity: string | undefined, file = 'a.jsonl'): TranslatorInput<string> => ({
    input: {
      source: 'transcript',
      bytes: new Uint8Array(),
      from: 0,
      file,
      ...(identity === undefined ? {} : { identity }),
    },
  });
  const bodyOf = (log: { entries: readonly TailEntry[] }, index = 0) => JSON.parse(log.entries[index]!.body);

  test('a transcript read that consumed nothing and holds no earlier line proves no last line', async () => {
    const { runtime, log } = rig(scripted(out({ records: [rec('u1', { kind: 'user' })], consumed: 0 })));
    const stored = await runtime.ingest(ofFile(IDENTITY));
    expect(stored.ok).toBe(true);
    expect(log.entries).toHaveLength(1);
    expect(runtime.proof('a.jsonl')).toBeUndefined();
  });

  test('a transcript row keeps the place the translator gave it and gets the file identity beside it', async () => {
    const { runtime, log } = rig(scripted(out({ records: [rec('u1', { kind: 'user', source: place })] })));
    await runtime.ingest(ofFile(IDENTITY));
    expect(bodyOf(log).source).toEqual({ via: 'transcript', identity: IDENTITY, offset: 40, length: 90 });
    // The log's own columns (what a search hit or a fork finds the row by): the file and the byte the LINE starts at.
    expect(log.entries[0]?.place).toEqual({ identity: IDENTITY, start: 40 });
  });

  test('an identity that is not sixteen lowercase hex characters is no proof: the place stays, the identity does not', async () => {
    for (const identity of [undefined, 'i:12:34', 'ABCDEF0123456789', '0123456789abcde', `${IDENTITY}0`]) {
      const { runtime, log } = rig(scripted(out({ records: [rec('u1', { kind: 'user', source: place })] })));
      await runtime.ingest(ofFile(identity));
      expect(bodyOf(log).source).toEqual({ via: 'transcript', offset: 40, length: 90 });
      expect(log.entries[0]?.place).toEqual({ start: 40 });
    }
  });

  test('a pane or protocol input has no place in a file: a source the translator gave is dropped', async () => {
    const { runtime, log } = rig(scripted(out({ records: [rec('p', { source: place })] })));
    await runtime.ingest(protocol('e'));
    expect(bodyOf(log).source).toBeUndefined();
    expect(log.entries[0]?.place).toBeUndefined();
  });

  test('a place that is not a whole non-negative count is dropped, and the row is kept', async () => {
    const odd = { via: 'transcript', offset: -1, length: 2.5 } as unknown as UnifiedRecord['source'];
    const { runtime, log } = rig(scripted(out({ records: [rec('u1', { source: odd })] })));
    await runtime.ingest(ofFile(IDENTITY));
    expect([log.entries.length, bodyOf(log).source]).toEqual([1, undefined]);
  });

  test('the other fields ride along unchanged: by, images, failed and an app', async () => {
    const app = { server: 'demo', tool: 'chart', resourceUri: 'ui://demo/chart', sha256: 'a'.repeat(64), bytes: 10 };
    const { runtime, log } = rig(
      scripted(
        out({
          records: [
            rec('n1', { kind: 'note', by: 'command', text: '/clear' }),
            rec('i1', { kind: 'user', text: undefined, images: ['image/png', 'image/jpeg'] }),
            rec('r1', { kind: 'tool-result', failed: true, app }),
          ],
        }),
      ),
    );
    await runtime.ingest(ofFile(IDENTITY));
    expect([bodyOf(log, 0).by, bodyOf(log, 1).images, bodyOf(log, 2).failed, bodyOf(log, 2).app]).toEqual([
      'command',
      ['image/png', 'image/jpeg'],
      true,
      app,
    ]);
  });

  test('the words of an app go through the masks like text', async () => {
    const app = { server: 'demo', tool: 'chart', resourceUri: 'ui://demo/chart', sha256: 'a'.repeat(64), bytes: 10 };
    const masker: Masker = { mask: text => text.replaceAll('demo', '****'), longest: 4 };
    const { runtime, log } = rig(scripted(out({ records: [rec('r1', { kind: 'tool-result', app })] })), { masker });
    await runtime.ingest(ofFile(IDENTITY));
    expect(bodyOf(log).app).toMatchObject({ server: '****', resourceUri: 'ui://****/chart' });
  });
});

describe('the row contract: what the runtime lets through', () => {
  const app = { server: 's', tool: 't', resourceUri: 'ui://s/t', sha256: 'a'.repeat(64), bytes: 1 };
  const ofFile = (): TranslatorInput<string> => ({
    input: { source: 'transcript', bytes: new Uint8Array(), from: 0, file: 'a.jsonl' },
  });

  test('an app whose csp is over 4 KiB is kept WITHOUT its csp, never cut; a csp that fits is kept whole', async () => {
    const wide = { connectDomains: Array.from({ length: 64 }, (_, n) => `${'d'.repeat(290)}${n}.test`) };
    const fits = { connectDomains: ['api.example.test'] };
    const { runtime, log } = rig(
      scripted(
        out({
          records: [
            rec('big', { kind: 'tool-result', app: { ...app, csp: wide } }),
            rec('ok', { kind: 'tool-result', app: { ...app, csp: fits } }),
          ],
        }),
      ),
    );
    await runtime.ingest(ofFile());
    expect(JSON.parse(log.entries[0]!.body).app).toEqual(app);
    expect(JSON.parse(log.entries[1]!.body).app).toEqual({ ...app, csp: fits });
  });

  test('a field that does not fit the contract is left out and the row is kept', async () => {
    const { runtime, log } = rig(
      scripted(
        out({
          records: [
            rec('x', { images: ['text/plain'] as never, by: 'someone' as never, app: { server: 's' } as never }),
          ],
        }),
      ),
    );
    await runtime.ingest(ofFile());
    const body = JSON.parse(log.entries[0]!.body);
    expect([body.images, body.by, body.app, body.text]).toEqual([undefined, undefined, undefined, 'text of x']);
  });
});

describe('the send proof on the stored row (`sent`)', () => {
  const ofFile = (): TranslatorInput<string> => ({
    input: { source: 'transcript', bytes: new Uint8Array(), from: 0, file: 'a.jsonl' },
  });
  const proof = (key: string, recordId: string, via: 'transcript' | 'protocol-echo' = 'transcript') => ({
    key,
    recordId,
    via,
  });
  const bodies = (log: { entries: readonly TailEntry[] }) => log.entries.map(entry => JSON.parse(entry.body));

  test('the runtime sets it from the proof of the SAME batch with that record id', async () => {
    const { runtime, log } = rig(
      scripted(
        out({
          records: [rec('u1', { kind: 'user' }), rec('a1')],
          proofs: [proof('send-1', 'u1', 'protocol-echo')],
        }),
      ),
    );
    await runtime.ingest(ofFile());
    expect(bodies(log).map(body => body.sent)).toEqual([{ key: 'send-1', via: 'protocol-echo' }, undefined]);
  });

  test('a `sent` a translator put on a record itself is dropped', async () => {
    const forged = { key: 'forged', via: 'transcript' } as const;
    const { runtime, log } = rig(scripted(out({ records: [rec('u1', { kind: 'user', sent: forged })] })));
    await runtime.ingest(ofFile());
    expect(bodies(log)[0].sent).toBeUndefined();
  });

  test('a key the masks would change, or one that is empty or over 256 characters, leaves the field off', async () => {
    const { runtime, log } = rig(
      scripted(
        out({
          records: [rec('u1', { kind: 'user' }), rec('u2', { kind: 'user' }), rec('u3', { kind: 'user' })],
          proofs: [proof('sk-secret', 'u1'), proof('', 'u2'), proof('k'.repeat(257), 'u3')],
        }),
      ),
    );
    await runtime.ingest(ofFile());
    expect(bodies(log).map(body => body.sent)).toEqual([undefined, undefined, undefined]);
  });

  test('a proof for a record that is not in this batch rewrites nothing, and two records may share a key', async () => {
    const { runtime, log } = rig(
      scripted(
        out({ records: [rec('u1', { kind: 'user' })] }),
        out({
          records: [rec('u2', { kind: 'user' }), rec('u3', { kind: 'user' })],
          proofs: [proof('late', 'u1'), proof('same', 'u2'), proof('same', 'u3')],
        }),
      ),
    );
    await runtime.ingest(ofFile());
    await runtime.ingest(ofFile());
    expect(bodies(log).map(body => body.sent)).toEqual([
      undefined,
      { key: 'same', via: 'transcript' },
      { key: 'same', via: 'transcript' },
    ]);
  });

  test('a record that is already in the log keeps its first content: a repeated proof does not add the field', async () => {
    const { runtime, log } = rig(
      scripted(
        out({ records: [rec('u1', { kind: 'user' })] }),
        out({ records: [rec('u1', { kind: 'user' })], proofs: [proof('again', 'u1')] }),
      ),
    );
    await runtime.ingest(ofFile());
    await runtime.ingest(ofFile());
    expect(bodies(log)).toHaveLength(1);
    expect(bodies(log)[0].sent).toBeUndefined();
  });
});

describe('the row contract: every list of an app is masked', () => {
  test('both csp lists and the digest go through the masks', async () => {
    const app = {
      server: 's',
      tool: 't',
      resourceUri: 'ui://s/t',
      sha256: 'a'.repeat(64),
      serverDigest: 'digest-demo-1',
      bytes: 1,
      csp: { connectDomains: ['api.demo.test'], resourceDomains: ['cdn.demo.test'] },
    };
    const masker: Masker = { mask: text => text.replaceAll('demo', '****'), longest: 4 };
    const { runtime, log } = rig(scripted(out({ records: [rec('r1', { kind: 'tool-result', app })] })), { masker });
    await runtime.ingest({ input: { source: 'transcript', bytes: new Uint8Array(), from: 0, file: 'a.jsonl' } });
    expect(JSON.parse(log.entries[0]!.body).app).toMatchObject({
      serverDigest: 'digest-****-1',
      csp: { connectDomains: ['api.****.test'], resourceDomains: ['cdn.****.test'] },
    });
  });
});
