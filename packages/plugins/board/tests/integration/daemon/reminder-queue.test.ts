import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { ConversationMessages, reminderPrefix } from '../../../daemon/adapters/messages.ts';

/**
 * A task's reminder has ONE key per recipient (`board-reminder:<task>:`): a new one replaces the one still waiting, a
 * merged task's is taken back, and nothing that is not a waiting reminder of that task is ever touched.
 */

const F1 = ferretId('f1');
const BUSY = 'turn-1';

const world = () => {
  const warnings: string[] = [];
  const conversation = fakeConversation();
  conversation.setTurn(F1, BUSY);
  const ferrets = new FakeFerrets();
  ferrets.add({ id: F1 });
  const messages = new ConversationMessages(() => conversation, ferrets, { leadOf: async () => undefined } as never, {
    warn: message => warnings.push(message),
  });
  const waiting = async () => (await conversation.queue(F1)).messages.filter(entry => entry.state === 'queued');
  return { conversation, messages, warnings, waiting };
};

describe('a task reminder is one key per recipient', () => {
  test('30 reminder cycles on a stuck ferret leave at most one held, with the newest words', async () => {
    const { messages, waiting } = world();

    for (let cycle = 1; cycle <= 30; cycle++) await messages.remind('f1', `&F7 idle ${cycle}h`, 'F7', `m${cycle}`);

    const held = await waiting();
    expect(held.map(entry => entry.text)).toEqual(['&F7 idle 30h']);
    expect(held[0]?.id.startsWith(reminderPrefix('F7'))).toBe(true);
  });

  test('a reminder about another task is its own message, and each keeps one', async () => {
    const { messages, waiting } = world();

    await messages.remind('f1', 'first F7', 'F7', 'a');
    await messages.remind('f1', 'first F8', 'F8', 'b');
    await messages.remind('f1', 'second F7', 'F7', 'c');

    expect((await waiting()).map(entry => entry.text)).toEqual(['second F7', 'first F8']);
  });

  test('a message that is not a reminder of the task is never replaced, edited or cancelled', async () => {
    const { conversation, messages, waiting } = world();
    await conversation.send(F1, { kind: 'owner' }, { message: 'from the owner', sendId: 'owner-1' });
    await conversation.send(F1, { kind: 'owner' }, { message: 'an alert', sendId: 'board-alert-x' });
    await conversation.send(F1, { kind: 'owner' }, { message: 'other task', sendId: `${reminderPrefix('F70')}x` });
    await messages.remind('f1', 'reminder 1', 'F7', 'a');
    await messages.remind('f1', 'reminder 2', 'F7', 'b');
    await messages.withdraw('f1', 'F7');

    expect((await waiting()).map(entry => entry.text)).toEqual(['from the owner', 'an alert', 'other task']);
  });

  test('a reminder already delivered is never edited or cancelled; the new one goes behind it', async () => {
    const { conversation, messages } = world();
    const real = conversation.queue;
    const edits: string[] = [];
    const cancels: string[] = [];
    const delivered = {
      ...(await real(F1)),
      messages: [
        {
          v: 1 as const,
          id: `${reminderPrefix('F7')}old`,
          sender: 'daemon' as const,
          text: 'old reminder',
          attachmentIds: [],
          enqueuedAt: '2026-11-07T09:00:00.000Z' as never,
          state: 'delivered' as const,
          stateAt: '2026-11-07T09:00:00.000Z' as never,
          revision: 1,
        },
      ],
    };
    conversation.queue = async () => delivered;
    conversation.editQueued = async id => {
      edits.push(String(id));
      throw new Error('must not edit');
    };
    conversation.cancelQueued = async id => {
      cancels.push(String(id));
      throw new Error('must not cancel');
    };

    await messages.remind('f1', 'new reminder', 'F7', 'n');
    await messages.withdraw('f1', 'F7');

    expect(edits).toEqual([]);
    expect(cancels).toEqual([]);
    expect((await conversation.sends(F1)).sends.map(record => record.message)).toEqual(['new reminder']);
  });

  test('withdraw takes back the waiting reminder of that task only', async () => {
    const { messages, waiting } = world();
    await messages.remind('f1', 'F7 text', 'F7', 'a');
    await messages.remind('f1', 'F8 text', 'F8', 'b');

    await messages.withdraw('f1', 'F7');

    expect((await waiting()).map(entry => entry.text)).toEqual(['F8 text']);
  });

  test('the same words again change nothing', async () => {
    const { conversation, messages, waiting } = world();
    await messages.remind('f1', 'same', 'F7', 'a');
    const edited: string[] = [];
    const edit = conversation.editQueued;
    conversation.editQueued = async (...args) => {
      edited.push(args[1]);
      return await edit(...args);
    };

    await messages.remind('f1', 'same', 'F7', 'b');

    expect(edited).toEqual([]);
    expect((await waiting()).map(entry => entry.text)).toEqual(['same']);
  });

  describe('the old reminder is delivered between the read and the edit: a missed reminder, never a second one', () => {
    // The read saw the old reminder waiting; by the edit the queue has delivered it (the real queue refuses `not_waiting`
    // while it is typed or delivered, `not_found` once it left the queue).
    const raced = (code: 'not_waiting' | 'not_found') => {
      const w = world();
      const edits: string[] = [];
      return {
        ...w,
        edits,
        arm: async () => {
          await w.messages.remind('f1', 'old words', 'F7', 'a');
          w.conversation.editQueued = async (_ferret, id) => {
            edits.push(id);
            return { ok: false, error: { code, message: 'delivered meanwhile' } } as never;
          };
        },
      };
    };

    for (const code of ['not_waiting', 'not_found'] as const) {
      test(`an edit refused as ${code} queues nothing new and says nothing`, async () => {
        const { conversation, messages, warnings, edits, arm } = raced(code);
        await arm();

        await messages.remind('f1', 'new words', 'F7', 'b');

        expect(edits).toHaveLength(1);
        expect((await conversation.sends(F1)).sends.map(record => record.message)).toEqual(['old words']);
        expect(warnings).toEqual([]);
      });
    }

    test('an edit refused for any other reason queues nothing new either, and says so', async () => {
      const { conversation, messages, warnings, arm } = raced('not_found');
      await arm();
      conversation.editQueued = async () => ({ ok: false, error: { code: 'unavailable', message: 'busy' } }) as never;

      await messages.remind('f1', 'new words', 'F7', 'b');

      expect((await conversation.sends(F1)).sends.map(record => record.message)).toEqual(['old words']);
      expect(warnings.some(line => line.includes('not edited: busy'))).toBe(true);
    });

    test('the next reminder after the old one was delivered is an ordinary new message', async () => {
      const { conversation, messages, arm } = raced('not_waiting');
      await arm();
      await messages.remind('f1', 'lost to the race', 'F7', 'b');
      // The queue now shows no waiting reminder (it was delivered): the next sweep's reminder goes behind it.
      conversation.queue = async () => ({ messages: [] });

      await messages.remind('f1', 'next sweep', 'F7', 'c');

      expect((await conversation.sends(F1)).sends.map(record => record.message)).toEqual(['old words', 'next sweep']);
    });
  });

  test('a reminder that cannot be queued, or a queue that cannot be read, is said and never thrown from remind', async () => {
    const { conversation, messages, warnings } = world();
    conversation.send = async () => ({ ok: false, error: { code: 'refused', message: 'no' } }) as never;
    await messages.remind('f1', 'x', 'F7', 'a');
    conversation.queue = async () => {
      throw new Error('unreadable');
    };
    await messages.remind('f1', 'x', 'F7', 'b');

    expect(warnings.some(line => line.includes('refused: no'))).toBe(true);
    expect(warnings.some(line => line.includes('not sent: unreadable'))).toBe(true);
  });

  test('withdraw tells the caller when the queue cannot be read or a cancel fails, and not when the message is gone', async () => {
    const { conversation, messages } = world();
    await messages.remind('f1', 'x', 'F7', 'a');
    conversation.cancelQueued = async () => ({ ok: false, error: { code: 'not_waiting', message: 'gone' } });
    await messages.withdraw('f1', 'F7');

    conversation.cancelQueued = async () => ({ ok: false, error: { code: 'unavailable', message: 'busy' } });
    await expect(messages.withdraw('f1', 'F7')).rejects.toThrow('busy');
    conversation.queue = async () => {
      throw new Error('unreadable');
    };
    await expect(messages.withdraw('f1', 'F7')).rejects.toThrow('unreadable');
  });

  test('with Conversation off a reminder is held with a warning and a withdraw is nothing', async () => {
    const warnings: string[] = [];
    const messages = new ConversationMessages(
      () => undefined,
      new FakeFerrets(),
      { leadOf: async () => undefined } as never,
      {
        warn: message => warnings.push(message),
      },
    );

    await messages.remind('f1', 'x', 'F7', 'a');
    await messages.withdraw('f1', 'F7');

    expect(warnings).toHaveLength(1);
  });

  test('the send id keeps the task prefix whatever the fresh part holds', async () => {
    const { messages, waiting } = world();
    await messages.remind('f1', 'x', 'F7', 'a b/c*'.repeat(40));

    const [only] = await waiting();
    expect(only?.id.startsWith(reminderPrefix('F7'))).toBe(true);
    expect(only?.id.length).toBeLessThanOrEqual(128);
  });
});
