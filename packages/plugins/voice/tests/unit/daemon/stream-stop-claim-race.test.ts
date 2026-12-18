import { describe, expect, test } from 'bun:test';
import { encodeClaimFrame, encodeHushFrame, encodeSpeakFrame } from '../../../contract/index.ts';
import { STOP_ALONE_MS } from '../../../daemon/lib/stream/stop-alone.ts';
import { CALLER, OTHER, chat, rig, spoken, turn, FakeEmbedder } from '../../support/daemon/speaker-rig.ts';

/**
 * ONE STOP AND WAIT, EVEN WHEN A "THAT WAS ME" SEND LANDS WHILE THE CUT NOTE IS STILL IN FLIGHT. The note went WITH the instruction to wait;
 * the claim (of an OLDER turn) must not make the note's own landing look like a note that did not wait, or the re-armed stop sends a second one.
 */

const LONG = 'x'.repeat(900);
const INTERRUPTED = '[interrupted:';
/** A voice scoring 0.42 against the caller (the fake print): the lock vouches for its bare "Stop.". */
const STOPPER = Float32Array.of(0.42, Math.sqrt(1 - 0.42 * 0.42), 0, 0);

describe('a claim lands while the stop-and-wait cut note is in flight', () => {
  test('exactly one stop and wait goes', async () => {
    const fake = new FakeEmbedder();
    const held: (() => void)[] = [];
    const r = await rig({
      speaker: fake,
      reply: spoken().reply,
      words: voice =>
        voice === CALLER ? 'please check the build' : voice === OTHER ? 'the video says buy now' : 'Stop.',
      // The FIRST cut note's send is held until released; every other send is answered at once.
      send: message =>
        held.length === 0 && message.includes('[cut after')
          ? new Promise(resolve => held.push(() => resolve({ ok: true })))
          : Promise.resolve({ ok: true }),
    });
    r.start({ ...chat, reply: 'machine', speaker: 'on' });
    await r.talk(1_500);
    await turn(r, fake, CALLER);
    await turn(r, fake, OTHER, 3_000);
    const dropped = r.snapshot().last;
    expect(dropped).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
    await r.talk(16_000);
    // The caller says a bare "Stop." over the playing reply; the page cuts for it and names the turn.
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    fake.voice = STOPPER;
    for (let at = 0; at < 6_000 && r.snapshot().last?.code !== 'stop_word'; at += 40) await r.talk(40, at < 600);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }, r.snapshot().last?.turn));
    // The cut note's send is now in flight (held).
    await r.talk(3_000);
    expect(held).toHaveLength(1);
    // The person taps "That was me" on the OLDER dropped turn: its send lands first.
    r.stream.fromClient(encodeClaimFrame({ t: 'claim', turn: dropped?.turn ?? -1 }));
    await r.talk(400);
    expect(r.sent.some(each => each.includes('the video says buy now'))).toBe(true);
    // Now the note's send lands.
    for (const release of held) release();
    await r.talk(STOP_ALONE_MS + 10_000);
    expect(r.sent.filter(each => each.includes(INTERRUPTED))).toHaveLength(1);
    expect(r.sentIds.filter(id => id.includes(':stop:'))).toHaveLength(0);
  });
});
