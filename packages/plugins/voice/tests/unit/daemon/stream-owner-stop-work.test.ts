import { describe, expect, test } from 'bun:test';
import { encodeHushFrame, encodeSpeakFrame } from '../../../contract/index.ts';
import { STOP_ALONE_MS } from '../../../daemon/lib/stream/stop-alone.ts';
import { CALLER, chat, FakeEmbedder, rig, spoken, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * THE WORK STOP FOR THE OWNER'S BARE "STOP." IS THE MACHINE'S, IN EVERY CASE (review round 1 of the page's work stop). With the
 * speaker lock `locked` the page never asks the ferret's work to stop for a stop word (`barge-speaker.ts`): it only cuts the reply
 * AUDIO. So the daemon alone must send ONE stop-and-wait for the owner's vouched bare "Stop." (a voice scoring at least
 * `bareStopScore`, here the owner's own and one just over the bar), whether it is said (a) while the ferret works in silence (no reply
 * playing), (b) over the reply, with or without the page's cut, or (c) just after the reply ended. The REAL `VoiceStream`.
 */

const LONG = 'x'.repeat(900);
const STOPS = '[interrupted: the person stopped you and said nothing else.';
/** A voice whose cosine to the caller (the fake print) is `score`: 0.42 is the owner's, unsure for the lock but over the bare-stop bar. */
const scoring = (score: number): Float32Array => Float32Array.of(score, Math.sqrt(1 - score * score), 0, 0);
const VOICES = [
  ['the owner (verdict me)', CALLER],
  ['the owner, unsure but vouched at 0.42', scoring(0.42)],
] as const;

/** Locked on the caller after one owner turn and 16 s of quiet; the next words heard are `said`, in `voice`. */
const locked = async (voice: Float32Array) => {
  const fake = new FakeEmbedder();
  let heard = 'please check the build';
  const r = await rig({ speaker: fake, reply: spoken().reply, words: () => heard });
  r.start({ ...chat, reply: 'machine', speaker: 'on' });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  expect(r.sent).toHaveLength(1);
  await r.talk(16_000);
  heard = 'Stop.';
  fake.voice = voice;
  return r;
};

const stops = (r: Awaited<ReturnType<typeof locked>>): readonly string[] => r.sent.filter(each => each.includes(STOPS));

describe.each(VOICES)('the owner’s bare "Stop." stops the work through the daemon alone: %s', (_name, voice) => {
  test('(a) during silent work, no reply playing: ONE stop-and-wait, nothing the page asked for', async () => {
    const r = await locked(voice);
    await r.talk(600, true);
    await r.talk(3_000);
    expect(stops(r)).toHaveLength(1);
    expect(r.sent).toHaveLength(2);
    await r.talk(STOP_ALONE_MS + 3_000);
    expect(stops(r)).toHaveLength(1); // never a second one
  });

  test('(b) over the reply, the page never cuts: ONE stop-and-wait from the machine, under a stable id', async () => {
    const r = await locked(voice);
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    await r.talk(600, true);
    await r.talk(STOP_ALONE_MS + 3_000);
    expect(stops(r)).toHaveLength(1);
    expect(r.sentIds.filter(id => id.includes(':stop:'))).toHaveLength(1);
  });

  test('(b) over the reply, the page cuts the audio: still exactly ONE stop-and-wait', async () => {
    const r = await locked(voice);
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    for (let at = 0; at < 6_000 && r.snapshot().last?.outcome !== 'dropped'; at += 40) await r.talk(40, at < 600);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }, r.snapshot().last?.turn));
    await r.talk(STOP_ALONE_MS + 10_000);
    expect(stops(r)).toHaveLength(1);
  });

  test('(c) just after the reply ended (the page hushed it an instant before): ONE stop-and-wait', async () => {
    const r = await locked(voice);
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    r.stream.fromClient(encodeHushFrame());
    await r.talk(600, true);
    await r.talk(STOP_ALONE_MS + 3_000);
    expect(stops(r)).toHaveLength(1);
  });
});
