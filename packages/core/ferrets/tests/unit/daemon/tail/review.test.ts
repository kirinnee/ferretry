import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { DbFailure } from '@ferretry/kernel/worker-db';
import { err, instantFromEpochMs, ok } from '@ferretry/std';
import type { FerretId, SendProof, TranslatorInput, TranslatorOutput } from '../../../../contract/index.ts';
import { literalMasker } from './masking.ts';
import { holdBack, type Masker } from '../../../../daemon/lib/tail/conversation.ts';
import { createLanes, LANE_LIMITS } from '../../../../daemon/lib/tail/lanes.ts';
import { createTailRuntime } from '../../../../daemon/lib/tail/runtime.ts';
import type { TailEntry } from '../../../../daemon/lib/tail-log/writer.ts';

const gate = <T>() => {
  let release!: (value: T) => void;
  const promise = new Promise<T>(resolve => (release = resolve));
  return { promise, release };
};
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const record = (recordId: string) => ({ recordId, kind: 'assistant-text' as const, text: recordId });
const output = (over: Partial<TranslatorOutput> = {}): TranslatorOutput => ({
  records: [],
  registers: [],
  gaps: [],
  proofs: [],
  cursor: 'cursor-1',
  consumed: 1,
  ...over,
});
const protocol = (): TranslatorInput<string> => ({ input: { source: 'protocol', events: ['event'] } });
const transcript = (from: number): TranslatorInput<string> => ({
  input: { source: 'transcript', file: 'session.jsonl', bytes: new Uint8Array(), from },
});
const masker: Masker = { longest: 9, mask: text => text.replaceAll('sk-secret', '[MASKED]') };

const rig = (...outputs: TranslatorOutput[]) => {
  const time = fixedClock();
  const asked: TranslatorInput<string>[] = [];
  const entries: TailEntry[] = [];
  const attempts: TailEntry[] = [];
  const pending = new Set<string>();
  const checkpoints: {
    cursors: string;
    sourceOffset: number;
    records: readonly { recordId: string; seenVia?: readonly string[] }[];
  }[] = [];
  const control: {
    failure?: DbFailure;
    gate?: Promise<void>;
    checkpointFailure?: DbFailure;
    checkpointGate?: Promise<void>;
  } = {};
  const log = {
    head: async () => ok({ epoch: 1, seq: entries.length }),
    append: async (entry: TailEntry) => {
      attempts.push(entry);
      await control.gate;
      if (control.failure !== undefined) return err(control.failure);
      const duplicate = entries.some(held => held.recordId === entry.recordId);
      if (!duplicate) {
        entries.push(entry);
        pending.add(entry.recordId);
      }
      if (duplicate && pending.has(entry.recordId))
        return ok({
          outcome: 'replayed' as const,
          head: { epoch: 1, seq: entries.length },
          sent: JSON.parse(entries.find(held => held.recordId === entry.recordId)!.body).sent,
        });
      return ok({
        outcome: duplicate ? ('duplicate' as const) : ('appended' as const),
        head: { epoch: 1, seq: entries.length },
      });
    },
    checkpoint: async (saved: (typeof checkpoints)[number]) => {
      await control.checkpointGate;
      if (control.checkpointFailure !== undefined) return err(control.checkpointFailure);
      checkpoints.push(saved);
      for (const record of saved.records) pending.delete(record.recordId);
      for (const sighting of saved.records) {
        const index = entries.findIndex(entry => entry.recordId === sighting.recordId);
        if (index < 0) continue;
        const held = entries[index]!;
        const body = JSON.parse(held.body);
        entries[index] = {
          ...held,
          body: JSON.stringify({
            ...body,
            seenVia: [...new Set([...(body.seenVia ?? []), ...(sighting.seenVia ?? [])])],
          }),
        };
      }
      return ok(undefined);
    },
  };
  const translator = {
    harness: 'fake',
    translate: (input: TranslatorInput<string>) => {
      asked.push(input);
      return outputs.shift()!;
    },
  };
  const deps = {
    ferret: 'oak' as FerretId,
    boot: 'boot',
    translator,
    masker,
    log,
    channel: { deliver: async () => ({ result: 'acked' as const, key: 'key' }) },
    clock: time,
    // These tests read what each input saved, so none of them waits for company (the coalescing has its own tests).
    checkpointEveryMs: 0,
  };
  return { runtime: createTailRuntime(deps), deps, time, asked, entries, attempts, checkpoints, control };
};

