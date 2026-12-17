import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { conversationFor, pendingToolUseIn, type TranscriptEvent, WARDEN_PLUGIN } from '../../contract/index.ts';
import { fakeConversation } from '../../contract/testing/index.ts';

const F1 = 'f1' as FerretId;
const call = (id: string, input: unknown, name = 'Bash'): TranscriptEvent => ({
  kind: 'tool-call',
  role: 'assistant',
  call: { id, name, input: input as never },
});
const result = (callId: string): TranscriptEvent => ({
  kind: 'tool-result',
  role: 'tool',
  result: { callId, content: 'ok', isError: false },
});
const said: TranscriptEvent = { kind: 'message', role: 'assistant', text: 'hello' };

describe('the shell call a ferret waits on (pendingToolUseIn)', () => {
  test('is the newest call when it has no result: id, tool and command only', () => {
    expect(
      pendingToolUseIn([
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
    expect(pendingToolUseIn([call('t1', { command: 'ls' }), call('t2', { command: 'ls' })])).toBeUndefined();
    expect(pendingToolUseIn([call('t1', { command: 'ls' }), said, call('t2', { command: 'pwd' })])).toBeUndefined();
  });

  test('is none when the waiting shell call is not the newest call (the newest is a call that has no command)', () => {
    expect(pendingToolUseIn([call('t1', { command: 'ls' }), call('t2', { file: 'x' }, 'Read')])).toBeUndefined();
  });

  test('is none when the input is not an object with a string command', () => {
    for (const input of [undefined, null, 'ls', ['ls'], {}, { command: 3 }, { command: ['ls'] }])
      expect(pendingToolUseIn([call('t1', input)])).toBeUndefined();
  });

  test('a call of another tool waiting earlier does not hide the newest shell call', () => {
    expect(pendingToolUseIn([call('t0', { file: 'x' }, 'Read'), call('t1', { command: 'ls' })])).toMatchObject({
      toolUseId: 't1',
    });
  });
});

describe('the fake and the consumer views', () => {
  test('the fake answers from the events a test hands it', async () => {
    const fake = fakeConversation();
    expect(await fake.pendingToolUse?.(F1)).toBeUndefined();
    fake.setEvents(F1, [call('t1', { command: 'ls' })]);
    expect(await fake.pendingToolUse?.(F1)).toEqual({ toolUseId: 't1', tool: 'Bash', input: { command: 'ls' } });
  });

  test('only the Warden’s view has pendingToolUse; every other consumer’s view has no such member', async () => {
    const core = fakeConversation();
    core.setEvents(F1, [call('t1', { command: 'ls' })]);
    expect(await conversationFor(WARDEN_PLUGIN, core).pendingToolUse?.(F1)).toMatchObject({ toolUseId: 't1' });
    for (const other of ['board', 'usage', 'agenda', 'loops', 'warden-impostor', ''])
      expect('pendingToolUse' in conversationFor(other, core)).toBe(false);
  });

  test('a core without the member gives the Warden none either (the member is additive)', () => {
    const { pendingToolUse: _none, ...bare } = fakeConversation();
    expect('pendingToolUse' in conversationFor(WARDEN_PLUGIN, bare as never)).toBe(false);
  });
});
