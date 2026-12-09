import { afterEach, describe, expect, test } from 'bun:test';
import { WithAppHooks, WithViewPlace } from '@ferretry/app/testing';
import { CONVERSATION_ENQUEUE_SEND_HOOK } from '@ferretry/plugin-conversation/contract';
import { type EnqueueSend, sendSpoken, useEnqueueSend } from '../../../app/lib/voice-mode/phone-send.ts';
import { type Mounted, mount } from '../../support/app/dom.ts';

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const place = { daemon: 'desk', machine: 'Desk' } as never;

/** Draws what `useEnqueueSend` hands back, so a suite reads it through the real hook. */
const seen: { current: EnqueueSend | undefined } = { current: undefined };
function Probe() {
  seen.current = useEnqueueSend();
  return null;
}
const draw = async (provided: Record<string, unknown>): Promise<void> => {
  mounted = await mount(
    <WithAppHooks provided={provided}>
      <WithViewPlace place={place}>
        <Probe />
      </WithViewPlace>
    </WithAppHooks>,
  );
};

describe('the phone reads the outbox from Conversation’s app hook', () => {
  test('a provider with the hook’s shape gives the outbox, and that is the function the phone sends through', async () => {
    const enqueueSend: EnqueueSend = async () => ({ queued: true }) as never;
    await draw({ [CONVERSATION_ENQUEUE_SEND_HOOK]: { enqueueSend } });
    expect(seen.current).toBe(enqueueSend);
  });

  test('no provider, or a provider of another shape, is no outbox', async () => {
    await draw({});
    expect(seen.current).toBeUndefined();
    await mounted?.unmount();
    await draw({ [CONVERSATION_ENQUEUE_SEND_HOOK]: { enqueueSend: 'not a function' } });
    expect(seen.current).toBeUndefined();
  });
});

describe('a spoken turn handed to the outbox', () => {
  test('goes under the "(voice) " prefix and the turn’s own send id', async () => {
    const calls: unknown[][] = [];
    const enqueue: EnqueueSend = async (...args) => {
      calls.push(args);
      return { queued: true } as never;
    };
    expect(await sendSpoken(enqueue, 'ferret-1', 'check the build', 'phone-k:1')).toEqual({ ok: true });
    expect(calls).toEqual([['ferret-1', '(voice) check the build', 'phone-k:1']]);
  });

  test('an outbox that cannot keep the message (it throws) is a sentence for the panel, not a crash', async () => {
    const enqueue: EnqueueSend = async () => {
      throw new Error('storage full');
    };
    expect(await sendSpoken(enqueue, 'ferret-1', 'check the build', 'phone-k:1')).toEqual({
      ok: false,
      sentence: 'This device could not keep that message.',
    });
  });
});