describe('FT-7a review regressions', () => {
  test('a later batch cannot checkpoint past an earlier failed append', async () => {
    // Arrange
    const subject = rig(output({ records: [record('first'), record('last')], consumed: 20 }));
    subject.control.failure = { kind: 'failed', message: 'disk' };
    // Act
    const actual = await subject.runtime.ingest(transcript(100));
    // Assert
    expect(actual.ok).toBe(false);
    expect(subject.attempts.every(entry => entry.sourceOffset <= 100 && entry.view === undefined)).toBe(true);
    expect(subject.checkpoints).toEqual([]);
  });

  test('a duplicate-only sighting durably advances its source checkpoint without adding a row', async () => {
    // Arrange
    const subject = rig(output({ records: [record('same')] }), output({ records: [record('same')], consumed: 30 }));
    await subject.runtime.ingest(protocol());
    // Act
    await subject.runtime.ingest(transcript(100));
    // Assert
    expect(subject.entries).toHaveLength(1);
    expect(subject.checkpoints.at(-1)?.sourceOffset).toBe(130);
  });

  test('protocol and pane progress cannot replace a transcript byte checkpoint or its translator cursor', async () => {
    // Arrange
    const subject = rig(
      output({ records: [record('a')], cursor: 'transcript-cursor', consumed: 50 }),
      output({ records: [record('b')], cursor: 'protocol-cursor', consumed: 2 }),
      output({ cursor: 'transcript-next', consumed: 5 }),
    );
    await subject.runtime.ingest(transcript(1_000));
    await subject.runtime.ingest(protocol());
    // Act
    await subject.runtime.ingest(transcript(1_050));
    // Assert
    expect(subject.asked[1]?.cursor).toBeUndefined();
    expect(subject.asked[2]?.cursor).toBe('transcript-cursor');
    expect(subject.entries[1]?.sourceOffset).toBe(1_050);
  });

  test('registers stay unchanged while appending and the retry still publishes the change once', async () => {
    // Arrange
    const next = output({
      records: [record('a')],
      registers: [{ register: 'turn', value: { state: 'working', since: instantFromEpochMs(1) } }],
    });
    const subject = rig(next, next);
    const blocked = gate<void>();
    subject.control.gate = blocked.promise;
    subject.control.failure = { kind: 'failed', message: 'disk' };
    const pending = subject.runtime.ingest(protocol());
    await flush();
    const during = subject.runtime.registers();
    blocked.release();
    await pending;
    delete subject.control.failure;
    // Act
    const actual = await subject.runtime.ingest(protocol());
    // Assert
    expect(during).toEqual({});
    expect(actual).toMatchObject({ ok: true, value: { changed: ['turn'] } });
    expect(subject.runtime.registers().turn?.version.n).toBe(1);
  });

  test('an uncancellable timed-out task retains its running slot and no replacement work starts', async () => {
    // Arrange
    const time = fixedClock();
    const subject = createLanes({
      clock: time,
      limits: { ...LANE_LIMITS, send: { running: 1, waiting: 0, deadlineMs: 10 } },
    });
    const blocked = gate<void>();
    const first = subject.run('send', () => blocked.promise);
    // Act
    await time.advance(10);
    const actual = await subject.run('send', async () => 'replacement');
    // Assert
    expect(await first).toMatchObject({ ok: false, error: { kind: 'timeout' } });
    expect(actual).toMatchObject({ ok: false, error: { kind: 'busy' } });
    expect(subject.depth('send').running).toBe(1);
    blocked.release();
    await flush();
  });

  test('a timed-out ingest cannot later checkpoint, mutate registers or emit proofs', async () => {
    // Arrange
    const proof: SendProof = { key: 'key', recordId: 'a', via: 'protocol-echo' };
    const subject = rig(
      output({ records: [record('a')], proofs: [proof], registers: [{ register: 'partial', value: null }] }),
    );
    const blocked = gate<void>();
    subject.control.gate = blocked.promise;
    const heard: SendProof[] = [];
    subject.runtime.onProof(value => heard.push(value));
    const first = subject.runtime.ingest(protocol());
    await flush();
    // Act
    await subject.time.advance(LANE_LIMITS.translate.deadlineMs);
    expect(await first).toMatchObject({ ok: false, error: { kind: 'timeout' } });
    blocked.release();
    await flush();
    // Assert
    expect(subject.checkpoints).toEqual([]);
    expect(subject.runtime.registers()).toEqual({});
    expect(heard).toEqual([]);
  });

  test('an expanding masker cannot reveal the prefix of an unfinished secret', () => {
    // Arrange: a legacy masker cannot map original cutoffs; the safe fallback holds the partial.
    const subject: Masker = {
      longest: 10,
      mask: text => text.replaceAll('sk-xsecret', '[hidden]').replaceAll('x', '[a much longer replacement]'),
    };
    // Act
    const actual = holdBack(subject, 'sk-xsecre');
    // Assert
    expect(actual).not.toContain('sk-');
    expect(actual).toBe('');
  });

  test('cursor text containing secrets is refused before any record, gap id or checkpoint is persisted', async () => {
    // Arrange
    const subject = rig(
      output({ records: [record('a')], gaps: [{ reason: 'reconnect' }], cursor: '{"pending":"sk-secret"}' }),
    );
    // Act
    const actual = await subject.runtime.ingest(protocol());
    // Assert
    expect(actual.ok).toBe(false);
    expect(JSON.stringify(actual)).not.toContain('sk-secret');
    expect(subject.entries).toEqual([]);
    expect(subject.checkpoints).toEqual([]);
  });

  test('JSON escaped secret cursor values are refused too', async () => {
    // Arrange
    const subject = rig(output({ cursor: '{"pending":"\\u0073k-secret"}' }));
    // Act
    const actual = await subject.runtime.ingest(protocol());
    // Assert
    expect(actual.ok).toBe(false);
    expect(subject.checkpoints).toEqual([]);
  });

  test('database and translator diagnostics never escape in failures', async () => {
    // Arrange
    const subject = rig(output({ records: [record('a')] }));
    subject.control.failure = { kind: 'failed', message: 'raw harness sk-secret' };
    const throwing = createTailRuntime({
      ...subject.deps,
      translator: {
        harness: 'fake',
        translate: () => {
          throw new Error('raw harness sk-secret');
        },
      },
    });
    // Act
    const actual = [await subject.runtime.ingest(protocol()), await throwing.ingest(protocol())];
    // Assert
    expect(actual.every(result => !result.ok)).toBe(true);
    expect(JSON.stringify(actual)).not.toContain('raw harness');
    expect(JSON.stringify(actual)).not.toContain('sk-secret');
  });

  test('lane errors and channel settlement reasons never contain raw diagnostics', async () => {
    // Arrange
    const subject = rig();
    const settled: unknown[] = [];
    const runtime = createTailRuntime({
      ...subject.deps,
      channel: { deliver: async () => ({ result: 'refused' as const, reason: 'raw harness sk-secret' }) },
    });
    runtime.onSettled(value => settled.push(value));
    // Act
    const failed = await runtime.run('stop', async () => {
      throw new Error('raw harness sk-secret');
    });
    await runtime.deliver({
      sendId: 's',
      text: 'text',
      attempt: { n: 1, channel: 'typed', phase: 'handed', at: instantFromEpochMs(1) },
    });
    await flush();
    // Assert
    expect(settled).toHaveLength(1);
    expect(JSON.stringify([failed, settled])).not.toContain('raw harness');
    expect(JSON.stringify([failed, settled])).not.toContain('sk-secret');
  });

  test('two same-reason gaps in one input have different stable source anchors', async () => {
    // Arrange
    const next = output({ gaps: [{ reason: 'reconnect' }, { reason: 'reconnect' }] });
    const subject = rig(next, next);
    // Act
    await subject.runtime.ingest({ ...transcript(100), cursor: 'same-start' });
    await subject.runtime.ingest({ ...transcript(100), cursor: 'same-start' });
    // Assert
    expect(subject.entries).toHaveLength(2);
    expect(new Set(subject.entries.map(entry => entry.recordId)).size).toBe(2);
  });

  test('later provenance is persisted on the original row and survives runtime memory loss', async () => {
    // Arrange
    const subject = rig(output({ records: [record('same')] }), output({ records: [record('same')] }));
    await subject.runtime.ingest(protocol());
    // Act
    await subject.runtime.ingest(transcript(100));
    // Assert
    expect(subject.entries).toHaveLength(1);
    expect(JSON.parse(subject.entries[0]!.body).seenVia).toEqual(['protocol', 'transcript']);
  });
});

