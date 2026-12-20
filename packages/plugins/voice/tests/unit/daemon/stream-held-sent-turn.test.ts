import { describe, expect, test } from 'bun:test';
import { chat, rig, spoken } from '../../support/daemon/speaker-rig.ts';

/**
 * WORDS HELD ACROSS ANOTHER TURN KEEP THEIR OWN TURN NUMBER WHEN SENT (final end-to-end review, P2 V3). Unfinished words wait for the
 * person to carry on; a turn with no words ends inside the wait; then the held words go. Their final words must carry the turn the
 * send outcome names (the held one), never the later turn's, or the page shows the sent text as that later turn's greyed bubble.
 */

describe('held words sent after another turn ended', () => {
  test('the final words carry the held turn, the same turn the send outcome names', async () => {
    const said = { text: 'Our budget for dinner is' };
    const r = await rig({ reply: spoken().reply, words: () => said.text });
    r.start({ ...chat, reply: 'machine', speaker: 'off', style: 'quick' });
    await r.talk(1_500);
    await r.talk(2_500, true);
    await r.talk(800);
    expect(r.sent).toEqual([]); // held: it reads as unfinished
    said.text = '.';
    await r.talk(600, true);
    await r.talk(1_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'no_words' });
    await r.talk(8_000);
    expect(r.sent).toHaveLength(1);
    const outcome = r.snapshots().find(snapshot => snapshot.last?.outcome === 'sent')?.last;
    expect(outcome?.turn).toBe(1);
    const finals = r
      .snapshots()
      .filter(snapshot => snapshot.words?.final === true && snapshot.words.text.includes('budget'));
    expect(finals.length).toBeGreaterThan(0);
    for (const snapshot of finals) expect(snapshot.words?.turn).toBe(outcome?.turn);
  });
});
