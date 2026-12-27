import { describe, expect, test } from 'bun:test';
import { chat, rig, spoken } from '../../support/daemon/speaker-rig.ts';

/** "Faster." said alone in a call is a wish about the voice: the page is told which, and the ferret gets no message. */
describe('a spoken wish about the speed', () => {
  const say = async (text: string, before?: string) => {
    const said = { text: before ?? text };
    const r = await rig({ reply: spoken().reply, words: () => said.text });
    r.start({ ...chat, reply: 'machine', speaker: 'off', style: 'quick' });
    await r.talk(1_500);
    await r.talk(2_500, true);
    if (before !== undefined) {
      await r.talk(800);
      said.text = text;
      await r.talk(600, true);
    }
    await r.talk(9_000);
    return r;
  };

  test('faster, slower and normal speed each end their turn with their own code, and nothing is sent', async () => {
    for (const [text, code] of [
      ['Faster.', 'speed_faster'],
      ['Can you speak a bit slower?', 'speed_slower'],
      ['Normal speed.', 'speed_normal'],
    ] as const) {
      const r = await say(text);
      expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code });
      expect(r.sent).toEqual([]);
    }
  });

  test('more words than that are a message', async () => {
    const r = await say('Make the build faster please.');
    expect(r.sent).toHaveLength(1);
    expect(r.snapshots().some(snapshot => snapshot.last?.code?.startsWith('speed_') === true)).toBe(false);
  });

  test('after words that wait to be carried on it is the end of them, not a wish', async () => {
    const r = await say('faster.', 'I want the build to be');
    expect(r.sent).toHaveLength(1);
    expect(r.snapshots().some(snapshot => snapshot.last?.code?.startsWith('speed_') === true)).toBe(false);
  });
});
