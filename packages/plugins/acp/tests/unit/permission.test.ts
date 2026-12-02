import { describe, expect, test } from 'bun:test';
import type { PermissionParams } from '../../contract/index.ts';
import { allowOnce, choiceOf, holdRequest, outcomeOf } from '../../daemon/lib/permission.ts';

const params = (kinds: readonly string[]): PermissionParams =>
  ({
    sessionId: 's',
    toolCall: { toolCallId: 't', title: 'Run ls', kind: 'execute', rawInput: { cmd: 'ls' } },
    options: kinds.map((kind, index) => ({ optionId: `o${index}`, name: kind, kind })),
  }) as PermissionParams;
const held = (kinds: readonly string[]) => holdRequest(7, params(kinds), 'fake-acp', text => text);

describe('answering a held request', () => {
  test('a choice by number is the row the card showed; a number that is no row is invalid', () => {
    const request = held(['allow_once', 'reject_once']);
    expect(choiceOf(request, { kind: 'choice', number: 1 })).toMatchObject({ kind: 'option', optionId: 'o0' });
    expect(choiceOf(request, { kind: 'choice', number: 3 })).toBe('invalid_choice');
  });

  test('a deny is the refusal row; when the agent offered none, the cancel the runner added', () => {
    expect(choiceOf(held(['allow_once', 'reject_once']), { kind: 'deny' })).toMatchObject({ optionId: 'o1' });
    expect(choiceOf(held(['allow_once']), { kind: 'deny' })).toMatchObject({ kind: 'cancel' });
  });

  test('a request with no one-time row at all is refused and cancelled, never always-allowed', () => {
    const request = held(['allow_always', 'reject_always']);
    expect(request.choices.map(choice => choice.kind)).toEqual(['cancel', 'cancel']);
    expect(choiceOf(request, { kind: 'choice', number: 1 })).toMatchObject({ kind: 'cancel' });
  });

  test('the answer to the agent: the option chosen, or a cancel', () => {
    const request = held(['allow_once', 'reject_once']);
    expect(outcomeOf(request.choices[0] as never)).toEqual({ outcome: { outcome: 'selected', optionId: 'o0' } });
    expect(outcomeOf({ kind: 'cancel', label: 'Deny', mapped: 'deny' })).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  test('the launch mode that allows once takes the allow_once option, and none when it was not offered', () => {
    expect(allowOnce(params(['allow_always', 'allow_once']))).toBe('o1');
    expect(allowOnce(params(['allow_always', 'reject_once']))).toBeUndefined();
  });
});
