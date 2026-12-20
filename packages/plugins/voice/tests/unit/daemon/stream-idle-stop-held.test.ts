import { describe, expect, test } from 'bun:test';
import { encodeSpeakFrame } from '../../../contract/index.ts';
import { chat, rig, spoken, type Rig } from '../../support/daemon/speaker-rig.ts';

/**
 * A BARE "STOP" WITH NOTHING PLAYING goes to the ferret as the instruction to stop and wait, never as the words "Stop.". That is
 * decided on the words that GO, at the moment they go: a bare stop that is only held as unfinished ("Stop, er.") is not over, and
 * marks nothing until its words are sent. Review of the shipped voice train (item 2): the mark was set before the hold.
 */

const STOP_AND_WAIT = '[interrupted: the person stopped you and said nothing else.';
const say = (r: Rig, text: string): void => r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text }));

/** A machine-voice chat stream whose next words are whatever `said.text` holds. */
const started = async () => {
  const said = { text: 'Stop, er.' };
  const r = await rig({ reply: spoken().reply, words: () => said.text });
  r.start({ ...chat, reply: 'machine', speaker: 'off' });
  await r.talk(1_500);
  return { r, said };
};

describe('an idle bare stop that is held as unfinished', () => {
  test('goes as stop and wait, once, when the hold ends', async () => {
    const { r } = await started();
    await r.talk(2_500, true);
    await r.talk(1_500);
    expect(r.sent).toEqual([]); // held: "Stop, er." sounds unfinished
    await r.talk(6_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain(STOP_AND_WAIT);
    expect(r.sent[0]).not.toContain('(voice');
  });

  test('is still a stop and wait when another turn was dropped while it was held', async () => {
    const { r, said } = await started();
    await r.talk(2_500, true);
    await r.talk(1_500);
    expect(r.sent).toEqual([]);
    // A turn with no words in it, dropped inside the hold: that turn is over, but the held stop is not, and is still the person's stop.
    said.text = '.';
    await r.talk(1_000, true);
    await r.talk(1_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'no_words' });
    expect(r.sent).toEqual([]);
    await r.talk(8_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain(STOP_AND_WAIT);
    expect(r.sent[0]).not.toContain('(voice');
  });

  test('continued by "Cancel." is one stop and wait, not a stop and wait AND the words', async () => {
    const { r, said } = await started();
    await r.talk(2_500, true);
    await r.talk(1_000);
    said.text = 'Cancel.';
    await r.talk(2_500, true);
    await r.talk(6_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain(STOP_AND_WAIT);
  });

  test('continued by words that make it a sentence is those words, never a stop and wait', async () => {
    const { r, said } = await started();
    await r.talk(2_500, true);
    await r.talk(1_000);
    said.text = 'Cancel the second build please.';
    await r.talk(2_500, true);
    await r.talk(6_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain('(voice) Stop, er. Cancel the second build please.');
    expect(r.sent[0]).not.toContain(STOP_AND_WAIT);
  });
});

describe('a bare stop with nothing playing, said and sent at once', () => {
  test('goes exactly once as stop and wait, and the next "Cancel." answering a question is its words', async () => {
    const { r, said } = await started();
    said.text = 'Stop.';
    await r.talk(2_500, true);
    await r.talk(3_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain(STOP_AND_WAIT);
    said.text = 'Cancel.';
    say(r, 'Should I cancel the order?');
    await r.talk(12_000);
    await r.talk(2_500, true);
    await r.talk(6_000);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toBe('(voice mode on) (voice) Cancel.');
  });
});
