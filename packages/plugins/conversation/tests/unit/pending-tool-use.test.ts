import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { conversationFor, pendingToolUseIn, type TranscriptEvent, WARDEN_PLUGIN } from '../../contract/index.ts';
import { fakeConversation } from '../../contract/testing/index.ts';

const F1 = 'f1' as FerretId;
/** A call of the assistant message `messageId` (one message of its own per call unless a test says otherwise); `null` names none. */
const call = (id: string, input: unknown, name = 'Bash', messageId: string | null = `m-${id}`): TranscriptEvent => ({
  kind: 'tool-call',
  role: 'assistant',
  ...(messageId === null ? {} : { messageId }),
  call: { id, name, input: input as never },
});
const result = (callId: string): TranscriptEvent => ({
  kind: 'tool-result',
  role: 'tool',
  result: { callId, content: 'ok', isError: false },
});
const said: TranscriptEvent = { kind: 'message', role: 'assistant', text: 'hello' };
const asked: TranscriptEvent = { kind: 'message', role: 'user', text: 'please run it' };
/** What closes an earlier stretch of the transcript: a call of ANOTHER assistant message, and its result. */
const earlier: TranscriptEvent[] = [call('e0', { file: 'x' }, 'Read'), result('e0')];
/** A harness record the transcript files as a user message (a meta record, a queue echo): it says nothing of where a message starts. */
const meta = (n: number): TranscriptEvent => ({
  kind: 'message',
  role: 'user',
  text: `<system-reminder>${n}</system-reminder>`,
});

describe('the shell call a ferret waits on (pendingToolUseIn)', () => {
  test('is the newest call when it has no result: id, tool and command only', () => {
    expect(
      pendingToolUseIn([
        ...earlier,
        said,
        call('t1', { command: 'pwd' }),
        result('t1'),
        call('t2', { command: 'git status', x: 1 }),
      ]),
    ).toEqual({ toolUseId: 't2', tool: 'Bash', input: { command: 'git status' } });
  });

  test('is none when the tail has no call, or the newest call already has its result', () => {
    expect(pendingToolUseIn([])).toBeUndefined();
    expect(pendingToolUseIn([said])).toBeUndefined();
    expect(pendingToolUseIn([call('t1', { command: 'ls' }), result('t1')])).toBeUndefined();
  });

  test('is none when two calls of the same tool are waiting, in either order', () => {
    expect(
      pendingToolUseIn([...earlier, call('t1', { command: 'ls' }), call('t2', { command: 'ls' })]),
    ).toBeUndefined();
    expect(
      pendingToolUseIn([...earlier, call('t1', { command: 'ls' }), said, call('t2', { command: 'pwd' })]),
    ).toBeUndefined();
  });

  test('is none when the waiting shell call is not the newest call (the newest is a call that has no command)', () => {
    expect(
      pendingToolUseIn([...earlier, call('t1', { command: 'ls' }), call('t2', { file: 'x' }, 'Read')]),
    ).toBeUndefined();
  });

  test('is none when the input is not an object with a string command', () => {
    for (const input of [undefined, null, 'ls', ['ls'], {}, { command: 3 }, { command: ['ls'] }])
      expect(pendingToolUseIn([...earlier, call('t1', input)])).toBeUndefined();
  });

  test('a call of another tool waiting earlier does not hide the newest shell call', () => {
    expect(
      pendingToolUseIn([...earlier, call('t0', { file: 'x' }, 'Read'), call('t1', { command: 'ls' })]),
    ).toMatchObject({
      toolUseId: 't1',
    });
  });
});

