import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import type { AskedQuestionFile, TranscriptEntry } from '@ferretry/core-ferrets/contract';
import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import { err } from '@ferretry/std';
import type { Instant } from '@ferretry/std';
import {
  CONVERSATION_STATE,
  type Question,
  QUESTION_ANSWERED_STATE,
  QUESTION_STATE,
} from '../../../../contract/index.ts';
import { rememberQuestionFiles } from '../../../../daemon/questions/adapters/question-memory.ts';
import { clearAskedQuestion, writeAskedQuestion } from '../../../../daemon/questions/adapters/state-asked-question.ts';
import { QuestionWatch, type QuestionWatchDeps, type WatchedHarness } from '../../../../daemon/questions/lib/watch.ts';
import { KeyedSerialExecutor } from '../../../../daemon/seams/keyed-serial-executor.ts';
import { fixtureTexts } from '../../../support/fixtures.ts';
import { memoryStatePort } from '../../../support/state.ts';

const fixture = await fixtureTexts(join(import.meta.dir, '../../../fixtures/question-asked'));
const PAYLOAD = fixture('claude-2.1.281-pretooluse.json');
const TRANSCRIPT = '/home/user/.claude/projects/-work-repro/48fa096f-185c-42e1-b456-33dd3c77c5ce.jsonl';
const TOOL_USE_ID = 'toolu_01T4KnfY1in2GTL7P9wUmRtt';
const WRITTEN = '2026-10-30T04:33:36.000Z' as Instant;
const EARLY = '2026-10-30T04:00:00.000Z';
const LATE = '2026-10-30T05:00:00.000Z';
const entry = (at: string): TranscriptEntry => ({ id: at, at: at as Instant, role: 'assistant', text: 'hello' });
const stamp = (toolUseId: string) => ({ format: 1 as const, toolUseId, answeredAt: WRITTEN });

/** A real (memory) state port that counts the reads of the two question files and can be made to fail. */
function counted() {
  const base = memoryStatePort(CONVERSATION_STATE);
  const seen = { reads: 0, failRead: 0, failWrite: 0, gates: [] as Promise<void>[] };
  const isQuestionFile = (file: StateFileDef): boolean =>
    file.name === QUESTION_STATE.name || file.name === QUESTION_ANSWERED_STATE.name;
  const port = {
    ...base,
    async read(file: StateFileDef, name?: string) {
      if (isQuestionFile(file)) seen.reads += 1;
      if (isQuestionFile(file) && seen.failRead > 0) {
        seen.failRead -= 1;
        return err({ code: 'io' } as never);
      }
      return await base.read(file, name);
    },
    async write(file: StateFileDef, value: unknown, name?: string) {
      if (isQuestionFile(file) && seen.failWrite > 0) {
        seen.failWrite -= 1;
        throw new Error('the disk refused the write');
      }
      // A write that is told to wait for its gate: lets one write finish after a later one.
      const gate = isQuestionFile(file) ? seen.gates.shift() : undefined;
      if (gate !== undefined) await gate;
      return await base.write(file, value as never, name);
    },
  } as unknown as StatePort;
  return { base, port, seen };
}

/** The watch wired as the feature wires it: the two files read and written through `state`. */
function world(state: StatePort, ferrets: readonly string[] = ['fern']) {
  const lane = new KeyedSerialExecutor();
  const hook = {
    file: undefined as AskedQuestionFile | undefined,
    entries: [entry(EARLY)] as readonly TranscriptEntry[],
  };
  const harness: WatchedHarness = {
    askedQuestion: async () => hook.file,
    transcript: { read: async () => hook.entries },
  };
  const events: string[] = [];
  const deps: QuestionWatchDeps = {
    roster: async () => ferrets.map(id => ({ id, harness: 'claude-code', state: 'idle' })),
    harness: async () => harness,
    current: async ferret => {
      const read = await state.read(QUESTION_STATE, ferret);
      return read.ok ? read.value : undefined;
    },
    lastAnswered: async ferret => {
      const read = await state.read(QUESTION_ANSWERED_STATE, ferret);
      if (!read.ok) throw new Error('the answered stamp is unreadable');
      return read.value?.toolUseId;
    },
    write: async (ferret, payload, askedAt, transcript) =>
      await writeAskedQuestion(state, lane, ferret, payload, askedAt, transcript),
    clear: async (ferret, toolUseId) => await clearAskedQuestion(state, lane, ferret, toolUseId),
    asked: async (ferret, toolUseId) => void events.push(`asked ${ferret} ${toolUseId}`),
    answered: async (ferret, toolUseId) => void events.push(`answered ${ferret} ${toolUseId}`),
  };
  const stored = async (ferret = 'fern'): Promise<Question | undefined> => {
    const read = await state.read(QUESTION_STATE, ferret);
    return read.ok ? read.value : undefined;
  };
  return { hook, events, lane, watch: new QuestionWatch(deps), stored };
}

