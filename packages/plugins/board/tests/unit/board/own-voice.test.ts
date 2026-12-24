import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { ConversationMessages, reminderPrefix } from '../../../daemon/adapters/messages.ts';
import { ScheduledFerrets } from '../../../daemon/adapters/scheduled-ferrets.ts';

/**
 * The Board speaks as the Board: its words are the daemon's own (never the owner's), a stopped ferret is never started by
 * sending to it, and nothing it owes a stopped ferret vanishes in silence.
 */

const F1 = ferretId('f1');

const world = (state: 'working' | 'stopped' = 'working') => {
  const warnings: string[] = [];
  const notes: { task: string; text: string; key: string }[] = [];
  const conversation = fakeConversation();
  conversation.setTurn(F1, 'turn-1');
  const ferrets = new FakeFerrets();
  ferrets.add({ id: F1, state });
  const messages = new ConversationMessages(
    () => conversation,
    ferrets,
    { leadOf: async () => undefined } as never,
    { warn: message => warnings.push(message) },
    {
      resume: async (ferret, message) => await new ScheduledFerrets(ferrets).resume(ferret, message),
      note: async (task, text, key) => void notes.push({ task, text, key }),
    },
  );
  return { conversation, ferrets, messages, warnings, notes };
};

describe('the Board is not the owner', () => {
  test('an alert to a running ferret is the daemon’s own words, never a person’s', async () => {
    const { conversation, messages } = world();

    await messages.send('f1', 'CI is red on &F7', 'board-alert-1', { task: 'F7', start: true });

    expect((await conversation.sendRecord(F1, 'board-alert-1'))?.senderKind).toBe('daemon');
  });

  test('a reminder is the daemon’s own words too, and a waiting one sent as the owner before the update is still found and replaced', async () => {
    const { conversation, messages } = world();
    await conversation.send(F1, { kind: 'owner' }, { message: 'idle 1h', sendId: `${reminderPrefix('F7')}old` });

    await messages.remind('f1', 'idle 2h', 'F7', 'new');
    const waiting = (await conversation.queue(F1)).messages.filter(entry => entry.state === 'queued');

    expect(waiting.map(entry => entry.text)).toEqual(['idle 2h']);

    await messages.withdraw('f1', 'F7');
    await messages.remind('f1', 'idle 3h', 'F7', 'newer');
    const again = (await conversation.queue(F1)).messages.filter(entry => entry.state === 'queued');
    expect(again.map(entry => entry.text)).toEqual(['idle 3h']);
    expect((await conversation.sendRecord(F1, again[0]?.id ?? ''))?.senderKind).toBe('daemon');
  });
});

describe('a message to a stopped ferret never starts it by itself', () => {
  test('words that hand work over start an ENDED ferret again, in the Board’s own name, and write no note', async () => {
    const { conversation, ferrets, messages, notes } = world('stopped');

    await messages.send('f1', 'CI is red on &F7', 'board-alert-1', { task: 'F7', start: true });

    expect(ferrets.resumes).toEqual([{ ferret: F1, message: 'CI is red on &F7' }]);
    expect(notes).toEqual([]);
    expect((await conversation.queue(F1)).messages).toEqual([]);
  });

  test('a start Ferrets refuses (the owner or the Warden stopped it) is written once on its task instead, and nothing is typed', async () => {
    const { conversation, ferrets, messages, notes } = world('stopped');
    ferrets.resume = async () =>
      ({ ok: false, error: { code: 'refused', reason: 'you stopped it: only you start it' } }) as never;

    await messages.send('f1', 'CI is red on &F7', 'board-alert-1', { task: 'F7', start: true });

    expect(notes).toHaveLength(1);
    expect(notes[0]?.task).toBe('F7');
    expect(notes[0]?.key).toBe('board-alert-1');
    expect(notes[0]?.text).toContain('CI is red on &F7');
    expect(notes[0]?.text).toContain('you stopped it');
    expect((await conversation.queue(F1)).messages).toEqual([]);
  });

  test('a mere word is a note on its task and never a start', async () => {
    const { ferrets, messages, notes } = world('stopped');

    await messages.send('f1', 'F7 is still in New', 'board-still-new-F7', { task: 'F7', start: false });

    expect(ferrets.resumes).toEqual([]);
    expect(notes.map(note => note.task)).toEqual(['F7']);
  });

  test('a reminder, or a check about no task, is dropped and SAID in the log: nothing is started, nothing is lost in silence', async () => {
    const { conversation, ferrets, messages, notes, warnings } = world('stopped');

    await messages.send('f1', 'you worked without a card', 'board-check-1');
    await messages.remind('f1', '&F7 is idle', 'F7', 'a');

    expect(ferrets.resumes).toEqual([]);
    expect(notes).toEqual([]);
    expect((await conversation.queue(F1)).messages).toEqual([]);
    expect(warnings.filter(line => line.includes('dropped'))).toHaveLength(1);
  });
});
