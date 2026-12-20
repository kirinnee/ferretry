import { describe, expect, it } from 'bun:test';
import { FRESH_FRAMES, foldFrame } from '../../../tail/lib/frames.ts';
import { AT, checked, eventsOf, fixtureFrames, foldAll } from './support.ts';

const summary = (name: string) => eventsOf(name).map(event => [event.t, 'text' in event ? event.text : undefined]);

describe('agy frames folded into events', () => {
  it('merges the chunks of one message and says it ended with the prompt', () => {
    expect<unknown>(summary('plain-turn')).toEqual([
      ['prompt-sent', 'Reply with exactly: ok'],
      ['message', 'o'],
      ['message', 'ok'],
      ['message', 'ok'],
      ['prompt-ended', undefined],
    ]);
    const events = checked(eventsOf('plain-turn'));
    expect<unknown>(events.at(-2)).toMatchObject({ t: 'message', messageId: 'step-1', done: true });
    expect<unknown>(events.at(-1)).toMatchObject({
      t: 'prompt-ended',
      requestId: '3',
      stopReason: 'end_turn',
      usage: { inputTokens: 812, outputTokens: 2 },
    });
  });

  it('reads nothing from the handshake, titles, usage meters or thoughts', () => {
    const kinds = eventsOf('tool-turn').map(event => event.t);
    expect<unknown>(kinds).toEqual([
      'prompt-sent',
      'message',
      'message',
      'tool',
      'tool',
      'message',
      'message',
      'prompt-ended',
    ]);
    expect(eventsOf('tool-turn').some(event => JSON.stringify(event).includes('I should run ls'))).toBe(false);
  });

  it('ends a message when a tool starts, names the tool and bounds nothing it does not have to', () => {
    const [, working, done, call, result] = eventsOf('tool-turn');
    expect<unknown>([working, done]).toMatchObject([
      { t: 'message', messageId: 'step-1', text: 'Let me look.', done: false },
      { t: 'message', messageId: 'step-1', text: 'Let me look.', done: true },
    ]);
    expect<unknown>(call).toMatchObject({ t: 'tool', toolId: 'call-1', phase: 'call', name: 'ls', text: 'ls' });
    expect<unknown>(result).toMatchObject({ t: 'tool', toolId: 'call-1', phase: 'result', text: 'a.txt\nb.txt' });
    expect<unknown>(result).not.toHaveProperty('failed');
  });

  it('truncates a very long tool output', () => {
    const folded = foldAll([
      ...fixtureFrames('tool-turn').slice(0, 1),
      {
        dir: 'in',
        at: AT,
        message: {
          method: 'session/update',
          params: {
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'c',
              status: 'completed',
              rawOutput: 'x'.repeat(20_000),
            },
          },
        },
      },
    ]);
    const tool = folded.events.at(-1);
    expect(tool?.t === 'tool' && tool.text?.endsWith('…[truncated]')).toBe(true);
  });

  it('holds a permission request until our answer, and marks a failed tool', () => {
    expect<unknown>(checked(eventsOf('permission-turn')).map(event => event.t)).toEqual([
      'prompt-sent',
      'message',
      'message',
      'asked',
      'answered',
      'tool',
      'tool',
      'prompt-ended',
    ]);
    const [, , , asked, , , failed] = eventsOf('permission-turn');
    expect<unknown>(asked).toMatchObject({
      askId: '0',
      toolId: 'call-2',
      title: 'Create notes.md',
      options: ['allow_once', 'allow_always', 'reject_once'],
    });
    expect<unknown>(failed).toMatchObject({ phase: 'result', failed: true, text: '{"error":"disk full"}' });
  });

  it('answers whatever waited on a person when the turn ends, and drops the prompt it was waiting on', () => {
    const asked = foldAll(fixtureFrames('permission-turn').slice(0, 3));
    expect(asked.state.asks).toEqual(['0']);
    const over = foldAll([{ dir: 'in', at: AT, message: { id: 9, result: { stopReason: 'cancelled' } } }], asked.state);
    expect<unknown>(over.events.map(event => event.t)).toEqual(['answered', 'prompt-ended']);
    expect<unknown>([over.state.asks, over.state.prompts]).toEqual([[], []]);
  });

  it('gives a message with no id of its own a name, and carries chunks without ids onto it', () => {
    const events = eventsOf('cancelled-turn');
    expect<unknown>(
      events.map(event => [
        event.t,
        'messageId' in event ? event.messageId : undefined,
        'text' in event ? event.text : undefined,
      ]),
    ).toEqual([
      ['prompt-sent', undefined, 'Count to a million'],
      ['message', 'anonymous-1', '1, 2, '],
      ['message', 'anonymous-1', '1, 2, 3'],
      ['message', 'anonymous-1', '1, 2, 3'],
      ['prompt-ended', undefined, undefined],
    ]);
    expect<unknown>(events.at(-1)).toMatchObject({ stopReason: 'cancelled' });
  });

  it('starts a new message when the id changes, ending the one before', () => {
    const chunk = (messageId: string, text: string) => ({
      dir: 'in' as const,
      at: AT,
      message: {
        method: 'session/update',
        params: { update: { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } } },
      },
    });
    const events = foldAll([chunk('a', 'one'), chunk('b', 'two')]).events;
    expect<unknown>(
      events.map(event => ('messageId' in event ? [event.messageId, event.text, event.done] : [])),
    ).toEqual([
      ['a', 'one', false],
      ['a', 'one', true],
      ['b', 'two', false],
    ]);
  });

  it('turns an error reply or one it cannot read into a prompt ended as an error', () => {
    const sent = foldAll(fixtureFrames('plain-turn').slice(4, 5));
    for (const message of [
      { id: 3, error: { code: -1, message: 'boom' } },
      { id: 3, result: { nonsense: true } },
    ]) {
      const folded = foldAll([{ dir: 'in', at: AT, message }], sent.state);
      expect<unknown>(folded.events).toMatchObject([{ t: 'prompt-ended', requestId: '3', stopReason: 'error' }]);
      expect(folded.events[0]).not.toHaveProperty('usage');
    }
  });

  it('says nothing of frames it does not know, and never throws on odd ones', () => {
    const odd = [
      'text',
      null,
      { method: 'session/prompt', id: 1, params: { prompt: 'no' } },
      { method: 'session/update', params: {} },
      {
        method: 'session/update',
        params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'image' } } },
      },
      { method: 'session/update', params: { update: { sessionUpdate: 'tool_call', title: 'no id' } } },
      {
        method: 'session/update',
        params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'x', status: 'in_progress' } },
      },
      { method: 'session/request_permission', id: 4, params: {} },
      { method: 'session/request_permission', params: { toolCall: { toolCallId: 'x' }, options: [] } },
      { id: 99, result: { stopReason: 'end_turn' } },
    ];
    for (const dir of ['in', 'out'] as const) {
      for (const message of odd)
        expect(foldFrame(FRESH_FRAMES, { dir, message, at: AT })).toEqual({ state: FRESH_FRAMES, events: [] });
    }
    // Our reply to a request agy never made is nothing either.
    expect(foldFrame(FRESH_FRAMES, { dir: 'out', message: { id: 5, result: {} }, at: AT }).events).toEqual([]);
  });

  it('reads an unknown permission kind as a rejection and a prompt of several text blocks as one text', () => {
    const asked = foldFrame(FRESH_FRAMES, {
      dir: 'in',
      at: AT,
      message: {
        id: 6,
        method: 'session/request_permission',
        params: { toolCall: { toolCallId: 't' }, options: [{ kind: 'something_new' }] },
      },
    });
    expect<unknown>(asked.events).toMatchObject([{ t: 'asked', askId: '6', options: ['reject_once'] }]);
    expect(asked.events[0]).not.toHaveProperty('title');
    const sent = foldFrame(FRESH_FRAMES, {
      dir: 'out',
      at: AT,
      message: {
        id: 'p1',
        method: 'session/prompt',
        params: { prompt: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }] },
      },
    });
    expect<unknown>(sent.events).toMatchObject([{ t: 'prompt-sent', requestId: 'p1', text: 'a\nb' }]);
  });
});