describe('cutoff-aware partial masking', () => {
  for (const [input, expected] of [
    ['sk-secret sk-secre', '[a much longer replacement] '],
    ['hello sk-secret tail', 'hello '],
    ['hello sk-secret and more words', 'hello [a much longer replacement] and mo'],
    ['safe text end', 'safe '],
  ]) {
    test(`one pass sees the full original and holds whole crossing matches: ${input}`, () => {
      // Arrange
      const calls: unknown[] = [];
      const mapped = literalMasker('[a much longer replacement]');
      const subject: Masker = {
        longest: 9,
        mask: () => {
          throw new Error('partial must use the single cutoff-aware pass');
        },
        maskPartial: (text, cutoff) => {
          calls.push([text, cutoff]);
          return mapped.maskPartial!(text, cutoff);
        },
      };
      // Act
      const actual = holdBack(subject, input!);
      // Assert
      expect(actual).toBe(expected!);
      expect(calls).toEqual([[input, input!.length - 8]]);
    });
  }

  test('a completed later secret appears as a whole mask once it is before the cutoff', () => {
    // Arrange
    const mapped = literalMasker('[hidden]');
    const subject = {
      ...mapped,
      mask: () => {
        throw new Error('partial must use its full-original pass');
      },
    };
    // Act
    const first = holdBack(subject, 'hello sk-secre');
    const second = holdBack(subject, 'hello sk-secret and more words');
    // Assert
    expect(first).toBe('hello ');
    expect(second).toBe('hello [hidden] and mo');
  });

  test('a masker with no secrets receives the whole original as its cutoff', () => {
    // Arrange
    const calls: unknown[] = [];
    const subject: Masker = {
      longest: 0,
      mask: () => '',
      maskPartial: (text, cutoff) => {
        calls.push(cutoff);
        return text;
      },
    };
    // Act
    const actual = holdBack(subject, 'ordinary text');
    // Assert
    expect(actual).toBe('ordinary text');
    expect(calls).toEqual([13]);
  });
});