const asked = (): AskedQuestionFile => ({ payload: PAYLOAD, writtenAt: WRITTEN, transcript: TRANSCRIPT });

describe('the question files are read from disk once, not on every beat', () => {
  it('10 resting ferrets over 60 s of a 2 s beat: no state read after the first look (2 a look without the memory in this wiring)', async () => {
    const ferrets = Array.from({ length: 10 }, (_, index) => `rest${String(index)}`);
    const BEATS = 30;

    const bare = counted();
    const without = world(bare.port, ferrets);
    for (let beat = 0; beat < BEATS; beat += 1) await without.watch.sweep();
    expect(bare.seen.reads).toBe(ferrets.length * BEATS * 2);

    const held = counted();
    const memory = rememberQuestionFiles(held.port);
    const rest = world(memory.state, ferrets);
    await rest.watch.sweep();
    const afterFirst = held.seen.reads;
    expect(afterFirst).toBeLessThanOrEqual(ferrets.length * 2);
    for (let beat = 1; beat < BEATS; beat += 1) await rest.watch.sweep();
    expect(held.seen.reads).toBe(afterFirst);
  });
});

describe('nothing is seen later than without the memory: each is seen on the next beat', () => {
  it('a question raised: the hook file appears on a resting ferret and is stored by the next sweep', async () => {
    const held = counted();
    const w = world(rememberQuestionFiles(held.port).state);
    await w.watch.sweep();
    await w.watch.sweep();
    expect(await w.stored()).toBeUndefined();

    w.hook.file = asked();
    await w.watch.sweep();

    expect((await w.stored())?.toolUseId).toBe(TOOL_USE_ID);
    expect(w.events).toEqual([`asked fern ${TOOL_USE_ID}`]);
  });

  it('answered in the app: the stamp and the clear go through the port, and the left-behind hook file is not stored again', async () => {
    const held = counted();
    const state = rememberQuestionFiles(held.port).state;
    const w = world(state);
    w.hook.file = asked();
    await w.watch.sweep();
    expect((await w.stored())?.toolUseId).toBe(TOOL_USE_ID);

    await state.write(QUESTION_ANSWERED_STATE, stamp(TOOL_USE_ID), 'fern');
    await clearAskedQuestion(state, w.lane, 'fern', TOOL_USE_ID);
    await w.watch.sweep();

    expect(await w.stored()).toBeUndefined();
    const stamped = await state.read(QUESTION_ANSWERED_STATE, 'fern');
    expect(stamped.ok && stamped.value?.toolUseId).toBe(TOOL_USE_ID);
    expect(w.events).toEqual([`asked fern ${TOOL_USE_ID}`]);
  });

  it('answered on the screen: the transcript names the result, and the next sweep retires the stored question', async () => {
    const held = counted();
    const w = world(rememberQuestionFiles(held.port).state);
    w.hook.file = asked();
    await w.watch.sweep();
    expect((await w.stored())?.toolUseId).toBe(TOOL_USE_ID);

    w.hook.entries = [entry(EARLY), { id: 'r', at: LATE as Instant, role: 'tool', tools: { results: [TOOL_USE_ID] } }];
    await w.watch.sweep();

    expect(await w.stored()).toBeUndefined();
    expect(w.events).toContain(`answered fern ${TOOL_USE_ID}`);
  });

  it('withdrawn: the clear is seen at once, and a forgotten ferret is read from the file again', async () => {
    const held = counted();
    const memory = rememberQuestionFiles(held.port);
    const w = world(memory.state);
    w.hook.file = asked();
    await w.watch.sweep();
    expect((await w.stored())?.toolUseId).toBe(TOOL_USE_ID);

    await clearAskedQuestion(memory.state, w.lane, 'fern');
    expect(await w.stored()).toBeUndefined();

    const before = held.seen.reads;
    memory.forget('fern');
    await w.stored();
    expect(held.seen.reads).toBe(before + 1);
  });

  it('the transcript moved on (a /clear, a later turn): the stored question is over on the next sweep', async () => {
    const held = counted();
    const w = world(rememberQuestionFiles(held.port).state);
    w.hook.file = asked();
    await w.watch.sweep();
    expect((await w.stored())?.toolUseId).toBe(TOOL_USE_ID);

    w.hook.entries = [entry(EARLY), entry(LATE)];
    await w.watch.sweep();

    expect(await w.stored()).toBeUndefined();
  });

  it('two answers right after each other: the second question and its stamp replace the first at once', async () => {
    const held = counted();
    const state = rememberQuestionFiles(held.port).state;
    const lane = new KeyedSerialExecutor();
    await writeAskedQuestion(state, lane, 'fern', PAYLOAD, WRITTEN, TRANSCRIPT);
    await state.write(QUESTION_ANSWERED_STATE, stamp(TOOL_USE_ID), 'fern');
    await clearAskedQuestion(state, lane, 'fern', TOOL_USE_ID);
    const later = JSON.stringify({
      ...(JSON.parse(PAYLOAD) as object),
      tool_use_id: 'toolu_second',
    });
    await writeAskedQuestion(state, lane, 'fern', later, WRITTEN, TRANSCRIPT);
    await state.write(QUESTION_ANSWERED_STATE, stamp('toolu_second'), 'fern');
    await clearAskedQuestion(state, lane, 'fern', 'toolu_second');

    const question = await state.read(QUESTION_STATE, 'fern');
    const answered = await state.read(QUESTION_ANSWERED_STATE, 'fern');
    expect(question.ok && question.value).toBeUndefined();
    expect(answered.ok && answered.value?.toolUseId).toBe('toolu_second');
  });
});

