import { describe, expect, test } from 'bun:test';
import { encodeSpeakFrame } from '../../../contract/index.ts';
import { chat, FakeEmbedder, OTHER, rig, spoken, turn, CALLER } from '../../support/daemon/speaker-rig.ts';

/**
 * SPEAKER LOCK OFF (owner order 2026-12-25: the lock was "WAY too sensitive", so it is off unless the person turns on "Only my voice").
 * The page then starts the stream with `speaker: 'off'`. Nothing of the lock may judge a turn: every voice and every short phrase is
 * sent, nothing is embedded, no speaker model is needed, and the snapshot never says learning, a question or a dropped turn.
 */

const LONG = 'x'.repeat(900);
const off = { ...chat, reply: 'machine', speaker: 'off' } as const;

describe('with the lock off, nothing of the lock judges', () => {
  test('words of a second voice are sent, and nothing is embedded', async () => {
    const fake = new FakeEmbedder();
    let heard = 'please check the build';
    const r = await rig({ speaker: fake, reply: spoken().reply, words: () => heard });
    r.start(off);
    await r.talk(1_500);
    await turn(r, fake, CALLER);
    heard = 'what is the weather today';
    await turn(r, fake, OTHER);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('what is the weather today');
    expect(fake.calls).toEqual([]);
    for (const snapshot of r.snapshots()) {
      if (snapshot.speaker !== undefined) expect(snapshot.speaker).toEqual({ lock: 'off' });
      expect(snapshot.last?.outcome).not.toBe('dropped');
    }
    expect(r.snapshot().speaker).toEqual({ lock: 'off' });
  });

  test('short words of another voice, over the playing reply, are sent too (no "too short", no held words)', async () => {
    const fake = new FakeEmbedder();
    let heard = 'please check the build';
    const r = await rig({ speaker: fake, reply: spoken().reply, words: () => heard });
    r.start(off);
    await r.talk(1_500);
    await turn(r, fake, CALLER);
    await r.talk(16_000);
    heard = 'come on now';
    fake.voice = OTHER;
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    await r.talk(600, true);
    await r.talk(3_000);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('come on now');
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    expect(fake.calls).toEqual([]);
  });

  test('no speaker model is needed: with no embedder at all the stream still hears everyone and says nothing about it', async () => {
    let heard = 'one two three four';
    const r = await rig({ words: () => heard });
    r.start(off);
    await r.talk(1_500);
    await r.talk(3_000, true);
    await r.talk(2_500);
    heard = 'yes';
    await r.talk(600, true);
    await r.talk(3_000);
    expect(r.sent).toHaveLength(2);
    expect(r.snapshots().every(snapshot => snapshot.speaker === undefined || snapshot.speaker.lock === 'off')).toBe(
      true,
    );
    expect(r.snapshots().some(snapshot => snapshot.speaker?.ask !== undefined)).toBe(false);
    expect(r.logs.some(entry => entry.fields?.lock === 'unavailable')).toBe(false);
  });
});