describe('checkpoint and cancellation boundaries', () => {
  test('a saved source checkpoint restores independent cursors and units after restart', async () => {
    // Arrange
    const subject = rig(
      output({ cursor: 'file-cursor', consumed: 30 }),
      output({ cursor: 'event-cursor', consumed: 4 }),
      output({ cursor: 'next', consumed: 1 }),
    );
    await subject.runtime.ingest(transcript(100));
    await subject.runtime.ingest(protocol());
    const cursor = subject.checkpoints.at(-1)!.cursors;
    const restarted = createTailRuntime({ ...subject.deps, cursor });
    // Act
    const actual = await restarted.ingest(protocol());
    // Assert
    expect(subject.asked.at(-1)?.cursor).toBe('event-cursor');
    expect(actual).toMatchObject({ ok: true, value: { offset: 5 } });
    expect(subject.checkpoints.at(-1)?.sourceOffset).toBe(130);
  });

  test('unsafe input cursors never reach the translator', async () => {
    // Arrange
    const subject = rig(output());
    // Act
    const actual = await subject.runtime.ingest({ ...protocol(), cursor: 'sk-secret' });
    // Assert
    expect(actual.ok).toBe(false);
    expect(subject.asked).toEqual([]);
  });

  for (const cursor of ['x'.repeat(16 * 1024 + 1), JSON.stringify(Array.from({ length: 1_025 }, () => 'safe'))]) {
    test(`cursor serialization is bounded: ${cursor.length} characters`, async () => {
      // Arrange
      const subject = rig(output({ cursor }));
      // Act
      const actual = await subject.runtime.ingest(protocol());
      // Assert
      expect(actual.ok).toBe(false);
      expect(subject.checkpoints).toEqual([]);
    });
  }

  test('a failed checkpoint does not publish staged registers, proofs or the next cursor', async () => {
    // Arrange
    const next = output({
      cursor: 'next',
      registers: [{ register: 'partial', value: null }],
      records: [record('a')],
      proofs: [{ key: 'key', recordId: 'a', via: 'protocol-echo' }],
    });
    const subject = rig(next, next);
    const proofs: SendProof[] = [];
    subject.runtime.onProof(proof => proofs.push(proof));
    subject.control.checkpointFailure = { kind: 'failed', message: 'raw harness sk-secret' };
    // Act
    const failed = await subject.runtime.ingest(protocol());
    const beforeRetry = subject.runtime.registers();
    delete subject.control.checkpointFailure;
    const actual = await subject.runtime.ingest(protocol());
    // Assert
    expect(failed.ok).toBe(false);
    expect(JSON.stringify(failed)).not.toContain('raw harness');
    expect(beforeRetry).toEqual({});
    expect(actual).toMatchObject({ ok: true, value: { changed: ['partial'] } });
    expect(subject.asked.map(input => input.cursor)).toEqual([undefined, undefined]);
    expect(proofs).toHaveLength(1);
  });

  test('a timeout during the checkpoint save: the caller hears timeout, and memory takes what the log then saved', async () => {
    // Arrange
    const subject = rig(
      output({
        registers: [{ register: 'partial', value: null }],
        records: [record('a')],
        proofs: [{ key: 'key', recordId: 'a', via: 'protocol-echo' }],
      }),
    );
    const blocked = gate<void>();
    subject.control.checkpointGate = blocked.promise;
    const proofs: SendProof[] = [];
    subject.runtime.onProof(proof => proofs.push(proof));
    const pending = subject.runtime.ingest(protocol());
    await flush();
    // Act
    await subject.time.advance(LANE_LIMITS.translate.deadlineMs);
    const actual = await pending;
    blocked.release();
    await flush();
    // Assert
    expect(actual).toMatchObject({ ok: false, error: { kind: 'timeout' } });
    // The log saved it, so durable state is never ahead of memory (FT-7b): registers and proofs follow the save.
    expect(subject.runtime.registers().partial?.value).toBeNull();
    expect(proofs).toHaveLength(1);
  });

  test('a token expired before execution cannot invoke the translator', async () => {
    // Arrange
    const subject = rig(output());
    const pending = subject.runtime.ingest(protocol());
    // Act
    await subject.time.advance(LANE_LIMITS.translate.deadlineMs);
    const actual = await pending;
    // Assert
    expect(actual).toMatchObject({ ok: false, error: { kind: 'timeout' } });
    expect(subject.asked).toEqual([]);
  });

  for (const consumed of [-1, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    test(`invalid source progress cannot be checkpointed: ${consumed}`, async () => {
      // Arrange
      const subject = rig(output({ consumed }));
      // Act
      const actual = await subject.runtime.ingest(consumed === -1 ? transcript(100) : protocol());
      // Assert
      expect(actual.ok).toBe(false);
      expect(subject.checkpoints).toEqual([]);
    });
  }
});

describe('safe checkpoint serialization', () => {
  for (const cursor of ['{"nested":[null,true,2,"safe"]}', 'null', '7', '{"legacy":1}']) {
    test(`safe JSON cursor survives an envelope round trip: ${cursor}`, async () => {
      // Arrange
      const subject = rig(output({ cursor }));
      const runtime = createTailRuntime({ ...subject.deps, cursor });
      // Act
      const actual = await runtime.ingest({ ...transcript(100), cursor });
      // Assert
      expect(actual.ok).toBe(true);
      expect(subject.asked[0]?.cursor).toBe(cursor);
      const saved = JSON.parse(subject.checkpoints.at(-1)!.cursors);
      expect(saved.version).toBe(1);
      expect(Object.values(saved.sources)).toEqual([{ offset: 101, cursor, file: 'session.jsonl' }]);
    });
  }

  test('an unsafe saved cursor is discarded without exposing it to the translator', async () => {
    // Arrange
    const subject = rig(output());
    const runtime = createTailRuntime({ ...subject.deps, cursor: 'sk-secret' });
    // Act
    await runtime.ingest(transcript(100));
    // Assert
    expect(subject.asked[0]?.cursor).toBeUndefined();
    expect(subject.checkpoints).toHaveLength(1);
  });

  test('a pane maintains its own count and cursor alongside protocol and transcript progress', async () => {
    // Arrange
    const subject = rig(output({ cursor: 'pane-1' }), output(), output({ cursor: 'pane-2' }));
    const pane: TranslatorInput<string> = { input: { source: 'pane', look: 'screen', at: instantFromEpochMs(1) } };
    await subject.runtime.ingest(pane);
    await subject.runtime.ingest(protocol());
    // Act
    const actual = await subject.runtime.ingest(pane);
    // Assert
    expect(subject.asked.at(-1)?.cursor).toBe('pane-1');
    expect(actual).toMatchObject({ ok: true, value: { offset: 2 } });
    expect(subject.checkpoints.at(-1)?.sourceOffset).toBe(0);
  });

  test('a late send answer cannot settle twice or let an unbounded replacement through', async () => {
    // Arrange
    const subject = rig();
    const blocked = gate<{ result: 'acked'; key: string }>();
    const runtime = createTailRuntime({
      ...subject.deps,
      limits: { ...LANE_LIMITS, send: { running: 1, waiting: 0, deadlineMs: 10 } },
      channel: { deliver: () => blocked.promise },
    });
    const heard: unknown[] = [];
    runtime.onSettled(value => heard.push(value));
    const request = {
      sendId: 's',
      text: 'text',
      attempt: { n: 1, channel: 'typed' as const, phase: 'handed' as const, at: instantFromEpochMs(1) },
    };
    await runtime.deliver(request);
    await flush();
    await subject.time.advance(10);
    // Act
    await runtime.deliver({ ...request, sendId: 'replacement' });
    await flush();
    blocked.release({ result: 'acked', key: 'late' });
    await flush();
    // Assert
    expect(heard).toEqual([
      { sendId: 's', n: 1, result: { result: 'unknown', reason: 'the channel did not answer in time' } },
      { sendId: 'replacement', n: 1, result: { result: 'refused', reason: 'the send lane is full' } },
    ]);
  });

  test('an unknown channel reason is replaced with a safe fixed diagnostic', async () => {
    // Arrange
    const subject = rig();
    const runtime = createTailRuntime({
      ...subject.deps,
      channel: { deliver: async () => ({ result: 'unknown' as const, reason: 'raw harness sk-secret' }) },
    });
    const heard: unknown[] = [];
    runtime.onSettled(value => heard.push(value));
    // Act
    await runtime.deliver({
      sendId: 's',
      text: 'text',
      attempt: { n: 1, channel: 'typed', phase: 'handed', at: instantFromEpochMs(1) },
    });
    await flush();
    // Assert
    expect(heard).toEqual([
      { sendId: 's', n: 1, result: { result: 'unknown', reason: 'the channel could not confirm the send' } },
    ]);
  });
});

test('a checkpoint envelope can restore multiple individually bounded opaque cursors', async () => {
  // Arrange
  const fileCursor = 'f'.repeat(10_000);
  const eventCursor = 'e'.repeat(10_000);
  const subject = rig(output({ cursor: fileCursor }), output({ cursor: eventCursor }), output());
  await subject.runtime.ingest(transcript(100));
  await subject.runtime.ingest(protocol());
  const restarted = createTailRuntime({ ...subject.deps, cursor: subject.checkpoints.at(-1)!.cursors });
  // Act
  await restarted.ingest(protocol());
  // Assert
  expect(subject.asked.at(-1)?.cursor).toBe(eventCursor);
});

test('an envelope past its byte budget drops the OLDEST files and still saves, so the last restorable envelope is always replaced by a whole one', async () => {
  // Arrange
  const subject = rig(...Array.from({ length: 4 }, () => output({ cursor: 'f'.repeat(16 * 1024) })));
  for (let n = 0; n < 3; n += 1) {
    await subject.runtime.ingest({
      input: { source: 'transcript', from: 100, file: `file-${n}.jsonl`, bytes: new Uint8Array() },
    });
  }
  // Act
  const actual = await subject.runtime.ingest({
    input: { source: 'transcript', from: 100, file: 'file-3.jsonl', bytes: new Uint8Array() },
  });
  // Assert
  expect(actual).toMatchObject({ ok: true });
  expect(subject.checkpoints).toHaveLength(4);
  const saved = subject.checkpoints.at(-1)?.cursors ?? '';
  expect(saved.length).toBeLessThanOrEqual(64 * 1024);
  expect(Object.keys(JSON.parse(saved).sources)).toHaveLength(3);
});

for (const cursor of [
  '{"duplicate":"\\u0073k-secret","duplicate":"safe"}',
  JSON.stringify('{"pending":"\\u0073k-secret"}'),
  '"bad\\q"',
]) {
  test(`unsafe cursor string tokens cannot hide behind duplicate keys or nested encoding: ${cursor}`, async () => {
    // Arrange
    const subject = rig(output({ cursor }));
    // Act
    const actual = await subject.runtime.ingest(protocol());
    // Assert
    expect(actual.ok).toBe(false);
    expect(subject.checkpoints).toEqual([]);
  });
}

test('a rejected append cannot release the translate slot while another append is still uncancellable', async () => {
  // Arrange
  const subject = rig(output({ records: [record('throwing'), record('blocked')] }));
  const blocked = gate<Awaited<ReturnType<typeof subject.deps.log.append>>>();
  const runtime = createTailRuntime({
    ...subject.deps,
    limits: { ...LANE_LIMITS, translate: { running: 1, waiting: 0, deadlineMs: 10 } },
    log: {
      ...subject.deps.log,
      append: entry =>
        entry.recordId === 'throwing' ? Promise.reject(new Error('raw harness sk-secret')) : blocked.promise,
    },
  });
  let answered = false;
  const pending = runtime.ingest(protocol());
  void pending.then(() => {
    answered = true;
  });
  await flush();
  const beforeDeadline = answered;
  // Act
  await subject.time.advance(10);
  const actual = await runtime.ingest(protocol());
  // Assert
  expect(beforeDeadline).toBe(false);
  expect(await pending).toMatchObject({ ok: false, error: { kind: 'timeout' } });
  expect(actual).toMatchObject({ ok: false, error: { kind: 'busy' } });
  blocked.release(ok({ outcome: 'appended', head: { epoch: 1, seq: 1 } }));
  await flush();
});

test('an append that throws is sanitized after all remaining writes settle', async () => {
  // Arrange
  const subject = rig(output({ records: [record('a')] }));
  const runtime = createTailRuntime({
    ...subject.deps,
    log: {
      ...subject.deps.log,
      append: () => {
        throw new Error('raw harness sk-secret');
      },
    },
  });
  // Act
  const actual = await runtime.ingest(protocol());
  // Assert
  expect(actual).toMatchObject({ ok: false, error: { kind: 'log' } });
  expect(JSON.stringify(actual)).not.toContain('raw harness');
  expect(subject.checkpoints).toEqual([]);
});

test('distinct transcript positions retain separate gaps even when an opaque translator cursor is unchanged', async () => {
  // Arrange
  const next = output({ gaps: [{ reason: 'reconnect' }] });
  const subject = rig(next, next);
  // Act
  await subject.runtime.ingest({ ...transcript(100), cursor: 'unchanged' });
  await subject.runtime.ingest({ ...transcript(200), cursor: 'unchanged' });
  // Assert
  expect(subject.entries).toHaveLength(2);
  expect(new Set(subject.entries.map(entry => entry.recordId)).size).toBe(2);
});