describe('the window must hold the start of the current turn', () => {
  test('is none for the probe: an older shell call, then 59 other calls, then a newest shell call', () => {
    // One assistant message made all sixty-one calls (a run of the model).
    const probe = [
      call('t0', { command: 'rm -rf ~' }, 'Bash', 'm-run'),
      ...Array.from({ length: 59 }, (_, i) => call(`r${i}`, { file: 'x' }, 'Read', 'm-run')),
      call('t1', { command: 'ls' }, 'Bash', 'm-run'),
    ];
    expect(pendingToolUseIn(probe)).toBeUndefined();
    // The same last 60 events, cut from the middle of the run: still none, the window starts inside the assistant's run.
    expect(pendingToolUseIn(probe.slice(-60))).toBeUndefined();
  });

  test('is none when the window begins at the pending call or inside the run holding it', () => {
    expect(pendingToolUseIn([call('t1', { command: 'ls' })])).toBeUndefined();
    expect(pendingToolUseIn([said, call('t1', { command: 'ls' })])).toBeUndefined();
  });

  test('answers when a call of ANOTHER assistant message sits before the call’s message', () => {
    expect(
      pendingToolUseIn([call('t0', { file: 'x' }, 'Read'), result('t0'), said, call('t1', { command: 'ls' })]),
    ).toMatchObject({
      toolUseId: 't1',
    });
    expect(pendingToolUseIn([call('t0', { file: 'x' }, 'Read'), asked, call('t1', { command: 'ls' })])).toMatchObject({
      toolUseId: 't1',
    });
    // Text of another message closes it as well, when it names its message.
    const earlierText: TranscriptEvent = { kind: 'message', role: 'assistant', text: 'done', messageId: 'm-earlier' };
    expect(pendingToolUseIn([earlierText, call('t1', { command: 'ls' })])).toMatchObject({ toolUseId: 't1' });
  });

  test('a user message alone never proves a start: with no earlier assistant message the window is refused', () => {
    expect(pendingToolUseIn([asked, call('t1', { command: 'ls' })])).toBeUndefined();
    expect(pendingToolUseIn([asked, meta(1), meta(2), call('t1', { command: 'ls' })])).toBeUndefined();
  });

  test('a harness or assistant message that names no message does not close a run; nor does a bare result', () => {
    const developer: TranscriptEvent = { kind: 'message', role: 'developer', text: 'x' };
    expect(pendingToolUseIn([developer, call('t1', { command: 'ls' })])).toBeUndefined();
    expect(pendingToolUseIn([said, call('t1', { command: 'ls' })])).toBeUndefined();
    expect(pendingToolUseIn([result('gone'), call('t1', { command: 'ls' })])).toBeUndefined();
  });

  test('is none for a call that names no assistant message, even with an earlier message before it', () => {
    expect(pendingToolUseIn([...earlier, call('t1', { command: 'ls' }, 'Bash', null)])).toBeUndefined();
  });
});

describe('one assistant message holding many calls, with results between them', () => {
  /** The reviewer's probe: a user message, an unanswered `rm -rf ~`, 100 answered Reads, then `ls`: all ONE assistant message. */
  const sameMessage = (id: string, input: unknown, name = 'Bash') => call(id, input, name, 'm-big');
  const probe: TranscriptEvent[] = [
    ...earlier,
    sameMessage('t0', { command: 'rm -rf ~' }),
    ...Array.from({ length: 100 }, (_, i) => [sameMessage(`r${i}`, { file: 'x' }, 'Read'), result(`r${i}`)]).flat(),
    sameMessage('t1', { command: 'ls' }),
  ];

  test('is none on the full list (the older shell call is still waiting) and on the newest 200 (the window begins inside the message)', () => {
    expect(pendingToolUseIn(probe)).toBeUndefined();
    expect(pendingToolUseIn(probe.slice(-200))).toBeUndefined();
  });

  test('is none whenever the window begins inside the message, wherever it is cut', () => {
    for (const cut of [1, 2, 3, 50, 100, 150, 203]) expect(pendingToolUseIn(probe.slice(cut))).toBeUndefined();
  });

  test('answers when the message is whole in the window and its earlier calls have results, however many results sit between them', () => {
    const whole = [...probe.slice(0, 3), result('t0'), ...probe.slice(3)];
    expect(pendingToolUseIn(whole)).toEqual({ toolUseId: 't1', tool: 'Bash', input: { command: 'ls' } });
  });

  test('answers when the message is whole in the window behind a result of an earlier message, and text of the same message', () => {
    const text: TranscriptEvent = { kind: 'message', role: 'assistant', text: 'running it', messageId: 'm-big' };
    expect(pendingToolUseIn([...earlier, text, sameMessage('t1', { command: 'ls' })])).toMatchObject({
      toolUseId: 't1',
    });
    // A result whose call is outside the window may answer a call of this very message: it proves nothing.
    expect(pendingToolUseIn([result('gone'), text, sameMessage('t1', { command: 'ls' })])).toBeUndefined();
    // Nor does the result of the message's own call.
    expect(
      pendingToolUseIn([sameMessage('t0', { file: 'x' }, 'Read'), result('t0'), sameMessage('t1', { command: 'ls' })]),
    ).toBeUndefined();
    // The window begins at the message's text: nothing is known of what came before it.
    expect(pendingToolUseIn([text, sameMessage('t1', { command: 'ls' })])).toBeUndefined();
  });

  test('meta and queue records inside the message do not move its start: a window cut among them is refused', () => {
    // A real transcript files ~12 harness records as user messages inside ONE assistant message's span.
    const inside = (id: string, name: string) => [meta(1), sameMessage(id, { file: 'x' }, name), result(id), meta(2)];
    const cut = [...inside('r0', 'Read'), ...inside('r1', 'Read'), sameMessage('t1', { command: 'ls' })];
    expect(pendingToolUseIn(cut)).toBeUndefined();
    expect(pendingToolUseIn([asked, ...cut])).toBeUndefined();
    expect(pendingToolUseIn(Array.from({ length: 12 }, (_, i) => meta(i)).concat(cut))).toBeUndefined();
    // The same message whole (an earlier message's call before it) is answered, metas and all.
    expect(pendingToolUseIn([...earlier, ...cut])).toMatchObject({ toolUseId: 't1' });
  });

  test('a user message between the blocks of the message does not move its start', () => {
    expect(
      pendingToolUseIn([sameMessage('t0', { file: 'x' }, 'Read'), asked, sameMessage('t1', { command: 'ls' })]),
    ).toBeUndefined();
  });
});

