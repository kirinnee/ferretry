import { describe, expect, test } from 'bun:test';
import { type PermissionParams, PermissionParamsSchema } from '../../contract/index.ts';
import { allowOnce, choiceOf, holdRequest, outcomeOf } from '../../daemon/lib/permission.ts';

const params = (kinds: readonly string[]): PermissionParams =>
  ({
    sessionId: 's',
    toolCall: { toolCallId: 't', title: 'Run ls', kind: 'execute', rawInput: { cmd: 'ls' } },
    options: kinds.map((kind, index) => ({ optionId: `o${index}`, name: kind, kind })),
  }) as PermissionParams;
const held = (kinds: readonly string[]) => holdRequest(7, 'req-1', params(kinds), 'fake-acp', text => text, 'tool-key');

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

describe('the tool a held request is about', () => {
  test("it keeps the opaque id it was given for the tool call, not the agent's own", () => {
    const request = holdRequest(7, 'req-1', params(['allow_once']), 'fake-acp', text => text, 'opaque-9');
    expect(request.toolKey).toBe('opaque-9');
    expect(JSON.stringify(request)).not.toContain('"t"');
  });
});

describe('the kind of a request', () => {
  test('one with no word of its own is a tool use shown with its input, never `other`, which can only be denied at a terminal', () => {
    for (const kind of ['think', 'switch_mode', 'other', undefined]) {
      const asked = {
        ...params(['allow_once']),
        toolCall: { toolCallId: 't', title: 'Plan', kind, rawInput: { a: 1 } },
      };
      expect(
        holdRequest(7, 'req-1', asked as PermissionParams, 'fake-acp', text => text, 'tool-key').view,
      ).toMatchObject({
        action: 'use',
        what: '{"a":1}',
      });
    }
  });
});

describe('why Auto asks', () => {
  const WHY = 'It deletes many files at once.';
  const view = (toolCall: Record<string, unknown>) =>
    holdRequest(
      7,
      'req-1',
      { ...params(['allow_once', 'reject_once']), toolCall: { toolCallId: 't', ...toolCall } } as PermissionParams,
      'fake-acp',
      text => text,
      'tool-key',
      WHY,
    ).view as { detail?: string; action?: string };

  test('stands first beside the request, and where the harness speaks for a command', () => {
    expect(view({ title: 'Run', kind: 'execute', rawInput: 'rm -r x' }).detail).toBe(`\n\n${WHY}`);
    expect(view({ title: 'Run', kind: 'execute', rawInput: 'rm -r x', content: [{ type: 'terminal' }] }).detail).toBe(
      `\n\n${WHY} also sent: a terminal (not shown)`,
    );
    expect(view({ title: 'edit', kind: 'edit', rawInput: { path: 'a.ts' } }).detail).toBe(`${WHY} Tool: edit`);
    expect(view({ title: 'Plan', kind: 'other', rawInput: { a: 1 } }).detail).toBe(`${WHY} Tool: Plan`);
  });

  test('stands on a card that can only be denied', () => {
    const long = view({ title: 'Run', kind: 'execute', rawInput: 'x'.repeat(16_001) });
    expect(long).toMatchObject({ action: 'other', detail: WHY });
  });

  test('goes before anything the program sent is cut for it', () => {
    const mode = 'm'.repeat(70);
    const full = view({ title: 'e'.repeat(110), kind: 'edit', rawInput: { path: 'a.ts', one: mode, two: mode } });
    expect(full.detail).toStartWith('Tool: e');
    expect(full.detail).toContain(`two: ${mode}`);
  });
});

describe('the card id', () => {
  test('is the one the caller gave this request, never a digest of what the request says', () => {
    const first = holdRequest(7, 'req-a', params(['allow_once', 'reject_once']), 'fake-acp', text => text, 'tool-key');
    const same = holdRequest(7, 'req-b', params(['allow_once', 'reject_once']), 'fake-acp', text => text, 'tool-key');
    expect(first.requestId).toBe('req-a');
    expect(same.requestId).toBe('req-b');
    expect((first.view as { id: string }).id).toBe('req-a');
  });
});

describe('an offer whose option ids repeat', () => {
  const offer = (ids: readonly string[]) => ({
    sessionId: 's',
    toolCall: { toolCallId: 't' },
    options: ids.map((optionId, index) => ({
      optionId,
      name: `n${index}`,
      kind: index === 0 ? 'allow_once' : 'reject_once',
    })),
  });

  test('is refused, so a chosen id names exactly one one-time option', () => {
    expect(PermissionParamsSchema.safeParse(offer(['same', 'same'])).success).toBe(false);
    expect(PermissionParamsSchema.safeParse(offer(['a', 'b'])).success).toBe(true);
  });
});
