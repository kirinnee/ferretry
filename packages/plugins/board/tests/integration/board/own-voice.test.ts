import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { ConversationMessages, reminderPrefix } from '../../../daemon/adapters/messages.ts';
import { ScheduledFerrets } from '../../../daemon/adapters/scheduled-ferrets.ts';
import { ownersStop, startRefusal } from '../../../daemon/adapters/may-start.ts';

/**
 * The Board speaks as the Board: its words are the daemon's own (never the owner's), a stopped ferret is never started by
 * sending to it, and nothing it owes a stopped ferret vanishes in silence.
 */

const F1 = ferretId('f1');

const world = (
  state: 'working' | 'stopped' = 'working',
  options: { lead?: string; note?: (task: string, text: string, key: string) => Promise<void> } = {},
) => {
  const warnings: string[] = [];
  const notes: { task: string; text: string; key: string }[] = [];
  const conversation = fakeConversation();
  conversation.setTurn(F1, 'turn-1');
  const ferrets = new FakeFerrets();
  // A stopped ferret ended by itself (its agent crashed) unless a row says somebody stopped it.
  ferrets.add({
    id: F1,
    state,
    ...(state === 'stopped' ? { cause: { kind: 'agent_crashed', exitCode: 1 } } : {}),
  } as never);
  const messages = new ConversationMessages(
    () => conversation,
    ferrets,
    { leadOf: async () => options.lead } as never,
    { warn: message => warnings.push(message) },
    {
      refusal: async ferret => await startRefusal(ferrets, ferret),
      resume: async ferret => await new ScheduledFerrets(ferrets).resume(ferret),
      note: options.note ?? (async (task, text, key) => void notes.push({ task, text, key })),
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

  test('words for a helper go to its lead, and to this very ferret when who hears them was chosen before', async () => {
    const { conversation, ferrets, messages } = world('working', { lead: 'f2' });
    const F2 = ferretId('f2');
    ferrets.add({ id: F2, state: 'stopped', cause: { kind: 'stopped' } } as never);
    await messages.send('f1', 'it is yours', 'board-road-1', { task: 'F7', start: true, exactly: true });
    expect((await conversation.sends(F1)).sends.map(sent => sent.message)).toEqual(['it is yours']);
    expect([await messages.deaf('f1', true), await messages.deaf('f1')]).toEqual([undefined, 'f2']);
    expect(await messages.send('f1', 'its helper is done', 'board-1', { task: 'F7', start: false })).toBe('stopped');
    expect((await conversation.sends(F1)).sends).toHaveLength(1);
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
  test('words that hand work over start an ENDED ferret again WITHOUT words, then reach it as the Board: one start, no note, sender Board', async () => {
    const { conversation, ferrets, messages, notes } = world('stopped');

    await messages.send('f1', 'CI is red on &F7', 'board-alert-1', { task: 'F7', start: true });

    expect(ferrets.resumes).toEqual([{ ferret: F1 }]);
    expect(notes).toEqual([]);
    expect((await conversation.sendRecord(F1, 'board-alert-1'))?.senderKind).toBe('daemon');
  });

  test('a start that worked but whose words are refused is ONE start and one note under the same key, and no second start', async () => {
    const { conversation, ferrets, messages, notes } = world('stopped');
    conversation.send = async () =>
      ({ ok: false, error: { code: 'send_refused', message: 'the pane is gone' } }) as never;

    await messages.send('f1', 'CI is red on &F7', 'board-alert-1', { task: 'F7', start: true });

    expect(ferrets.resumes).toHaveLength(1);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.key).toBe('board-alert-1');
    expect(notes[0]?.text).toContain('the pane is gone');
    expect(notes[0]?.text).toContain('CI is red on &F7');
  });

  test('the same words twice for a ferret that ended again (done, woken, done): ONE start, then one note, never a circle', async () => {
    const { ferrets, messages, notes } = world('stopped');

    await messages.send('f1', 'F7 is still in Triage', 'still-new-F7-triage', { task: 'F7', start: true });
    expect(ferrets.resumes).toEqual([{ ferret: F1 }]);
    // It ended again (its second done), the stage of the task has not moved: the same words, the same key.
    ferrets.add({ id: F1, state: 'stopped', cause: { kind: 'agent_crashed', exitCode: 1 } } as never);
    await messages.send('f1', 'F7 is still in Triage', 'still-new-F7-triage', { task: 'F7', start: true });

    expect(ferrets.resumes).toHaveLength(1);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.text).toContain('not started for them again');
    expect(notes[0]?.key).toBe('still-new-F7-triage');
  });

  test('a ferret that Loops (a round) or Usage (a money limit) stopped is never started by the Board, whatever the alert: a note; the Board\u2019s own tidying is as before', async () => {
    for (const id of ['loops', 'usage'] as const) {
      const { ferrets, messages, notes } = world('stopped');
      ferrets.setCauses(F1, {
        kind: 'read',
        causes: [{ at: '2026-12-24T10:00:00.000Z', act: 'stop', actor: { kind: 'plugin', id }, bootId: 'b' }],
      } as never);

      await messages.send('f1', 'CI is red on &F7', 'board-alert-1', { task: 'F7', start: true });

      expect(ferrets.resumes).toEqual([]);
      expect(notes).toHaveLength(1);
      expect(notes[0]?.text).toContain('stopped by its limit or its round; not started again');
    }
    const { ferrets, messages, notes } = world('stopped');
    ferrets.setCauses(F1, {
      kind: 'read',
      causes: [{ at: '2026-12-24T10:00:00.000Z', act: 'stop', actor: { kind: 'plugin', id: 'board' }, bootId: 'b' }],
    } as never);
    await messages.send('f1', 'CI is red on &F7', 'board-alert-1', { task: 'F7', start: true });
    expect(ferrets.resumes).toEqual([{ ferret: F1 }]);
    expect(notes).toEqual([]);
  });

  test('a turn check for a helper, its lead stopped by the owner (the rehearsal of 24 Dec): nothing is sent, the lead is not started, the drop is said in the log', async () => {
    const { conversation, ferrets, messages, notes, warnings } = world('stopped');
    ferrets.setCauses(F1, {
      kind: 'read',
      causes: [{ at: '2026-12-24T10:00:00.000Z', act: 'stop', actor: { kind: 'owner' }, bootId: 'b' }],
    } as never);

    // The turn check carries no task (it is about the helper's turn, not a task's words): the stopped path drops it.
    await messages.send('f1', 'You changed code in this turn, did you finish?', 'board-turn-check-helper');

    expect(ferrets.resumes).toEqual([]);
    expect(notes).toEqual([]);
    expect(await conversation.sendRecord(F1, 'board-turn-check-helper')).toBeUndefined();
    expect(warnings.filter(line => line.includes('dropped'))).toHaveLength(1);
  });

  test('a ferret the Warden or the owner stopped is never started again, whatever the alert: a note, and its cause record is untouched', async () => {
    for (const actor of [{ kind: 'warden' }, { kind: 'owner' }] as const) {
      const { ferrets, messages, notes } = world('stopped');
      ferrets.setCauses(F1, {
        kind: 'read',
        causes: [{ at: '2026-12-24T10:00:00.000Z', act: 'stop', actor, bootId: 'b' }],
      } as never);

      await messages.send('f1', 'CI is red on &F7', 'board-alert-1', { task: 'F7', start: true });

      expect(ferrets.resumes).toEqual([]);
      expect(notes).toHaveLength(1);
      expect(notes[0]?.text).toContain('stopped on purpose');
    }
  });

  test('who would not hear is known before anything is sent: a ferret nobody may start, never one that runs or is started for the words', async () => {
    expect(await world().messages.deaf('f1')).toBeUndefined();
    // It ended by itself: it is started for the words, so it hears them.
    expect(await world('stopped').messages.deaf('f1')).toBeUndefined();
    const held = world('stopped');
    expect(await ownersStop(held.ferrets, 'f1')).toBe(false);
    held.ferrets.setCauses(F1, {
      kind: 'read',
      causes: [{ at: '2026-12-25T10:00:00.000Z', act: 'stop', actor: { kind: 'owner' }, bootId: 'b' }],
    } as never);
    expect(await held.messages.deaf('f1')).toBe('f1');
    expect(await ownersStop(held.ferrets, 'f1')).toBe(true);
    expect(held.notes).toEqual([]);
  });

  test('a damaged or unreadable cause record starts nothing either; one that ended by itself (a crash) is started again', async () => {
    const crashed = { at: '2026-12-24T10:00:00.000Z', act: 'stop', actor: { kind: 'daemon' }, bootId: 'b' };
    for (const read of [{ kind: 'damaged', causes: [], unreadable: 1 }, { kind: 'unavailable' }] as const) {
      const { ferrets, messages, notes } = world('stopped');
      ferrets.setCauses(F1, read as never);
      await messages.send('f1', 'CI is red on &F7', 'board-alert-1', { task: 'F7', start: true });
      expect(ferrets.resumes).toEqual([]);
      expect(notes).toHaveLength(1);
    }
    const { ferrets, messages, notes } = world('stopped');
    ferrets.setCauses(F1, { kind: 'read', causes: [crashed] } as never);
    await messages.send('f1', 'CI is red on &F7', 'board-alert-1', { task: 'F7', start: true });
    expect(ferrets.resumes).toEqual([{ ferret: F1 }]);
    expect(notes).toEqual([]);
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

  test('two alerts for one ended ferret at the same moment: ONE start, and the second one is delivered, not lost and not a note', async () => {
    const { conversation, ferrets, messages, notes } = world('stopped');

    await Promise.all([
      messages.send('f1', 'CI is red on &F7', 'board-alert-1', { task: 'F7', start: true }),
      messages.send('f1', 'a conflict on &F8', 'board-alert-2', { task: 'F8', start: true }),
    ]);

    expect(ferrets.resumes).toEqual([{ ferret: F1 }]);
    expect(notes).toEqual([]);
    expect(await conversation.sendRecord(F1, 'board-alert-1')).toBeDefined();
    expect(await conversation.sendRecord(F1, 'board-alert-2')).toBeDefined();
    expect((await conversation.sendRecord(F1, 'board-alert-2'))?.senderKind).toBe('daemon');
  });

  test('a mere word is a note on its task and never a start', async () => {
    const { ferrets, messages, notes } = world('stopped');

    await messages.send('f1', 'F7: its start was refused', 'board-start-refused-F7', { task: 'F7', start: false });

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
    expect(warnings.filter(line => line.includes('dropped'))).toHaveLength(2);
  });
});

describe('the Board’s start refusal reads a ferret it cannot place as one it may not start', () => {
  test('a ferret nobody has a record of, and a name that is no ferret id, are never started', async () => {
    const ferrets = Object.assign(world('stopped').ferrets, { rosterComplete: async () => true });

    expect(await startRefusal(ferrets, 'nobody')).toContain('stopped on purpose');
    expect(await startRefusal(ferrets, 'not a ferret id!')).toContain('stopped on purpose');
    expect(await startRefusal(ferrets, 'f1')).toBeUndefined();
  });

  test('while not all ferrets are read yet, one that is not found is not called gone: it throws, nobody is started, and the task gets a note', async () => {
    const { ferrets, messages, notes } = world('stopped');
    Object.assign(ferrets, { rosterComplete: async () => false });

    await expect(startRefusal(ferrets, 'nobody')).rejects.toThrow('not all ferrets could be read yet');

    // Seen as stopped by the look before, and not found by the reading of who stopped it.
    const get = ferrets.get.bind(ferrets);
    let looks = 0;
    ferrets.get = async id => {
      looks += 1;
      return looks < 3 ? await get(id) : undefined;
    };
    await messages.send('f1', 'CI is red on &F7', 'board-alert-1', { task: 'F7', start: true });

    expect(looks).toBeGreaterThanOrEqual(3);
    expect(ferrets.resumes).toEqual([]);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.text).toContain('its cause cannot be read, so it was not started again');
  });
});

describe('what the Board says when its words cannot be sent', () => {
  test('a running ferret whose send is refused (not a stop) gets one warning that names the refusal; nothing is started and no note is written', async () => {
    const { conversation, ferrets, messages, notes, warnings } = world();
    conversation.send = async () =>
      ({ ok: false, error: { code: 'send_refused', message: 'the queue is full' } }) as never;

    await messages.send('f1', 'CI is red on &F7', 'board-alert-1', { task: 'F7', start: true });

    expect(warnings).toEqual(['a board message for f1 was refused: the queue is full']);
    expect(ferrets.resumes).toEqual([]);
    expect(notes).toEqual([]);
  });

  test('a ferret that stops between the look and the send (the send is refused) is handled as a stopped one: one note, never a start', async () => {
    const { conversation, ferrets, messages, notes } = world();
    conversation.send = async () => {
      // The owner stops it in that very moment, and the Mailbox refuses the Board's words.
      ferrets.add({ id: F1, state: 'stopped' } as never);
      ferrets.setCauses(F1, {
        kind: 'read',
        causes: [{ at: '2026-12-24T10:00:00.000Z', act: 'stop', actor: { kind: 'owner' }, bootId: 'b' }],
      } as never);
      return { ok: false, error: { code: 'ferret_stopped', message: 'it is stopped' } } as never;
    };

    await messages.send('f1', 'F7: its start was refused', 'board-start-refused-F7', { task: 'F7', start: false });

    expect(ferrets.resumes).toEqual([]);
    expect(notes.map(note => note.task)).toEqual(['F7']);
    expect(notes[0]?.text).toContain('F7: its start was refused');
  });

  test('a start that worked but whose words THROW is one start and one note that says why', async () => {
    const { conversation, ferrets, messages, notes } = world('stopped');
    conversation.send = async () => {
      throw new Error('the pane fell over');
    };

    await messages.send('f1', 'CI is red on &F7', 'board-alert-1', { task: 'F7', start: true });

    expect(ferrets.resumes).toHaveLength(1);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.text).toContain('the pane fell over');
  });

  test('a note the board cannot write is SAID in the log (the words are not lost in silence), and nothing is started', async () => {
    const { ferrets, messages, warnings } = world('stopped', {
      note: async () => {
        throw new Error('the task is gone');
      },
    });

    await messages.send('f1', 'F7: its start was refused', 'board-start-refused-F7', { task: 'F7', start: false });

    expect(ferrets.resumes).toEqual([]);
    expect(warnings).toEqual(['a board message for f1 could not be written on &F7: the task is gone']);
  });
});