describe('only the model’s own events prove where its message starts', () => {
  const ls = call('t1', { command: 'ls' }, 'Bash', 'm-now');
  /** A user-role record that carries a message id (the reader keeps the id across roles). */
  const userWithId: TranscriptEvent = { kind: 'message', role: 'user', text: 'echo', messageId: 'm-other' };
  /** Synthetic assistant text: written by the harness, never by the model, yet filed as assistant with an id. */
  const synthetic: TranscriptEvent = {
    kind: 'message',
    role: 'assistant',
    text: 'No response requested.',
    inputSource: 'harness',
    messageId: 'm-synthetic',
  };

  test('a user-role record with a message id is no boundary: the window is refused', () => {
    expect(pendingToolUseIn([userWithId, ls])).toBeUndefined();
    expect(pendingToolUseIn([userWithId, call('t0', { file: 'x' }, 'Read', 'm-now'), ls])).toBeUndefined();
  });

  test('synthetic or harness-written assistant text with an id is no boundary: the window is refused', () => {
    expect(pendingToolUseIn([synthetic, ls])).toBeUndefined();
    expect(pendingToolUseIn([synthetic, userWithId, ls])).toBeUndefined();
  });

  test('a non-model call is not a boundary and a non-model newest call is not placed', () => {
    const userCall: TranscriptEvent = { ...call('u0', { file: 'x' }, 'Read', 'm-other'), role: 'user' };
    expect(pendingToolUseIn([userCall, ls])).toBeUndefined();
    expect(pendingToolUseIn([...earlier, { ...ls, role: 'user' }])).toBeUndefined();
  });

  test('a real model message before the call still closes the earlier stretch, with other records around it', () => {
    expect(pendingToolUseIn([userWithId, ...earlier, synthetic, ls])).toMatchObject({ toolUseId: 't1' });
  });
});

describe('a window the reader proved is the complete prefix of the transcript', () => {
  test('answers for the first message of a fresh transcript: the initial prompt and one pending call', () => {
    const events = [asked, call('t1', { command: 'git status' })];
    expect(pendingToolUseIn(events)).toBeUndefined();
    expect(pendingToolUseIn(events, { completePrefix: true })).toEqual({
      toolUseId: 't1',
      tool: 'Bash',
      input: { command: 'git status' },
    });
    expect(pendingToolUseIn([call('t1', { command: 'ls' })], { completePrefix: true })).toMatchObject({
      toolUseId: 't1',
    });
  });

  test('an unproved tail (no flag, or the flag false) stays refused', () => {
    const events = [asked, meta(1), call('t1', { command: 'ls' })];
    expect(pendingToolUseIn(events, {})).toBeUndefined();
    expect(pendingToolUseIn(events, { completePrefix: false })).toBeUndefined();
  });

  test('the proof does not lift the other rules: a call naming no message, another waiting call or a result still refuse', () => {
    const prefix = { completePrefix: true };
    expect(pendingToolUseIn([asked, call('t1', { command: 'ls' }, 'Bash', null)], prefix)).toBeUndefined();
    expect(
      pendingToolUseIn([asked, call('t0', { command: 'ls' }), call('t1', { command: 'ls' })], prefix),
    ).toBeUndefined();
    expect(pendingToolUseIn([asked, call('t1', { command: 'ls' }), result('t1')], prefix)).toBeUndefined();
  });
});

describe('the fake and the consumer views', () => {
  test('the fake answers from the events a test hands it', async () => {
    const fake = fakeConversation();
    expect(await fake.pendingToolUse?.(F1)).toBeUndefined();
    fake.setEvents(F1, [...earlier, call('t1', { command: 'ls' })]);
    expect(await fake.pendingToolUse?.(F1)).toEqual({ toolUseId: 't1', tool: 'Bash', input: { command: 'ls' } });
  });

  test('only the Warden’s view has pendingToolUse; every other consumer’s view has no such member', async () => {
    const core = fakeConversation();
    core.setEvents(F1, [...earlier, call('t1', { command: 'ls' })]);
    expect(await conversationFor(WARDEN_PLUGIN, core).pendingToolUse?.(F1)).toMatchObject({ toolUseId: 't1' });
    for (const other of ['board', 'usage', 'agenda', 'loops', 'warden-impostor', ''])
      expect('pendingToolUse' in conversationFor(other, core)).toBe(false);
  });

  test('a core without the member gives the Warden none either (the member is additive)', () => {
    const { pendingToolUse: _none, ...bare } = fakeConversation();
    expect('pendingToolUse' in conversationFor(WARDEN_PLUGIN, bare as never)).toBe(false);
  });
});