describe('agy tool names', () => {
  const call = (id: string, title?: string) => ({
    dir: 'in' as const,
    at: AT,
    message: {
      method: 'session/update',
      params: { update: { sessionUpdate: 'tool_call', toolCallId: id, ...(title === undefined ? {} : { title }) } },
    },
  });
  const done = (id: string, title?: string) => ({
    dir: 'in' as const,
    at: AT,
    message: {
      method: 'session/update',
      params: {
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: id,
          status: 'completed',
          ...(title === undefined ? {} : { title }),
        },
      },
    },
  });

  it('names a result like its call, forgets the name once the result is in, and prefers a title the result brings', () => {
    const folded = foldAll([call('a', 'ls'), call('b', 'cat'), done('a'), done('b', 'cat -n')]);
    expect<unknown>(
      folded.events
        .filter(event => event.t === 'tool' && event.phase === 'result')
        .map(event => 'name' in event && event.name),
    ).toEqual(['ls', 'cat -n']);
    expect(folded.state.tools).toEqual([]);
    expect(foldAll([done('never-seen')]).events[0]).not.toHaveProperty('name');
    expect(foldAll([call('untitled')]).state.tools).toEqual([]);
  });

  it('remembers at most 64 running tools, the newest', () => {
    const folded = foldAll(Array.from({ length: 70 }, (_, index) => call(`t${index}`, `tool ${index}`)));
    expect(folded.state.tools).toHaveLength(64);
    expect(folded.state.tools[0]).toEqual(['t6', 'tool 6']);
  });
});
