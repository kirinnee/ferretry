import { expect, test } from 'bun:test';
import { encodeSpeakerFrame, encodeSpeakFrame } from '../../../contract/index.ts';
import { CALLER, chat, FakeEmbedder, OTHER, THIRD, rig, spoken, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * A WINDOW OF THE OLD TURN IS NEVER JUDGED AS THE NEW PRINT'S (review 3919 round 2, P0-3). A third speaker's phrase is still inside its last,
 * unfinished window when the owner taps "It's me": that window was embedded AFTER the tap, under the new learning state, learnt as the
 * owner's and sent. A window of a turn the tap ended belongs to the old turn: it is disowned like the finished ones. Control: no tap, dropped.
 * The engine gives no word times here.
 */
test.each([false, true])('a short turn from a third speaker stays unsent (tapped: %s)', async tapped => {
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
            samples.some(sample => Math.abs(sample) > 0.8) ? 'weather bulletin' : '',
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
  fake.voice = THIRD;
  await r.talk(960, 'strong');
  expect(r.stream['phase']).toBe('hearing');
  if (tapped) r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'me' }));
  await r.talk(5_000, false);
  expect(r.sent.slice(before)).toEqual([]);
});
