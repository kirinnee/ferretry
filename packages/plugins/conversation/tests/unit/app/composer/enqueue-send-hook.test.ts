import { describe, expect, test } from 'bun:test';
import { CONVERSATION_ENQUEUE_SEND_HOOK, CONVERSATION_PROVIDED_APP_HOOKS } from '../../../../contract/app-hooks.ts';
import { enqueueSendFor } from '../../../../app/composer/enqueue-send-hook.ts';
import {
  MemoryOutboxBackend,
  type OutboxBackend,
  type OutboxSender,
  SendOutbox,
} from '../../../../app/composer/send-outbox.ts';

/** What the session client throws for a request that never left this browser. */
const notSent = (): Error => Object.assign(new Error('no carrier'), { name: 'RelayRequestNotSentError' });

/** A machine that can be switched off or made to refuse, with the idempotency ledger a real one keeps by request id. */
const machine = () => {
  const state = { up: true, refuse: undefined as { status: number; message: string } | undefined };
  const delivered: { ferretId: string; message: string; requestId: string }[] = [];
  const ledger = new Set<string>();
  const sender: OutboxSender = {
    send: async (ferretId, input, requestId) => {
      if (!state.up) throw notSent();
      if (state.refuse !== undefined)
        throw Object.assign(new Error(state.refuse.message), { status: state.refuse.status });
      if (!ledger.has(requestId)) {
        ledger.add(requestId);
        delivered.push({ ferretId, message: input.message, requestId });
      }
      return { disposition: 'queued' };
    },
    upload: async () => 'att',
  };
  return { state, delivered, sender };
};

const outboxOver = (backend: OutboxBackend, host: ReturnType<typeof machine>): SendOutbox => {
  let n = 0;
  return new SendOutbox({
    backend,
    mintId: () => `minted-${++n}`,
    resolve: async () => host.sender,
    setTimer: () => undefined,
    clearTimer: () => undefined,
  });
};

describe('conversation.enqueue-send', () => {
  test("its name is Conversation's own and the hook has the shape the contract narrows to", () => {
    expect(CONVERSATION_ENQUEUE_SEND_HOOK.startsWith('conversation.')).toBe(true);
    expect(CONVERSATION_PROVIDED_APP_HOOKS[CONVERSATION_ENQUEUE_SEND_HOOK](enqueueSendFor('daemon-a'))).toBe(true);
    expect(CONVERSATION_PROVIDED_APP_HOOKS[CONVERSATION_ENQUEUE_SEND_HOOK]({})).toBe(false);
  });

  test('the message goes out under the CALLER’s id (the daemon’s idempotency key), through the outbox the composer uses', async () => {
    const host = machine();
    const hook = enqueueSendFor('d1', outboxOver(new MemoryOutboxBackend(), host));
    expect(await hook.enqueueSend('ferret-1', '(voice) hello', 'phone-abc:1')).toEqual({ queued: true });
    expect(host.delivered).toEqual([{ ferretId: 'ferret-1', message: '(voice) hello', requestId: 'phone-abc:1' }]);
  });

  test('the same id twice is ONE message: a retry, or a double call, never doubles it', async () => {
    const host = machine();
    const outbox = outboxOver(new MemoryOutboxBackend(), host);
    const hook = enqueueSendFor('d1', outbox);
    host.state.up = false;
    expect(await hook.enqueueSend('ferret-1', '(voice) once', 'phone-abc:1')).toEqual({ queued: true });
    expect(await hook.enqueueSend('ferret-1', '(voice) once', 'phone-abc:1')).toEqual({ queued: true });
    expect(outbox.snapshot()).toHaveLength(1);
    host.state.up = true;
    await outbox.drainAll();
    expect(host.delivered.map(each => each.requestId)).toEqual(['phone-abc:1']);
  });

  test('reload mid phone-send: the page reloads with the message in the outbox and asks again — still ONE message', async () => {
    const backend = new MemoryOutboxBackend();
    const host = machine();
    host.state.up = false;
    expect(
      await enqueueSendFor('d1', outboxOver(backend, host)).enqueueSend('ferret-1', '(voice) once', 'phone-abc:1'),
    ).toEqual({
      queued: true,
    });
    // The page is gone. A fresh page loads the same storage, the loop asks again with its own id, the machine is back.
    host.state.up = true;
    const reloaded = outboxOver(backend, host);
    expect(await enqueueSendFor('d1', reloaded).enqueueSend('ferret-1', '(voice) once', 'phone-abc:1')).toEqual({
      queued: true,
    });
    await reloaded.load();
    await reloaded.drainAll();
    expect(host.delivered.map(each => each.requestId)).toEqual(['phone-abc:1']);
    expect(await backend.all()).toEqual([]);
  });

  test('a machine that says no (no fleet.use) is refused like a typed send: a sentence, nothing left queued', async () => {
    const host = machine();
    host.state.refuse = { status: 403, message: 'This device may not use the agent fleet.' };
    const backend = new MemoryOutboxBackend();
    const outbox = outboxOver(backend, host);
    expect(await enqueueSendFor('d1', outbox).enqueueSend('ferret-1', '(voice) hi', 'phone-abc:1')).toEqual({
      refused: 'This device may not use the agent fleet.',
    });
    expect(outbox.snapshot()).toEqual([]);
    expect(await backend.all()).toEqual([]);
    expect(host.delivered).toEqual([]);
  });

  test('nothing to send, or an id the route would refuse, is refused before anything is queued', async () => {
    const host = machine();
    const outbox = outboxOver(new MemoryOutboxBackend(), host);
    const hook = enqueueSendFor('d1', outbox);
    expect('refused' in (await hook.enqueueSend('ferret-1', '   ', 'phone-abc:1'))).toBe(true);
    expect('refused' in (await hook.enqueueSend('ferret-1', 'hi', ''))).toBe(true);
    expect('refused' in (await hook.enqueueSend('ferret-1', 'hi', 'x'.repeat(129)))).toBe(true);
    expect(outbox.snapshot()).toEqual([]);
  });
});
