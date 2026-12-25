/**
 * The one early look beside a folder of an older Ferretry, at the router: which verbs are asked, with what, what is answered and what
 * is connected. The real folder reading (`foreignHome`) is the integration tests'; here it is a stub, so only the router is judged.
 */
import { describe, expect, test } from 'bun:test';
import { runFy } from '../../src/lib/run.ts';
import { fakeWorld } from './fakes.ts';

function withFolder(answer: string | undefined) {
  const f = fakeWorld();
  const asked: { readonly actsHere: boolean }[] = [];
  const world = {
    ...f.world,
    foreignHome: async (options?: { readonly actsHere: boolean }) => {
      asked.push({ actsHere: options?.actsHere ?? false });
      return answer;
    },
  };
  return { ...f, world, asked };
}

describe('the early look beside the folder of an older Ferretry', () => {
  test('a verb that talks to a daemon says the answer and exit 1, and connects to nothing', async () => {
    const f = withFolder('THE ANSWER');
    expect(await runFy(['plugin', 'list'], f.world)).toBe(1);
    expect(f.io.stderr()).toContain('THE ANSWER');
    expect(f.asked).toEqual([{ actsHere: false }]);
    expect(f.connects).toEqual([]);
  });

  test('a `daemon ...` verb is asked as one that acts on this computer', async () => {
    const f = withFolder('THE ANSWER');
    expect(await runFy(['daemon', 'status'], f.world)).toBe(1);
    expect(f.asked).toEqual([{ actsHere: true }]);
  });

  test('an added `x-` command is looked at too, before it asks the daemon for its list', async () => {
    const f = withFolder('THE ANSWER');
    expect(await runFy(['x-standup', 'today'], f.world)).toBe(1);
    expect(f.io.stderr()).toContain('THE ANSWER');
    expect(f.asked).toEqual([{ actsHere: false }]);
    expect(f.connects).toEqual([]);
  });

  test('the verbs that end or only read (daemon stop, uninstall, which, logs) are never asked', async () => {
    for (const line of ['stop', 'uninstall', 'which', 'logs']) {
      const f = withFolder('THE ANSWER');
      await runFy(['daemon', line], f.world).catch(() => 1);
      expect(f.asked).toEqual([]);
    }
  });

  test('with no folder of an older Ferretry the verb goes on as before', async () => {
    const f = withFolder(undefined);
    await runFy(['plugin', 'list'], f.world).catch(() => 1);
    expect(f.io.stderr()).not.toContain('THE ANSWER');
    expect(f.asked).toEqual([{ actsHere: false }]);
  });
});