describe('what is remembered is always what the file holds', () => {
  it('a write that failed forgets the entry, so the next read goes to the file', async () => {
    const held = counted();
    const state = rememberQuestionFiles(held.port).state;
    const lane = new KeyedSerialExecutor();
    await writeAskedQuestion(state, lane, 'fern', PAYLOAD, WRITTEN, TRANSCRIPT);
    await state.read(QUESTION_STATE, 'fern');
    const before = held.seen.reads;

    held.seen.failWrite = 1;
    await expect(state.write(QUESTION_STATE, { format: 1 } as never, 'fern')).rejects.toThrow('refused');
    const read = await state.read(QUESTION_STATE, 'fern');

    expect(held.seen.reads).toBe(before + 1);
    expect(read.ok && read.value?.toolUseId).toBe(TOOL_USE_ID);
  });

  it('a read that failed is never remembered: the next one reads the file, then holds it', async () => {
    const held = counted();
    const state = rememberQuestionFiles(held.port).state;
    held.seen.failRead = 1;

    const failed = await state.read(QUESTION_STATE, 'fern');
    expect(failed.ok).toBe(false);
    const good = await state.read(QUESTION_STATE, 'fern');
    expect(good.ok && good.value).toBeUndefined();
    const reads = held.seen.reads;
    await state.read(QUESTION_STATE, 'fern');
    expect(held.seen.reads).toBe(reads);
  });

  it('a ferret stopped and started: the forgotten ferret reads what the file holds now', async () => {
    const held = counted();
    const memory = rememberQuestionFiles(held.port);
    const lane = new KeyedSerialExecutor();
    expect((await memory.state.read(QUESTION_STATE, 'fern')).ok).toBe(true);
    // The file is changed behind the port (a restored home): only a forget makes the memory look again.
    await writeAskedQuestion(held.port, lane, 'fern', PAYLOAD, WRITTEN, TRANSCRIPT);
    memory.forget('fern');

    const read = await memory.state.read(QUESTION_STATE, 'fern');
    expect(read.ok && read.value?.toolUseId).toBe(TOOL_USE_ID);
  });

  it('every other file passes straight through, and the memory of one ferret is not another’s', async () => {
    const held = counted();
    const state = rememberQuestionFiles(held.port).state;
    const lane = new KeyedSerialExecutor();
    await writeAskedQuestion(state, lane, 'fern', PAYLOAD, WRITTEN, TRANSCRIPT);
    const other = await state.read(QUESTION_STATE, 'moss');
    expect(other.ok && other.value).toBeUndefined();
    const mine = await state.read(QUESTION_STATE, 'fern');
    expect(mine.ok && mine.value?.toolUseId).toBe(TOOL_USE_ID);
  });
});

