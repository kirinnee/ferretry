import { describe, expect, test } from 'bun:test';
import { encodeHushFrame, encodeSpeakFrame } from '../../../contract/index.ts';
import { STOP_ALONE_MS } from '../../../daemon/lib/stream/stop-alone.ts';
import { CALLER, OTHER, chat, rig, spoken, turn, FakeEmbedder } from '../../support/daemon/speaker-rig.ts';

/**
 * A BARE STOP SAID BY THE CALLER IS NEVER LOST (a false stop costs little; a lost one lets the ferret's work run on).
 * (a) the speaker lock judging it `speaker_unsure` no longer drops it; a confident `other_speaker` still does;
 * (b) a bare stop dropped over the reply that the page never cuts for is sent by the machine itself after STOP_ALONE_MS.
 */

const LONG = 'x'.repeat(900);
/** Cosine 0.438 to the caller: between the short-turn bars (0.3 other, 0.45 strong), so a short turn is `unsure`. */
const BORDER = Float32Array.of(Math.cos((64 * Math.PI) / 180), Math.sin((64 * Math.PI) / 180), 0, 0);

describe('(a) the speaker lock never drops an unsure bare stop', () => {
  /** Locked on the caller, an owner turn, then 16 s of quiet: a short turn in `voice` that decodes as `said`. */
  const later = async (voice: Float32Array, said: string, ms: number) => {
    const fake = new FakeEmbedder();
    let heard = 'please check the build';
    const r = await rig({ speaker: fake, words: () => heard });
    r.start({ ...chat, speaker: 'on' });
    await r.talk(1_500);
    await turn(r, fake, CALLER);
    expect(r.sent).toHaveLength(1);
    await r.talk(16_000);
    heard = said;
    fake.voice = voice;
    await r.talk(ms, true);
    await r.talk(3_000);
    return r;
  };

  test('a short bare "Stop." scoring 0.43, 16 s after the owner, reaches the ferret exactly once', async () => {
    const r = await later(BORDER, 'Stop.', 600);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('Stop.');
    expect(r.sentIds).toHaveLength(2);
    expect(new Set(r.sentIds).size).toBe(2);
  });

  test('a confident other voice saying "Stop." (judged other_speaker) stays dropped', async () => {
    const r = await later(OTHER, 'Stop.', 3_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
    expect(r.sent).toHaveLength(1);
  });

  test('a sentence with "stop" in it is not a bare stop: an unsure one is still dropped', async () => {
    const r = await later(BORDER, 'Stop, use the other file.', 600);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'speaker_unsure' });
    expect(r.sent).toHaveLength(1);
  });
});

describe('(b) a bare stop over the reply goes to the ferret once, whether or not the page cuts', () => {
  /** A machine voice playing a long reply, the owner's "Stop." over it: advances until the drop is settled. */
  const dropped = async (options: Parameters<typeof rig>[0] = {}) => {
    const r = await rig({ reply: spoken().reply, words: () => 'Stop.', ...options });
    r.start({ ...chat, reply: 'machine', speaker: 'off' });
    await r.talk(1_500);
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    for (let at = 0; at < 6_000 && r.snapshot().last?.outcome !== 'dropped'; at += 40) await r.talk(40, at < 600);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
    return r;
  };
  const STOP_AND_WAIT = '[interrupted: the person stopped you and said nothing else.';

  test('the page never cuts: nothing goes before the bound, then ONE stop and wait goes, under a stable id', async () => {
    const r = await dropped();
    const turnNumber = r.snapshot().last?.turn;
    await r.talk(STOP_ALONE_MS - 400);
    expect(r.sent).toEqual([]);
    await r.talk(800);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain(STOP_AND_WAIT);
    expect(r.sent[0]).toContain('[cut after: nothing]');
    expect(r.sent[0]).not.toContain('(voice');
    expect(r.sentIds).toEqual([`spk123:stop:${turnNumber}`]);
    await r.talk(20_000);
    expect(r.sent).toHaveLength(1);
  });

  test('the page cuts for it: the cut note is the one stop and wait, and the bound adds none; latency is the note path', async () => {
    const r = await dropped();
    const at = r.clock.nowMs();
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }, r.snapshot().last?.turn));
    let sentAt: number | undefined;
    for (let ms = 0; ms < 8_000; ms += 40) {
      await r.talk(40);
      if (sentAt === undefined && r.sent.length > 0) sentAt = r.clock.nowMs();
    }
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain('[cut after:');
    expect(r.sent[0]).toContain(STOP_AND_WAIT);
    // Unchanged from the base (520 ms there too): the note goes one pause after the cut, never held back for the bound.
    expect(sentAt).toBeDefined();
    expect((sentAt as number) - at).toBeLessThan(STOP_ALONE_MS);
  });

  test('a cut that left no note (every word was heard) still ends in ONE stop and wait, from the machine', async () => {
    const r = await dropped();
    // The page hushed at the very end of the line: nothing was left unheard, so no note waits.
    r.stream.fromClient(encodeHushFrame({ id: 1, samples: 0 }, r.snapshot().last?.turn));
    await r.talk(STOP_ALONE_MS + 2_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain(STOP_AND_WAIT);
  });

  test('a tap cut that lands just before the bound (it names no turn): the waiting note carries the stop and wait, once', async () => {
    const r = await dropped();
    // The drop shows in a snapshot up to one tick (200 ms) after it settled: 400 ms short of the bound is safely before it.
    await r.talk(STOP_ALONE_MS - 400);
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }));
    await r.talk(10_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain('[cut after:');
    expect(r.sent[0]).toContain(STOP_AND_WAIT);
  });

  test('a refused or failed send is tried again under the SAME id, and only the accepted one counts', async () => {
    let attempts = 0;
    const r = await dropped({
      send: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('mailbox down');
        return attempts === 2 ? { ok: false, code: 'send_refused' } : { ok: true };
      },
    });
    await r.talk(STOP_ALONE_MS + 30_000);
    expect(attempts).toBe(3);
    expect(new Set(r.sentIds).size).toBe(1);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain(STOP_AND_WAIT);
    await r.talk(60_000);
    expect(r.sent).toHaveLength(1);
  });

  test('a plain tap-cut note that went first does not settle the stop: the stop and wait still follows, once', async () => {
    const r = await dropped();
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }));
    await r.talk(STOP_ALONE_MS + 5_000);
    expect(r.sent).toHaveLength(2);
    expect(r.sentIds[0]).toMatch(/:heard:/u);
    expect(r.sent[0]).not.toContain(STOP_AND_WAIT);
    expect(r.sent[1]).toContain(STOP_AND_WAIT);
    await r.talk(30_000);
    expect(r.sent).toHaveLength(2);
  });

  test('once the stop and wait went (here by the cut that names it), nothing more is owed at the bound', async () => {
    const r = await dropped();
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }, r.snapshot().last?.turn));
    await r.talk(STOP_ALONE_MS + 5_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sentIds[0]).toMatch(/:heard:/u);
  });

  test('a stream that ended, or a grant taken away, before the bound sends nothing', async () => {
    const ended = await dropped();
    ended.stream.close();
    await ended.talk(STOP_ALONE_MS + 1_000);
    expect(ended.sent).toEqual([]);
    let granted = true;
    const revoked = await dropped({ mayChat: () => granted });
    granted = false;
    await revoked.talk(STOP_ALONE_MS + 1_000);
    expect(revoked.sent).toEqual([]);
  });
});
