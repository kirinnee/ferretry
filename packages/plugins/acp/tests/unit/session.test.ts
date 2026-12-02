import { describe, expect, test } from 'bun:test';
import type { SessionUpdate } from '../../contract/index.ts';
import { holdRequest } from '../../daemon/lib/permission.ts';
import {
  FRESH_VIEW,
  lookOf,
  observationOf,
  payload,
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

describe('the session fold', () => {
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
    expect((call as { input: string }).input.endsWith('…[truncated]')).toBe(true);
    expect((update as { output: string }).output.length).toBeLessThan(16 * 1024 + 20);
    expect(payload(undefined)).toBeUndefined();
  });
});

describe('what a look and an observation say', () => {
  const mask = (text: string) => text.replaceAll('SECRET', '***');
  const held = holdRequest(
    7,
    {
      sessionId: 's',
      toolCall: { toolCallId: 't', title: 'Run SECRET', kind: 'execute', rawInput: { cmd: 'SECRET' } },
      options: [{ optionId: 'o', name: 'Allow once', kind: 'allow_once' }],
    },
    'fake-acp',
    mask,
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
