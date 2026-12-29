import { describe, expect, test } from 'bun:test';
import { type AcpRecord, MAX_RECORD_TEXT, RESTART_CUT_OFF, type SessionUpdate } from '../../contract/index.ts';
import { PAYLOAD_BUDGET } from '../../daemon/lib/payload.ts';
import { holdRequest } from '../../daemon/lib/permission.ts';
import {
  FRESH_VIEW,
  interruptedIn,
  lookOf,
  observationOf,
  reduce,
  type SessionEvent,
  type SessionView,
} from '../../daemon/lib/session.ts';

const AT = '2026-12-02T00:00:00.000Z';
const fold = (events: readonly SessionEvent[]) => {
  let view: SessionView = FRESH_VIEW;
  const records = events.flatMap(event => {
    const next = reduce(view, event);
    view = next.view;
    return [...next.records];
  });
  return { view, records };
};
const chunk = (
  text: string,
  kind: 'agent_message_chunk' | 'agent_thought_chunk' = 'agent_message_chunk',
): SessionEvent => ({
  t: 'update',
  at: AT,
  update: { sessionUpdate: kind, content: { type: 'text', text } } as SessionUpdate,
});

/** An update the agent numbered (`_meta` seq). */
const numbered = (text: string, seq: number): SessionEvent => ({ ...(chunk(text) as object), seq }) as SessionEvent;

describe('the live readout when the conversation log cannot be written', () => {
  test('the status says so, ahead of the tool, and the look changes', () => {
    const view = { ...FRESH_VIEW, tool: 'Read soil' };
    const quiet = lookOf(view, undefined, text => text);
    const failing = lookOf(view, undefined, text => text, 'ENOSPC');
    expect(quiet.status).toBe('Read soil');
    expect(failing.status).toBe('conversation log not written: ENOSPC');
    expect(failing.frame).not.toBe(quiet.frame);
  });
});

describe('the session fold', () => {
  test('a merged message over the most one record holds is still ONE record here: it is masked whole, and only then split by the file', () => {
    const big = `${'a'.repeat(MAX_RECORD_TEXT - 1)}😀${'b'.repeat(MAX_RECORD_TEXT + 7)}`;
    const { records } = fold([
      { t: 'prompt-sent', at: AT, text: 'q' },
      numbered(big.slice(0, 300_000), 4),
      numbered(big.slice(300_000), 5),
      { t: 'prompt-ended', at: AT, stopReason: 'end_turn' },
    ]);
    const said = records.filter(record => record.kind === 'assistant');
    expect(said.map(record => [(record as { text: string }).text, record.seq])).toEqual([[big, 5]]);
    expect(records.map(record => record.kind)).toEqual(['user', 'turn', 'assistant', 'turn']);
  });

  test('chunks of one message are one record, written when the message ends, and a thought is its own', () => {
    const { records } = fold([
      { t: 'prompt-sent', at: AT, text: 'q' },
      chunk('a'),
      chunk('b'),
      chunk('thinking', 'agent_thought_chunk'),
      chunk('c'),
      { t: 'prompt-ended', at: AT, stopReason: 'end_turn' },
    ]);
    expect(
      records.map(record => [record.kind, 'text' in record ? record.text : record.kind === 'turn' ? record.state : '']),
    ).toEqual([
      ['user', 'q'],
      ['turn', 'started'],
      ['assistant', 'ab'],
      ['thought', 'thinking'],
      ['assistant', 'c'],
      ['turn', 'completed'],
    ]);
  });

  test('a turn is busy until it ends; a cancelled turn is aborted and an unexplained end is aborted too', () => {
    expect(fold([{ t: 'prompt-sent', at: AT, text: 'q' }]).view.phase).toBe('busy');
    const done = fold([
      { t: 'prompt-sent', at: AT, text: 'q' },
      { t: 'prompt-ended', at: AT, stopReason: 'cancelled' },
    ]);
    expect(done.view.phase).toBe('idle');
    expect(done.records.at(-1)).toMatchObject({ kind: 'turn', state: 'aborted', stopReason: 'cancelled' });
    expect(
      fold([
        { t: 'prompt-sent', at: AT, text: 'q' },
        { t: 'prompt-ended', at: AT, cause: 'agent-error' },
      ]).records.at(-1),
    ).toMatchObject({
      state: 'aborted',
      cause: 'agent-error',
    });
  });

  test('a prompt on its way makes the session busy and records nothing of it; what was being said is closed first', () => {
    expect(fold([{ t: 'prompt-begun', at: AT }])).toMatchObject({ view: { phase: 'busy' }, records: [] });
    const { records } = fold([chunk('half said'), { t: 'prompt-begun', at: AT }]);
    expect(records.map(record => record.kind)).toEqual(['assistant']);
  });

  test('an exited session stays exited when a late prompt result arrives', () => {
    const view = fold([
      { t: 'prompt-sent', at: AT, text: 'q' },
      { t: 'exited', at: AT },
      { t: 'prompt-ended', at: AT, cause: 'agent-exited' },
    ]).view;
    expect(view.phase).toBe('exited');
  });

  test('a tool is recorded with its input and output bounded', () => {
    const big = 'x'.repeat(40_000);
    const { records } = fold([
      {
        t: 'update',
        at: AT,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 't',
          title: 'Run',
          kind: 'execute',
          rawInput: { big },
        } as SessionUpdate,
      },
      {
        t: 'update',
        at: AT,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 't',
          status: 'completed',
          rawOutput: big,
        } as SessionUpdate,
      },
    ]);
    const [call, update] = records;
    expect(call).toMatchObject({ kind: 'tool', id: 't', title: 'Run', tool: 'execute' });
    // What the fold keeps is bounded; the text a file holds is made by its writer (payload.test.ts).
    expect((call as { input: string }).input.length).toBeLessThan(PAYLOAD_BUDGET + 20);
    expect((update as { output: string }).output).toHaveLength(PAYLOAD_BUDGET);
  });
});

