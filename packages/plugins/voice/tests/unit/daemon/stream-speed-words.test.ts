import { describe, expect, test } from 'bun:test';
import { encodeSpeakFrame } from '../../../contract/index.ts';
import { chat, rig, spoken } from '../../support/daemon/speaker-rig.ts';

/** "Speak faster.", or "Faster." over the reply, is a wish about the voice: the page is told which, and the ferret gets no message. */
describe('a spoken wish about the speed', () => {
  /** `reply`: a reply was spoken first, and it still plays (`over`) or has ended. */
  const say = async (text: string, before?: string, reply?: 'over' | 'ended') => {
    const said = { text: before ?? text };
    const r = await rig({ reply: spoken().reply, words: () => said.text });
    r.start({ ...chat, reply: 'machine', speaker: 'off', style: 'quick' });
    await r.talk(1_500);
    if (reply !== undefined) {
      r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: 'x'.repeat(900) }));
      await r.talk(reply === 'over' ? 1_000 : 16_000);
    }
    await r.talk(reply === undefined ? 2_500 : 600, true);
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
      ['Speak faster.', 'speed_faster'],
      ['Can you speak a bit slower?', 'speed_slower'],
      ['Back to normal speed.', 'speed_normal'],
    ] as const) {
      const r = await say(text);
      expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code });
      expect(r.sent).toEqual([]);
    }
  });

  test('the bare word over the reply is a wish; after the reply it is the answer, and is sent', async () => {
    for (const [text, code] of [
      ['Faster.', 'speed_faster'],
      ['Normal speed.', 'speed_normal'],
    ] as const) {
      const over = await say(text, undefined, 'over');
      expect(over.snapshot().last).toMatchObject({ outcome: 'dropped', code });
      expect(over.sent).toEqual([]);
      const after = await say(text, undefined, 'ended');
      expect(after.snapshot().last).toMatchObject({ outcome: 'sent' });
      expect(after.sent).toEqual([expect.stringContaining(text)]);
    }
  });

  test('"Go faster" is a message, over the reply too', async () => {
    for (const reply of ['over', 'ended'] as const) {
      const r = await say('Go faster.', undefined, reply);
      expect(r.sent).toEqual([expect.stringContaining('Go faster.')]);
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
