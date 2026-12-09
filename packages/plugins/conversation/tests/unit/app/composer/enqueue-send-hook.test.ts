import { describe, expect, test } from 'bun:test';
import { CONVERSATION_ENQUEUE_SEND_HOOK, CONVERSATION_PROVIDED_APP_HOOKS } from '../../../../contract/app-hooks.ts';
import { enqueueSendFor } from '../../../../app/composer/enqueue-send-hook.ts';

/** `conversation.enqueue-send` is declared and stubbed in V-0: the shape is agreed, every call refuses "not built". */
describe('conversation.enqueue-send', () => {
  test("its name is Conversation's own and the stub has the shape the contract narrows to", () => {
    expect(CONVERSATION_ENQUEUE_SEND_HOOK.startsWith('conversation.')).toBe(true);
    expect(CONVERSATION_PROVIDED_APP_HOOKS[CONVERSATION_ENQUEUE_SEND_HOOK](enqueueSendFor('daemon-a'))).toBe(true);
    expect(CONVERSATION_PROVIDED_APP_HOOKS[CONVERSATION_ENQUEUE_SEND_HOOK]({})).toBe(false);
  });

  test('every call is refused "not built" and queues nothing', async () => {
    const hook = enqueueSendFor('daemon-a');
    expect(await hook.enqueueSend('ferret-1', 'hello', 'phone-abc:0')).toEqual({ refused: 'not built' });
    expect(await hook.enqueueSend('ferret-1', 'hello', 'phone-abc:0')).toEqual({ refused: 'not built' });
  });
});