describe('what a look and an observation say', () => {
  const mask = (text: string) => text.replaceAll('SECRET', '***');
  const held = holdRequest(
    7,
    'req-1',
    {
      sessionId: 's',
      toolCall: { toolCallId: 't', title: 'Run SECRET', kind: 'execute', rawInput: { cmd: 'SECRET' } },
      options: [{ optionId: 'o', name: 'Allow once', kind: 'allow_once' }],
    },
    'fake-acp',
    mask,
    'tool-key',
  );

  test('a busy session works, an idle one is at its prompt, and the frame moves with every change', () => {
    const idle = FRESH_VIEW;
    const busy = fold([{ t: 'prompt-sent', at: AT, text: 'q' }]).view;
    expect(lookOf(idle, undefined, mask)).toMatchObject({ working: false, atPrompt: true, permission: false });
    expect(lookOf(busy, undefined, mask)).toMatchObject({ working: true, atPrompt: false, permission: false });
    expect(lookOf(idle, undefined, mask).frame).not.toBe(lookOf(busy, undefined, mask).frame);
    expect(lookOf(busy, undefined, mask).frame).toBe(lookOf(busy, undefined, mask).frame);
  });

  test('a held request is a permission look that is not working, with the request masked as data', () => {
    const busy = fold([{ t: 'prompt-sent', at: AT, text: 'q' }]).view;
    const look = lookOf(busy, held, mask);
    expect(look).toMatchObject({ working: false, atPrompt: false, permission: true });
    expect(JSON.stringify(look.request)).not.toContain('SECRET');
    expect(JSON.stringify(look.request)).toContain('Run ***');
    const observed = observationOf(busy, held, mask);
    expect(observed).toMatchObject({
      alive: true,
      dead: false,
      promptReady: false,
      activeWork: true,
      blockingPrompt: 'Allow Run ***?',
    });
    expect(observed.draft).toBeUndefined();
    expect(observed.typing).toBeUndefined();
  });

  test('the readout status is the last tool title, masked', () => {
    const view = fold([
      {
        t: 'update',
        at: AT,
        update: { sessionUpdate: 'tool_call', toolCallId: 't', title: 'Read SECRET' } as SessionUpdate,
      },
    ]).view;
    expect(lookOf(view, undefined, mask).status).toBe('Read ***');
  });

  test('an exited session is dead, not ready, not working', () => {
    expect(observationOf(fold([{ t: 'exited', at: AT }]).view, undefined, mask)).toEqual({
      alive: false,
      dead: true,
      promptReady: false,
      activeWork: false,
    });
  });
});