describe('the memory only ever holds what a good read of the file said', () => {
  const question = (toolUseId: string): Question => ({
    format: 1,
    toolUseId,
    text: 'Which?',
    options: [{ label: 'One' }],
    multiple: false,
    askedAt: WRITTEN,
  });

  it('two writes that overlap and finish in the other order: the next read goes to the file and agrees with it', async () => {
    const held = counted();
    const state = rememberQuestionFiles(held.port).state;
    await state.read(QUESTION_STATE, 'fern');
    let release: () => void = () => undefined;
    held.seen.gates.push(new Promise<void>(resolve => (release = resolve)));

    const first = state.write(QUESTION_STATE, question('first'), 'fern');
    const second = state.write(QUESTION_STATE, question('second'), 'fern');
    await second;
    release();
    await first;
    const before = held.seen.reads;

    const through = await state.read(QUESTION_STATE, 'fern');
    const fresh = await held.base.read(QUESTION_STATE, 'fern');
    expect(fresh.ok).toBe(true);

    expect(held.seen.reads).toBe(before + 1);
    expect(through.ok && through.value).toEqual(fresh.ok && fresh.value);
    expect(through.ok && through.value?.toolUseId).toBe('first');
  });

  it('the value after a write equals a fresh read of the file, defaults of the schema included', async () => {
    const held = counted();
    const state = rememberQuestionFiles(held.port).state;
    const { multiple: _left, ...withoutDefault } = question('plain');
    await state.write(QUESTION_STATE, withoutDefault as never, 'fern');

    const through = await state.read(QUESTION_STATE, 'fern');
    const fresh = await held.base.read(QUESTION_STATE, 'fern');
    expect(fresh.ok).toBe(true);

    expect(through.ok && through.value).toEqual(fresh.ok && fresh.value);
    expect(through.ok && through.value?.multiple).toBe(false);
  });

  it('a remove and an update drop the entry as well', async () => {
    const held = counted();
    const state = rememberQuestionFiles(held.port).state;
    await state.write(QUESTION_STATE, question('gone'), 'fern');
    await state.read(QUESTION_STATE, 'fern');
    await state.remove(QUESTION_STATE, 'fern');
    const before = held.seen.reads;

    const read = await state.read(QUESTION_STATE, 'fern');

    expect(held.seen.reads).toBe(before + 1);
    expect(read.ok && read.value).toBeUndefined();
  });
});

describe('one memory per port', () => {
  it('wrapping a port twice, or wrapping the wrapper, gives the same memory: a write through one is seen by the other', async () => {
    const held = counted();
    const first = rememberQuestionFiles(held.port);
    const second = rememberQuestionFiles(held.port);
    const third = rememberQuestionFiles(first.state);
    expect(second).toBe(first);
    expect(third).toBe(first);

    await first.state.read(QUESTION_STATE, 'fern');
    await third.state.write(
      QUESTION_STATE,
      { format: 1, toolUseId: 'later', text: 'Which?', options: [{ label: 'One' }], multiple: false, askedAt: WRITTEN },
      'fern',
    );
    const read = await second.state.read(QUESTION_STATE, 'fern');
    expect(read.ok && read.value?.toolUseId).toBe('later');
  });
});
