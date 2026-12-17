import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { RunningFerrets } from '../../daemon/adapters/running-ferrets.ts';
import { PromptAnnouncer, type PromptAnnouncerPort } from '../../daemon/lib/announcer.ts';

const port = (ids: string[], broken: Record<string, unknown> = {}) => {
  const told: { id: string; message: string }[] = [];
  const reach: PromptAnnouncerPort = {
    running: async () => ids,
    tell: async (id, message) => {
      if (id in broken) throw broken[id];
      told.push({ id, message });
    },
  };
  return { reach, told };
};

describe('the prompt announcer', () => {
  test('tells every running ferret the message built from the new prompt', async () => {
    const { reach, told } = port(['a', 'b']);
    const result = await new PromptAnnouncer(reach, prompt => `NEW: ${prompt}`).announce('Be brief.');
    expect(told).toEqual([
      { id: 'a', message: 'NEW: Be brief.' },
      { id: 'b', message: 'NEW: Be brief.' },
    ]);
    expect(result).toEqual({ told: 2, failed: [] });
  });

  test('a ferret that cannot be told is reported and never stops the rest', async () => {
    const { reach, told } = port(['a', 'b', 'c'], { a: new Error('down'), c: 'plain text' });
    const result = await new PromptAnnouncer(reach, prompt => prompt).announce('x');
    expect(told.map(entry => entry.id)).toEqual(['b']);
    expect(result).toEqual({
      told: 1,
      failed: [
        { ferretId: 'a', reason: 'down' },
        { ferretId: 'c', reason: 'plain text' },
      ],
    });
  });

  test('with no ferret running there is nobody to tell', async () => {
    expect(await new PromptAnnouncer(port([]).reach, prompt => prompt).announce('x')).toEqual({ told: 0, failed: [] });
  });
});

describe('the running ferrets, over Ferrets and Conversation', () => {
  test('lists the live ferrets only and sends a queued owner message', async () => {
    const ferrets = new FakeFerrets();
    ferrets.add({ id: ferretId('up'), state: 'working' });
    ferrets.add({ id: ferretId('down'), state: 'stopped' });
    const conversation = fakeConversation();
    const reach = new RunningFerrets(ferrets, conversation);
    expect(await reach.running()).toEqual(['up']);
    await reach.tell('up', 'hello');
    expect((await conversation.sends(ferretId('up'))).sends.map(entry => entry.message)).toEqual(['hello']);
  });

  test('a refused send is an error the announcer can report', async () => {
    const reach = new RunningFerrets(new FakeFerrets(), {
      send: async () => ({ ok: false, error: { code: 'not_found', message: 'no such ferret', status: 404 } }),
    } as never);
    await expect(reach.tell('x', 'hello')).rejects.toThrow('no such ferret');
  });
});