const tool = (update: Record<string, unknown>): SessionEvent => ({
  t: 'update',
  at: AT,
  update: update as unknown as SessionUpdate,
});

describe('every other event the fold records', () => {
  test('a tool, its update and the usage are records; the status line follows the tool', () => {
    const { view, records } = fold([
      tool({
        sessionUpdate: 'tool_call',
        toolCallId: 't1',
        title: 'Run ls',
        kind: 'execute',
        status: 'pending',
        rawInput: { a: 1 },
      }),
      tool({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: 'done' }),
      tool({ sessionUpdate: 'usage_update', used: 10, size: 100 }),
    ]);
    // As a file would hold them: a tool's record carries its value beside the text until it is written.
    expect(JSON.parse(JSON.stringify(records))).toEqual([
      { v: 1, at: AT, kind: 'tool', id: 't1', title: 'Run ls', tool: 'execute', status: 'pending', input: '{"a":1}' },
      { v: 1, at: AT, kind: 'tool-update', id: 't1', status: 'completed', output: 'done' },
      { v: 1, at: AT, kind: 'usage', used: 10, size: 100 },
    ]);
    expect(view.tool).toBe('Run ls');
  });

  test('a tool with no title, kind, status or payload is just its id, and its update only what it said', () => {
    const { records } = fold([
      tool({ sessionUpdate: 'tool_call', toolCallId: 't2' }),
      tool({ sessionUpdate: 'tool_call_update', toolCallId: 't2' }),
    ]);
    expect(records).toEqual([
      { v: 1, at: AT, kind: 'tool', id: 't2' },
      { v: 1, at: AT, kind: 'tool-update', id: 't2' },
    ]);
  });

  test('a turn end carries its usage and its cause; an end that names none is aborted without a reason', () => {
    const { records } = fold([
      { t: 'prompt-ended', at: AT, stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 2 } },
      { t: 'prompt-ended', at: AT, cause: 'agent-exited' },
    ]);
    expect(records).toEqual([
      { v: 1, at: AT, kind: 'usage', inputTokens: 1, outputTokens: 2 },
      { v: 1, at: AT, kind: 'turn', state: 'completed', stopReason: 'end_turn' },
      { v: 1, at: AT, kind: 'turn', state: 'aborted', cause: 'agent-exited' },
    ]);
  });

  test('a turn that ends after the child did stays exited', () => {
    const { view } = fold([
      { t: 'exited', at: AT },
      { t: 'prompt-ended', at: AT, stopReason: 'end_turn' },
    ]);
    expect(view.phase).toBe('exited');
  });

  test('a question and its answer: the answer says whether the launch mode gave it', () => {
    const { records } = fold([
      { t: 'asked', at: AT, tool: 'Run ls', labels: ['Allow once', 'Deny'] },
      { t: 'chose', at: AT, tool: 'Run ls', label: 'Allow once', auto: false },
      { t: 'chose', at: AT, tool: 'Run ls', label: 'Allow once', auto: true },
    ]);
    expect(records).toEqual([
      { v: 1, at: AT, kind: 'permission', tool: 'Run ls', asked: ['Allow once', 'Deny'] },
      { v: 1, at: AT, kind: 'permission', tool: 'Run ls', asked: [], chose: 'Allow once' },
      { v: 1, at: AT, kind: 'permission', tool: 'Run ls', asked: [], chose: 'Allow once', auto: true },
    ]);
  });

  test('an error is a record, and the end of the child changes nothing else', () => {
    const { view, records } = fold([
      { t: 'error', at: AT, message: 'the agent sent something that is not a frame' },
      { t: 'exited', at: AT },
    ]);
    expect(records).toEqual([{ v: 1, at: AT, kind: 'error', message: 'the agent sent something that is not a frame' }]);
    expect(view.phase).toBe('exited');
  });

  test('a line that closes the message still merging writes its words and nothing else', () => {
    const { view, records } = fold([chunk('half a '), chunk('sentence'), { t: 'closed', at: AT }]);
    expect(records.map(record => record.kind)).toEqual(['assistant']);
    expect(records.map(record => ('text' in record ? record.text : ''))).toEqual(['half a sentence']);
    // Nothing is merging any more: the next words are a message of their own.
    const next = reduce(view, chunk('and more'));
    expect(next.records).toEqual([]);
  });
});

