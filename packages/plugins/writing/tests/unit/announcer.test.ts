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

/** A prompt in effect that a test moves by hand. */
const inEffect = (first: string) => {
  let text = first;
  return {
    read: () => text,
    set: (next: string) => {
      text = next;
    },
  };
};

describe('the prompt announcer', () => {
  test('tells every running ferret the notice once the prompt in effect has changed', async () => {
    const { reach, told } = port(['a', 'b']);
    const prompt = inEffect('One.');
    const announcer = new PromptAnnouncer(reach, prompt.read, 'NOTICE');
    prompt.set('Two.');
    expect(await announcer.announce()).toEqual({ told: 2, failed: [] });
    expect(told).toEqual([
      { id: 'a', message: 'NOTICE' },
      { id: 'b', message: 'NOTICE' },
    ]);
  });

  test('a prompt that is the one last told tells nobody: a repeat, a no-op rewrite and a held edit all look like this', async () => {
    const { reach, told } = port(['a']);
    const prompt = inEffect('One.');
    const announcer = new PromptAnnouncer(reach, prompt.read, 'NOTICE');
    // Nothing changed since the announcer started.
    expect(await announcer.announce()).toEqual({ told: 0, failed: [] });
    prompt.set('Two.');
    await announcer.announce();
    // The same prompt again, and again: still just the one message.
    await announcer.announce();
    await announcer.announce();
    expect(told).toHaveLength(1);
    // Back to the first words is a change from the LAST TOLD, so it is told.
    prompt.set('One.');
    await announcer.announce();
    expect(told).toHaveLength(2);
  });

  test('a ferret that cannot be told is reported and never stops the rest', async () => {
    const { reach, told } = port(['a', 'b', 'c'], { a: new Error('down'), c: 'plain text' });
    const prompt = inEffect('x');
    const announcer = new PromptAnnouncer(reach, prompt.read, 'N');
    prompt.set('y');
    const result = await announcer.announce();
    expect(told.map(entry => entry.id)).toEqual(['b']);
    expect(result).toEqual({
      told: 1,
      failed: [
        { ferretId: 'a', reason: 'down' },
        { ferretId: 'c', reason: 'plain text' },
      ],
    });
  });

  test('with no ferret running there is nobody to tell, and the change counts as told', async () => {
    const { reach } = port([]);
    const prompt = inEffect('x');
    const announcer = new PromptAnnouncer(reach, prompt.read, 'N');
    prompt.set('y');
    expect(await announcer.announce()).toEqual({ told: 0, failed: [] });
  });

  test('a roster that cannot be read is reported, and the same change is tried again next time', async () => {
    const told: string[] = [];
    let failure: unknown = new Error('ferrets down');
    const prompt = inEffect('x');
    const announcer = new PromptAnnouncer(
      {
        running: async () => {
          if (failure !== undefined) throw failure;
          return ['a'];
        },
        tell: async id => {
          told.push(id);
        },
      },
      prompt.read,
      'N',
    );
    prompt.set('y');
    expect(await announcer.announce()).toEqual({ told: 0, failed: [{ ferretId: '*', reason: 'ferrets down' }] });
    failure = 'plain';
    expect((await announcer.announce()).failed).toEqual([{ ferretId: '*', reason: 'plain' }]);
    failure = undefined;
    expect(await announcer.announce()).toEqual({ told: 1, failed: [] });
    expect(told).toEqual(['a']);
  });

  test('an older save can never land after a newer one: a telling paused at the roster sends the prompt in effect when it sends', async () => {
    const told: { id: string; at: string }[] = [];
    const prompt = inEffect('Zero.');
    // The first telling stops at its roster read, as in a slow Ferrets call; the second one would not.
    let release: (ids: readonly string[]) => void = () => undefined;
    let paused: () => void = () => undefined;
    const reachedRoster = new Promise<void>(resolve => (paused = resolve));
    let calls = 0;
    const announcer = new PromptAnnouncer(
      {
        running: () => {
          calls += 1;
          paused();
          return calls === 1
            ? new Promise<readonly string[]>(resolve => (release = resolve))
            : Promise.resolve(['lead']);
        },
        tell: async id => {
          told.push({ id, at: prompt.read() });
        },
      },
      prompt.read,
      'N',
    );
    prompt.set('Two-word titles.');
    const older = announcer.announce();
    await reachedRoster;
    // While it is paused the owner saves again, and that save's telling is asked for.
    prompt.set('Six-word titles, please, friend.');
    const newer = announcer.announce();
    release(['lead']);
    await Promise.all([older, newer]);
    // One telling, made after the newer save was in effect; the second telling finds nothing new to say.
    expect(told).toEqual([{ id: 'lead', at: 'Six-word titles, please, friend.' }]);
    // The newer telling never even asked for a roster (nothing differed); the older made the only call.
    expect(calls).toBe(1);
  });

  test('a prompt that returns to the last told while a telling waits at the roster is not told', async () => {
    const told: string[] = [];
    const prompt = inEffect('One.');
    let release: (ids: readonly string[]) => void = () => undefined;
    let paused: () => void = () => undefined;
    const reachedRoster = new Promise<void>(resolve => (paused = resolve));
    const announcer = new PromptAnnouncer(
      {
        running: () => {
          paused();
          return new Promise<readonly string[]>(resolve => (release = resolve));
        },
        tell: async id => {
          told.push(id);
        },
      },
      prompt.read,
      'N',
    );
    prompt.set('Two.');
    const telling = announcer.announce();
    await reachedRoster;
    prompt.set('One.');
    release(['lead']);
    expect(await telling).toEqual({ told: 0, failed: [] });
    expect(told).toEqual([]);
  });
});

describe('the running ferrets, over Ferrets and Conversation', () => {
  test('lists the live ferrets only and sends a queued message', async () => {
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
