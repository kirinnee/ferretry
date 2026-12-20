import { expect, test } from 'bun:test';
import { encodeSpeakerFrame, encodeSpeakFrame } from '../../../contract/index.ts';
import { CALLER, chat, FakeEmbedder, OTHER, rig, spoken, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * "IT'S ME" ENDS THE OPEN TURN (review 3919, P0-3). A television's turn is open over the reply when the owner taps "It's me" and goes on
 * speaking WITHOUT A PAUSE. The tap relabelled the open turn's windows, but the audio was still decoded as ONE turn: with no word times the
 * whole transcript went out, the television's words ("weather report") in front of his ("ship the build today"). Now the tap ENDS the turn at
 * the tap (dropped, greyed, never sent) and what he says after it is a NEW turn: no audio from before the tap is decoded into a send after it.
 * The engine here gives no word times, and its words depend on the sound it is given (a quiet television, a loud owner).
 */
test.each([1_800, 5_000])(
  'the owner takes over without a pause (%s ms of his speech): only his words are sent',
  async ownerMs => {
    const fake = new FakeEmbedder();
    let marked = false;
    const r = await rig({
      speaker: fake,
      reply: spoken().reply,
      runtime: 'native',
      transcribe: samples => {
        const text = !marked
          ? 'please check the build'
          : [
              samples.some(sample => Math.abs(sample) > 0.2 && Math.abs(sample) < 0.5) ? 'weather report' : '',
              samples.some(sample => Math.abs(sample) > 0.8) ? 'ship the build today' : '',
            ]
              .filter(Boolean)
              .join(' ');
        return { text, decodeMs: 1, realTimeFactor: 0 };
      },
    });
    r.start({ ...chat, speaker: 'on', reply: 'machine' });
    await r.talk(1_500);
    await turn(r, fake, CALLER);
    await turn(r, fake, OTHER, 3_000, 'strong');
    await turn(r, fake, OTHER, 3_000, 'strong');
    expect(r.snapshot().speaker).toMatchObject({ lock: 'locked', ask: 0 });
    await r.talk(16_000);
    const before = r.sent.length;
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: 'a'.repeat(900) }));
    await r.talk(1_000);
    marked = true;
    fake.voice = CALLER; // the television: a quiet voice the old print takes for his
    await r.talk(3_000, true);
    const openTurn = r.snapshot().turn;
    expect(r.snapshot().speaker?.verdict).toBe('me');
    r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'me' }));
    fake.voice = OTHER; // the owner, loud, with no pause after the tap
    await r.talk(ownerMs, 'strong');
    expect(r.snapshot().turn).toBeGreaterThan(openTurn); // the tap ended the television's turn: his words are a new one
    await r.talk(5_000, false);
    expect(r.sent.slice(before)).toEqual(['(voice) ship the build today']);
  },
);