describe('a transcript that ends with a cut-off turn', () => {
  const at = '2026-12-02T10:00:00.000Z';
  const user: AcpRecord = { v: 1, at, kind: 'user', text: 'go' };
  const started: AcpRecord = { v: 1, at, kind: 'turn', state: 'started' };
  const aborted: AcpRecord = { v: 1, at, kind: 'turn', state: 'aborted', cause: 'daemon-restart' };
  const said: AcpRecord = { v: 1, at, kind: 'error', message: RESTART_CUT_OFF };
  const tool: AcpRecord = { v: 1, at, kind: 'tool', id: 't' };

  test('says the sentence while nothing of a later turn follows, whatever notes sit after the abort', () => {
    expect(interruptedIn([user, started, tool, aborted, said])).toBe(RESTART_CUT_OFF);
    expect(interruptedIn([user, started, aborted])).toBe(RESTART_CUT_OFF);
  });

  test('says nothing once a later prompt or turn was written, for an abort of another cause, or for no records', () => {
    expect(interruptedIn([user, started, aborted, said, user])).toBeUndefined();
    expect(interruptedIn([aborted, said, started])).toBeUndefined();
    expect(interruptedIn([user, { ...aborted, cause: 'agent-error' }])).toBeUndefined();
    expect(interruptedIn([])).toBeUndefined();
  });
});

describe('the id of a block still being merged', () => {
  const merged = (events: readonly SessionEvent[]) => fold(events).view.merging;
  const numbered = (event: SessionEvent, seq: number): SessionEvent => ({ ...event, seq }) as SessionEvent;

  test('is fixed when the block begins and does not move as chunks (and their seq) arrive', () => {
    const begun = merged([{ t: 'prompt-sent', at: AT, text: 'q' }, chunk('a')]);
    const grown = merged([
      { t: 'prompt-sent', at: AT, text: 'q' },
      chunk('a'),
      numbered(chunk('b'), 4),
      numbered(chunk('c'), 5),
    ]);
    expect(grown).toMatchObject({ text: 'abc', seq: 5 });
    expect(grown?.started).toBe(begun?.started as number);
  });

  test('is new for the next block: a thought between, or a tool call between', () => {
    const first = merged([{ t: 'prompt-sent', at: AT, text: 'q' }, chunk('a')])?.started;
    const afterThought = merged([
      { t: 'prompt-sent', at: AT, text: 'q' },
      chunk('a'),
      chunk('t', 'agent_thought_chunk'),
      chunk('b'),
    ]);
    expect(afterThought?.started).not.toBe(first);
    const afterTool = merged([
      { t: 'prompt-sent', at: AT, text: 'q' },
      chunk('a'),
      { t: 'update', at: AT, update: { sessionUpdate: 'tool_call', toolCallId: 't1' } as SessionUpdate },
      chunk('b'),
    ]);
    expect(afterTool?.started).not.toBe(first);
  });
});
