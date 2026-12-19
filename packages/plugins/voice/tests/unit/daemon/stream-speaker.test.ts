import { describe, expect, test } from 'bun:test';
import {
  CLASS_UNIT_SIZES,
  SPEAKER_ASK_SENTENCE,
  SPEAKER_RELEARN_SENTENCE,
  STREAM_CLOSES,
  type LinkClass,
  type StreamSnapshot,
  decodeDownlinkUnit,
  encodeSpeakFrame,
  encodeSpeakerFrame,
} from '../../../contract/index.ts';
import { newWords, packUnit } from '../../../daemon/lib/stream/units.ts';
import {
  CALLER,
  NEAR,
  FakeEmbedder,
  OTHER,
  THIRD,
  chat,
  rig,
  spoken,
  started,
  turn,
  type Rig,
} from '../../support/daemon/speaker-rig.ts';

/**
 * SPEAKER LOCK on a stream: the real `VoiceStream` over a FAKE embedder (`tests/support/daemon/speaker-rig.ts`). Every voice
 * reaches the stream as the same fake loud sound, so which voice is speaking is whatever the fake embedder is told to answer.
 * The real-clock timing of the end of a turn is `tests/perf/daemon/stream-speaker.test.ts`.
 */

describe('speaker lock: the call locks onto whoever starts it', () => {
  test('another voice is dropped and never sent; its words stay visible, final; the caller goes on being sent', async () => {
    const { r, fake } = await started({
      words: voice => (voice === CALLER ? 'caller words' : 'the video says buy now'),
    });
    await turn(r, fake, CALLER);
    expect(r.sent).toHaveLength(1);
    expect(r.snapshot().speaker).toMatchObject({ lock: 'locked', verdict: 'me' });

    await turn(r, fake, OTHER, 3_000);
    expect(r.sent).toHaveLength(1);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
    expect(r.snapshots().some(snapshot => snapshot.speaker?.verdict === 'other')).toBe(true);
    // Its final words went down for the page to grey.
    const greyed = r
      .snapshots()
      .filter(snapshot => snapshot.words?.final === true && snapshot.words.text.includes('buy now'));
    expect(greyed.length).toBeGreaterThan(0);

    await turn(r, fake, CALLER);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('caller words');
    expect(r.sent.join('\n')).not.toContain('buy now');
  });

  test('the first turns are learned: until 3 s are held the lock says learning, and the turn is sent', async () => {
    const { r, fake } = await started();
    fake.voice = CALLER;
    await r.talk(1_800, true);
    expect(r.snapshot().speaker?.lock).toBe('learning');
    await r.talk(1_500);
    expect(r.sent).toHaveLength(1);
  });

  test('a short "yeah" in the other voice just after the caller is let through, and later it is not', async () => {
    const { r, fake } = await started({ words: voice => (voice === CALLER ? 'please check the build' : 'yeah') });
    await turn(r, fake, CALLER);
    // Not clearly another voice (a short turn scores low even for the caller), and just after the caller.
    await turn(r, fake, NEAR, 700);
    expect(r.sent).toHaveLength(2);
    await r.talk(12_000);
    await turn(r, fake, NEAR, 700);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'speaker_unsure' });
    expect(r.sent).toHaveLength(2);
  });
});

describe('speaker lock: the early verdict for barge-in', () => {
  test('a turn that is still open already has its verdict in the snapshot, and the turn it belongs to', async () => {
    const { r, fake } = await started();
    await turn(r, fake, CALLER);
    fake.voice = OTHER;
    await r.talk(600, true);
    expect(r.snapshot().speaker?.verdict).toBeUndefined(); // not yet a full window
    await r.talk(1_300, true);
    expect(r.snapshot()).toMatchObject({ turn: 2, speaker: { verdict: 'other' } });
    await r.talk(1_500);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped' });
    // The caller's next turn does not show the other voice's verdict.
    fake.voice = CALLER;
    await r.talk(800, true);
    expect(r.snapshot().state).toBe('hearing');
    expect(r.snapshot().turn).toBeGreaterThan(2);
    expect(r.snapshot().speaker?.verdict).toBeUndefined();
    await r.talk(2_500, true);
    expect(r.snapshot().speaker?.verdict).toBe('me');
  });
});

describe('speaker lock: asking who it is', () => {
  const askedRig = async () => {
    const voice = spoken();
    const made = await started(
      { reply: voice.reply, words: voice => (voice === CALLER ? 'please check the build' : 'noise') },
      { ...chat, reply: 'machine' },
    );
    await turn(made.r, made.fake, CALLER);
    await turn(made.r, made.fake, OTHER, 2_500);
    await turn(made.r, made.fake, OTHER, 2_500);
    return { ...made, voice };
  };

  test('someone new talking for a while opens ONE question, shown in the snapshot and spoken once', async () => {
    const { r, voice } = await askedRig();
    expect(r.snapshot().speaker).toMatchObject({ lock: 'locked', ask: 0 });
    expect(r.sent).toHaveLength(1);
    await r.talk(1_000);
    // The reply voice says it a sentence at a time; the whole question is said once.
    expect(voice.lines.join(' ')).toBe(SPEAKER_ASK_SENTENCE);
  });

  test('a speaker answer is accepted though a stream without the reply voice has no line frames', async () => {
    const fake = new FakeEmbedder();
    const r = await rig({ speaker: fake });
    r.start(chat);
    await r.talk(1_500);
    r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'ignore' }));
    expect(r.closes).toEqual([]);
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: 'hello' }));
    expect(r.closes[0]?.code).toBe(STREAM_CLOSES.protocol.code);
  });

  test('ignore: the question goes away, the voice stays dropped, and it is never asked again', async () => {
    const { r, fake } = await askedRig();
    r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'ignore' }));
    await r.talk(400);
    expect(r.snapshot().speaker?.ask).toBeUndefined();
    await turn(r, fake, OTHER, 3_000);
    await turn(r, fake, OTHER, 3_000);
    expect(r.snapshot().speaker?.ask).toBeUndefined();
    expect(r.sent).toHaveLength(1);
  });

  test('a stale question id is ignored', async () => {
    const { r } = await askedRig();
    r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 5, answer: 'ignore' }));
    await r.talk(400);
    expect(r.snapshot().speaker?.ask).toBe(0);
  });

  test('admit: that voice is let in from then on', async () => {
    const { r, fake } = await askedRig();
    r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'admit' }));
    await turn(r, fake, OTHER, 3_000);
    expect(r.sent).toHaveLength(2);
    await turn(r, fake, THIRD, 3_000);
    expect(r.sent).toHaveLength(2);
  });

  test('me: learns again from the next turns, and the voice that enrolled first stays out', async () => {
    const fake = new FakeEmbedder();
    const { r } = await started({ speaker: fake, words: voice => (voice === THIRD ? 'tv talks' : 'person talks') });
    await turn(r, fake, THIRD); // the TV talked first
    await turn(r, fake, CALLER, 2_500);
    await turn(r, fake, CALLER, 2_500);
    expect(r.snapshot().speaker?.ask).toBe(0);
    r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'me' }));
    await r.talk(400);
    expect(r.snapshot().speaker).toMatchObject({ lock: 'learning' });
    expect(r.snapshot().speaker?.ask).toBeUndefined();
    const before = r.sent.length;
    await turn(r, fake, THIRD, 3_000);
    expect(r.sent).toHaveLength(before);
    await turn(r, fake, CALLER, 4_000, 'strong'); // the person is closer to the microphone than the room
    expect(r.sent).toHaveLength(before + 1);
    expect(r.snapshot().speaker?.lock).toBe('locked');
  });
});

describe('speaker lock: where it does not run', () => {
  const heardLikeBefore = async (r: Rig, fake: FakeEmbedder): Promise<void> => {
    await turn(r, fake, CALLER);
    await turn(r, fake, OTHER);
    expect(r.sent).toHaveLength(2);
  };

  test('no embedder on this machine: every turn is heard, the snapshot says unavailable, and the reason is logged once', async () => {
    const r = await rig({});
    r.start(chat);
    await r.talk(1_500);
    await r.talk(4_000, true);
    await r.talk(1_500);
    await r.talk(4_000, true);
    await r.talk(1_500);
    expect(r.sent).toHaveLength(2);
    expect(r.snapshot().speaker).toEqual({ lock: 'unavailable' });
    expect(r.logs.filter(line => line.fields?.lock === 'unavailable')).toHaveLength(1);
  });

  test('an embedder that cannot load: unavailable, never asked to embed, every turn heard', async () => {
    const fake = new FakeEmbedder();
    fake.availability = { ok: false, sentence: 'The speaker model is missing.' };
    const { r } = await started({ speaker: fake });
    await heardLikeBefore(r, fake);
    expect(fake.calls).toEqual([]);
    expect(r.snapshot().speaker).toEqual({ lock: 'unavailable' });
    expect(r.logs.filter(line => line.fields?.lock === 'unavailable')).toHaveLength(1);
    // The log carries a fixed code, never the probe's sentence (a native error's text can ride in it).
    expect(r.logs.find(line => line.fields?.lock === 'unavailable')?.fields?.reason).toBe('not_available');
  });

  test('a probe that throws is the same: unavailable, with a fixed reason code, never the sentence', async () => {
    const fake = new FakeEmbedder();
    fake.available = async () => {
      throw new Error('native boom at /secret/path');
    };
    const { r } = await started({ speaker: fake });
    await heardLikeBefore(r, fake);
    expect(r.snapshot().speaker).toEqual({ lock: 'unavailable' });
    const line = r.logs.find(entry => entry.fields?.lock === 'unavailable');
    expect(line?.fields?.reason).toBe('probe_failed');
  });

  test('turned off: nothing is embedded and every voice is heard', async () => {
    const fake = new FakeEmbedder();
    const { r } = await started({ speaker: fake }, { ...chat, speaker: 'off' });
    await heardLikeBefore(r, fake);
    expect(fake.calls).toEqual([]);
    expect(r.snapshot().speaker).toEqual({ lock: 'off' });
  });

  test('a page that did not send `speaker` never sees the key, though the lock still runs', async () => {
    const { speaker: _speaker, ...older } = chat;
    const { r, fake } = await started({}, older);
    await turn(r, fake, CALLER);
    await turn(r, fake, OTHER);
    expect(r.sent).toHaveLength(1);
    expect(r.snapshots().every(snapshot => !('speaker' in snapshot))).toBe(true);
    expect(fake.calls.length).toBeGreaterThan(0);
  });

  test('a stream that is not a chat has no lock at all', async () => {
    const fake = new FakeEmbedder();
    const r = await rig({ speaker: fake });
    r.start({ t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test' });
    await r.talk(1_500);
    await r.talk(3_000, true);
    await r.talk(2_500);
    expect(fake.calls).toEqual([]);
    expect(r.snapshots().every(snapshot => !('speaker' in snapshot))).toBe(true);
    expect(r.snapshot().last).toMatchObject({ outcome: 'heard' });
  });

  test('an embedder that breaks does not cost the person their turn, and says so by code only', async () => {
    const fake = new FakeEmbedder();
    const { r } = await started({ speaker: fake });
    fake.fail = true;
    await turn(r, fake, CALLER);
    expect(r.sent).toHaveLength(1);
    expect(r.logs.some(line => line.fields?.code === 'embed_failed')).toBe(true);
  });
});

describe('speaker lock: the end of a turn is not slowed', () => {
  test('the last embed runs while the decode is still going, not after it', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    const fake = new FakeEmbedder();
    const { r } = await started({ speaker: fake, decode: () => held });
    fake.voice = CALLER;
    await r.talk(4_000, true);
    const before = fake.calls.length;
    await r.talk(1_500); // the turn ends and its decode begins; it does not answer
    expect(r.snapshot().state).toBe('working');
    expect(fake.calls.length).toBeGreaterThan(before);
    expect(r.sent).toEqual([]);
    release();
    await r.talk(400);
    expect(r.sent).toHaveLength(1);
  });
});

describe('speaker lock: what is logged', () => {
  test('counts and codes only: never words, never a vector', async () => {
    const { r, fake } = await started({ words: voice => (voice === CALLER ? 'secret words here' : 'other secret') });
    await turn(r, fake, CALLER);
    await turn(r, fake, OTHER, 3_000);
    const lines = r.logs.filter(line => line.message === 'voice.stream.speaker');
    expect(lines.length).toBeGreaterThan(0);
    const text = JSON.stringify(lines);
    expect(text).not.toContain('secret');
    expect(text).not.toMatch(/\[\s*-?\d+\.\d+/u);
    expect(lines.some(line => line.fields?.verdict === 'other' && typeof line.fields.score === 'number')).toBe(true);
  });
});

describe('speaker lock: the snapshot key fits every link class', () => {
  /** The fullest the key gets: the highest question id, a verdict, and a lock state with the longest name. */
  const speaker = { lock: 'unavailable', verdict: 'unsure', ask: 1_000 } as const;
  const crowded: StreamSnapshot = {
    v: 2,
    state: 'listening',
    nonce: '0123456789abcdef',
    turn: 999,
    began: 99_999,
    last: { turn: 998, outcome: 'dropped', code: 'speaker_unsure' },
    scanned: 123_456,
    speaker,
  };

  test.each(Object.keys(CLASS_UNIT_SIZES) as LinkClass[])(
    'class %s carries the key beside the last outcome and the words, and the words give way, not the key',
    linkClass => {
      const words = newWords(undefined, 999, 'w'.repeat(2_000), true);
      const decoded = decodeDownlinkUnit(linkClass, packUnit({ linkClass, base: crowded, words, reply: undefined }));
      expect(decoded.snapshot.speaker).toEqual(speaker);
      expect(decoded.snapshot.last).toEqual(crowded.last);
      expect(decoded.snapshot.words?.text.length).toBeGreaterThan(0);
    },
  );

  test.each(Object.keys(CLASS_UNIT_SIZES) as LinkClass[])(
    'class %s: a fatal refusal still says itself, the key is the first thing to go after the person-optional parts',
    linkClass => {
      const refusal = { code: 'fleet_not_granted', message: 'm'.repeat(200) };
      const decoded = decodeDownlinkUnit(
        linkClass,
        packUnit({ linkClass, base: { ...crowded, error: refusal }, words: undefined, reply: undefined }),
      );
      expect(decoded.snapshot.error).toEqual(refusal);
      expect(decoded.snapshot.nonce).toBe(crowded.nonce);
    },
  );
});

describe('speaker lock: held words', () => {
  test('another voice in the middle of an unfinished sentence is not joined to it, and does not release or extend it', async () => {
    const { r, fake } = await started({
      words: voice => (voice === CALLER ? 'Our budget for dinner is' : 'buy now friend'),
    });
    fake.voice = CALLER;
    await r.talk(4_000, true);
    await r.talk(700); // the turn ends on "is": held, nothing sent
    expect(r.sent).toEqual([]);
    fake.voice = OTHER;
    await r.talk(1_300, true);
    await r.talk(1_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
    expect(r.sent).toEqual([]);
    // Past its own wait the held sentence goes as it was said: nothing of the other voice in it.
    await r.talk(5_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain('Our budget for dinner is');
    expect(r.sent[0]).not.toContain('buy now');
  });
});

describe('speaker lock: one turn with two voices in it', () => {
  /** What the engine heard: four words of the caller in the first 3.3 s, then two of the other voice. */
  const timed = [
    ['please', 200],
    ['check', 1_000],
    ['the', 2_000],
    ['build', 3_000],
    ['buy', 4_200],
    ['now', 4_800],
  ] as [string, number][];

  test("the other voice cannot hold the turn open, and only the caller's words are sent", async () => {
    const { r, fake } = await started({ timed });
    await turn(r, fake, CALLER); // the lock is on the caller
    expect(r.sent).toHaveLength(1);
    fake.voice = CALLER;
    fake.stretchVoice = CALLER; // stage 2 hears the caller's windows as one stretch: still the caller
    await r.talk(3_800, true);
    fake.voice = OTHER; // the video starts talking and never stops
    await r.talk(4_000, true);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('please check the build');
    expect(r.sent[1]).not.toContain('buy');
  });

  test('a turn that is all another voice from its first window is dropped at once, however long it goes on', async () => {
    const { r, fake } = await started({ words: voice => (voice === CALLER ? 'please check the build' : 'buy now') });
    await turn(r, fake, CALLER);
    fake.voice = THIRD;
    await r.talk(3_500, true);
    // The video is still talking: the first turn of it has been dropped already, and nothing was sent.
    expect(r.snapshots().some(snapshot => snapshot.last?.outcome === 'dropped')).toBe(true);
    expect(r.sent).toHaveLength(1);
    await r.talk(8_000, true);
    expect(r.sent).toHaveLength(1);
  });

  test('the caller goes on being heard after the video has been cut off', async () => {
    const { r, fake } = await started({ words: voice => (voice === CALLER ? 'please check the build' : 'buy now') });
    await turn(r, fake, CALLER);
    fake.voice = THIRD;
    await r.talk(3_500, true);
    await r.talk(1_500);
    await turn(r, fake, CALLER);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('please check the build');
  });
});

describe('speaker lock: every turn starts clean', () => {
  test('a learning turn that ends with no words does not make the next voice the caller', async () => {
    let blank = true;
    const { r, fake } = await started({
      words: voice => (blank ? '.' : voice === CALLER ? 'caller words' : 'the video says buy now'),
    });
    // The first turn after Talk is learned in full, but its words are noise: it is dropped before the lock judges it.
    await turn(r, fake, CALLER, 4_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'no_words' });
    blank = false;
    await turn(r, fake, OTHER, 3_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
    expect(r.sent).toHaveLength(0);
    await turn(r, fake, CALLER, 3_000);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain('caller words');
  });
});

describe('speaker lock: an embed that never answers', () => {
  const stuck = (fake: FakeEmbedder): (() => void) => {
    const waiting: (() => void)[] = [];
    fake.embed = (): Promise<Float32Array> =>
      new Promise(resolve => {
        waiting.push(() => resolve(OTHER));
      });
    return () => {
      for (const release of waiting.splice(0)) release();
    };
  };

  test('the turn is heard as unlocked after a short budget, the stream does not stay working', async () => {
    const { r, fake } = await started({ words: () => 'please check the build' });
    await turn(r, fake, CALLER, 2_000);
    expect(r.sent).toHaveLength(1);
    stuck(fake);
    await turn(r, fake, CALLER, 2_000);
    await r.talk(3_000);
    expect(r.snapshot().state).toBe('listening');
    expect(r.sent).toHaveLength(2);
    expect(r.logs.filter(line => line.fields?.code === 'embed_failed')).toHaveLength(1);
  });

  test('three in a row give the lock up for the call; every turn is then heard', async () => {
    const { r, fake } = await started({ words: () => 'please check the build' });
    stuck(fake);
    for (let count = 0; count < 4; count += 1) await turn(r, fake, CALLER, 2_000);
    await r.talk(2_000);
    expect(r.snapshot().state).toBe('listening');
    expect(r.sent).toHaveLength(4);
    expect(r.snapshot().speaker).toEqual({ lock: 'unavailable' });
  });

  test('a late answer after the budget is ignored: no crash, and the next turn is matched as usual', async () => {
    const { r, fake } = await started({ words: v => (v === CALLER ? 'caller words' : 'the video says buy now') });
    await turn(r, fake, CALLER, 4_000);
    const real = fake.embed.bind(fake);
    const release = stuck(fake);
    await turn(r, fake, CALLER, 2_000);
    await r.talk(3_000);
    expect(r.sent).toHaveLength(2);
    // The stuck embed answers late with ANOTHER voice: it must change nothing, and the queue behind it must flow again.
    release();
    fake.embed = real;
    await r.talk(500);
    expect(r.snapshot().speaker).toMatchObject({ lock: 'locked' });
    await turn(r, fake, OTHER, 3_000);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
    await turn(r, fake, CALLER, 3_000);
    expect(r.sent).toHaveLength(3);
  });
});

describe('speaker lock: one other-voice utterance is one dropped turn', () => {
  const otherRig = () => started({ words: voice => (voice === CALLER ? 'caller words' : 'the video says buy now') });
  const droppedAsOther = (r: Rig): number =>
    r.logs.filter(line => line.fields?.verdict === 'other' && line.fields.continued !== true).length;

  for (const ms of [1_800, 3_000]) {
    test(`one ${ms} ms utterance does not open the question, and nothing is sent`, async () => {
      const { r, fake } = await otherRig();
      await turn(r, fake, CALLER, 4_000);
      const before = droppedAsOther(r);
      await turn(r, fake, OTHER, ms);
      expect(r.sent).toHaveLength(1);
      expect(r.snapshot().speaker?.ask).toBeUndefined();
      expect(droppedAsOther(r) - before).toBe(1);
    });
  }

  test('its audio is heard once: no window of it is embedded twice', async () => {
    const { r, fake } = await otherRig();
    await turn(r, fake, CALLER, 4_000);
    const before = fake.calls.length;
    await turn(r, fake, OTHER, 3_000);
    // 3 s of speech is at most 3 s of new audio plus the stream's margin, not the 2x-3x that re-hearing it gave.
    const seconds = fake.calls.slice(before).reduce((sum, each) => sum + each, 0);
    expect(seconds).toBeLessThan(5);
  });

  test('its seconds are its real length: a 3.5 s one stays under the 4 s bar, a 6 s one passes it', async () => {
    const short = await otherRig();
    await turn(short.r, short.fake, CALLER, 4_000);
    await turn(short.r, short.fake, OTHER, 3_500);
    expect(short.r.snapshot().speaker?.ask).toBeUndefined();
    const long = await otherRig();
    await turn(long.r, long.fake, CALLER, 4_000);
    await turn(long.r, long.fake, OTHER, 6_000);
    expect(long.r.snapshot().speaker?.ask).toBe(0);
  });

  test('two genuinely separate other-voice turns still open the question', async () => {
    const { r, fake } = await otherRig();
    await turn(r, fake, CALLER, 4_000);
    await turn(r, fake, OTHER, 3_000);
    expect(r.snapshot().speaker?.ask).toBeUndefined();
    await turn(r, fake, OTHER, 3_000);
    expect(r.snapshot().speaker?.ask).toBe(0);
  });

  test('the caller speaking right after the other voice, with no pause, is still heard', async () => {
    const { r, fake } = await otherRig();
    await turn(r, fake, CALLER, 4_000);
    fake.voice = OTHER;
    await r.talk(3_000, true);
    fake.voice = CALLER;
    await r.talk(3_000, true);
    await r.talk(1_500);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('caller words');
  });
});

describe('speaker lock: answering "me" mid-call keeps the stream going', () => {
  test('snapshots continue, the lock goes learning then locked, and the next turns settle', async () => {
    const { r, fake } = await started({ words: v => (v === CALLER ? 'tv words here' : 'owner words here') });
    // The TV is heard first and locked onto; the owner (OTHER here) is dropped until the question is answered.
    await turn(r, fake, CALLER, 4_000);
    await turn(r, fake, OTHER, 3_000);
    await turn(r, fake, OTHER, 3_000);
    expect(r.snapshot().speaker?.ask).toBe(0);
    const before = r.snapshots().length;
    r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'me' }));
    await r.talk(200);
    expect(r.snapshot().speaker).toMatchObject({ lock: 'learning' });
    await turn(r, fake, OTHER, 4_000, 'strong');
    expect(r.snapshots().length).toBeGreaterThan(before + 20);
    expect(r.snapshot().last).toMatchObject({ outcome: 'sent' });
    expect(r.snapshot().speaker?.lock).toBe('locked');
    expect(r.closes).toEqual([]);
  });
});

describe('speaker lock: stage 2, the turn as one stretch against the current print', () => {
  /** A voice whose cosine to the caller is cos(degrees). */
  const lookalike = (degrees: number): Float32Array =>
    Float32Array.of(Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0, 0);
  const lockedOnCaller = async () => {
    const made = await started({ words: () => 'please check the build' });
    await turn(made.r, made.fake, CALLER);
    expect(made.r.sent).toHaveLength(1);
    return made;
  };

  test('a lookalike that passes window by window (0.45 as a whole) is dropped when it spoke for 3 s or more', async () => {
    const { r, fake } = await lockedOnCaller();
    fake.stretchVoice = lookalike(63); // cosine 0.454: under the 0.46 bar of a long stretch
    await turn(r, fake, CALLER, 4_000);
    expect(r.sent).toHaveLength(1);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
    expect(r.snapshots().some(snapshot => snapshot.speaker?.verdict === 'other')).toBe(true);
    fake.stretchVoice = lookalike(55); // 0.57: the person on a bad line
    await turn(r, fake, CALLER, 4_000);
    expect(r.sent).toHaveLength(2);
  });

  test('a stretch of 1.5 to 3 s needs only 0.40: the same 0.454 passes at 2 s, and 0.375 does not', async () => {
    const { r, fake } = await lockedOnCaller();
    fake.stretchVoice = lookalike(63);
    await turn(r, fake, CALLER, 2_000);
    expect(r.sent).toHaveLength(2);
    fake.stretchVoice = lookalike(68); // 0.375
    await turn(r, fake, CALLER, 2_000);
    expect(r.sent).toHaveLength(2);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
  });

  test("the stretch is the caller's windows only, and a long turn embeds the last 6 s of it at most", async () => {
    const { r, fake } = await lockedOnCaller();
    const before = fake.calls.length;
    await turn(r, fake, CALLER, 10_000);
    expect(r.sent).toHaveLength(2);
    const longest = Math.max(...fake.calls.slice(before));
    expect(longest).toBeGreaterThan(5.9);
    expect(longest).toBeLessThanOrEqual(6.001);
  });

  test("a stretch that cannot be embedded is not the turn failing: the windows' verdict stands, stage 2 is skipped and a code is logged", async () => {
    const { r, fake } = await lockedOnCaller();
    fake.failStretch = true;
    const before = r.sent.length;
    await turn(r, fake, CALLER, 4_000);
    expect(r.sent).toHaveLength(before + 1);
    expect(r.snapshot().speaker).toMatchObject({ lock: 'locked', verdict: 'me' });
    expect(r.logs.some(line => line.fields?.code === 'stretch_embed_failed')).toBe(true);
    expect(r.logs.some(line => line.fields?.code === 'embed_failed')).toBe(false);
    expect(r.logs.some(line => typeof line.fields?.stage === 'number')).toBe(false);
  });

  test('a turn that was not embedded as a stretch (the caller was only learned) asks for none', async () => {
    const { r, fake } = await started();
    await turn(r, fake, CALLER, 4_000);
    // Every embed of the learning turn is a window (1.5 s at most): nothing was embedded as a stretch.
    expect(Math.max(...fake.calls)).toBeLessThanOrEqual(1.501);
  });

  test('the log says the stretch score, and nothing else of it', async () => {
    const { r, fake } = await lockedOnCaller();
    await turn(r, fake, CALLER, 4_000);
    const line = r.logs.filter(entry => typeof entry.fields?.stage === 'number').at(-1);
    expect(line?.fields?.stage).toBeCloseTo(1, 2);
    expect(JSON.stringify(r.logs)).not.toMatch(/\[\s*-?\d+\.\d+/u);
  });
});

describe('speaker lock: learning again after "me": the television does not get in', () => {
  /** The television's first host enrolled (the caller by default), its other host is dropped, and the person answers `me`. */
  const tvFirst = async () => {
    const voice = spoken();
    const made = await started(
      {
        reply: voice.reply,
        words: who => (who === THIRD ? 'tv host one' : who === OTHER ? 'tv host two' : 'owner words here'),
      },
      { ...chat, reply: 'machine' },
    );
    await turn(made.r, made.fake, THIRD); // the television talked first
    await turn(made.r, made.fake, OTHER, 3_000);
    await turn(made.r, made.fake, OTHER, 3_000);
    expect(made.r.snapshot().speaker).toMatchObject({ lock: 'locked', ask: 0 });
    await made.r.talk(1_000); // the question is said
    return { ...made, voice };
  };
  const answerMe = async (made: Awaited<ReturnType<typeof tvFirst>>) => {
    made.r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'me' }));
    await made.r.talk(1_000);
  };

  test('the machine says it, the snapshot shows learning, and the question is gone', async () => {
    const made = await tvFirst();
    await answerMe(made);
    expect(made.voice.lines.join(' ')).toContain(SPEAKER_RELEARN_SENTENCE);
    expect(made.r.snapshot().speaker).toMatchObject({ lock: 'learning' });
    expect(made.r.snapshot().speaker?.ask).toBeUndefined();
  });

  test('a stream without the machine voice says nothing (the page speaks it)', async () => {
    const fake = new FakeEmbedder();
    const { r } = await started({ speaker: fake });
    await turn(r, fake, THIRD);
    await turn(r, fake, OTHER, 3_000);
    await turn(r, fake, OTHER, 3_000);
    r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'me' }));
    await r.talk(1_000);
    expect(r.snapshot().speaker).toMatchObject({ lock: 'learning' });
  });

  test("the television's windows are not learned and its words not sent; the person, louder than the room, is learned and heard", async () => {
    const made = await tvFirst();
    const { r, fake } = made;
    await answerMe(made);
    await turn(r, fake, OTHER, 4_000); // its other host, at the level of its first: not louder than it, so not learned
    await turn(r, fake, THIRD, 4_000); // its first host: the voice thrown away
    await turn(r, fake, OTHER, 4_000);
    expect(r.sent).toHaveLength(1);
    expect(r.snapshot().speaker).toMatchObject({ lock: 'learning' });
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped' });
    await turn(r, fake, CALLER, 4_000, 'strong'); // the person, close to the microphone
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('owner words here');
    expect(r.sent.join('\n')).not.toContain('tv host two');
    expect(r.snapshot().speaker?.lock).toBe('locked');
    // Locked on the person: the television's hosts stay out, at any time after.
    await turn(r, fake, OTHER, 4_000);
    await turn(r, fake, THIRD, 4_000);
    expect(r.sent).toHaveLength(2);
  });

  test('the person was the dropped voice and talks at the same level after `me`: learned, locked, and the turn is sent', async () => {
    const made = await tvFirst();
    const { r, fake } = made;
    expect(r.sent).toHaveLength(1);
    await answerMe(made);
    // OTHER is the person's own voice (it is what opened the question), at the level it was dropped at: the same as the
    // television's. The television has been quiet for a minute, so nothing sets a bar and the person is learned.
    await r.talk(61_000);
    await turn(r, fake, OTHER, 4_000);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('tv host two');
    expect(r.snapshot().speaker).toMatchObject({ lock: 'locked', verdict: 'me' });
    // Locked on them; the thrown-away voice stays out.
    await turn(r, fake, THIRD, 4_000);
    expect(r.sent).toHaveLength(2);
    await turn(r, fake, OTHER, 4_000);
    expect(r.sent).toHaveLength(3);
  });

  test("a sentence of the television run on after the person's: only the person's words are sent", async () => {
    // What the engine heard: the person's three words in the first 3 s, then two of the television's other host.
    const timed: [string, number][] = [
      ['owner', 200],
      ['words', 1_000],
      ['here', 2_000],
      ['tv', 4_200],
      ['host', 4_800],
    ];
    const { r, fake } = await started({ timed });
    await turn(r, fake, THIRD);
    await turn(r, fake, OTHER, 3_000);
    await turn(r, fake, OTHER, 3_000);
    r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'me' }));
    await r.talk(1_000);
    const before = r.sent.length;
    fake.voice = CALLER;
    await r.talk(3_800, 'strong');
    fake.voice = OTHER;
    await r.talk(4_000, true);
    expect(r.sent).toHaveLength(before + 1);
    expect(r.sent.at(-1)).toContain('owner words here');
    expect(r.sent.at(-1)).not.toContain('host');
  });

  test('after an answer the question is not asked again for 120 s, however much of the television is heard', async () => {
    const made = await tvFirst();
    const { r, fake, voice } = made;
    await answerMe(made);
    for (let count = 0; count < 5; count += 1) {
      await turn(r, fake, count % 2 === 0 ? OTHER : THIRD, 3_000);
      expect(r.snapshot().speaker?.ask).toBeUndefined();
    }
    expect(voice.lines.join(' ').split('Someone else is talking')).toHaveLength(2); // asked once, before the answer
  });
});

describe('speaker lock: the end of a turn waits for one embed at most', () => {
  test('the last window and the stretch both start while the decode is still going', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    const fake = new FakeEmbedder();
    let hold = false;
    const { r } = await started({ speaker: fake, decode: () => (hold ? held : Promise.resolve()) });
    await turn(r, fake, CALLER);
    hold = true;
    fake.voice = CALLER;
    await r.talk(4_000, true);
    const before = fake.calls.length;
    await r.talk(1_500); // the turn ends and its decode begins; it does not answer
    expect(r.snapshot().state).toBe('working');
    const started_ = fake.calls.slice(before);
    // The turn's stretch (longer than any window) is embedded already, not after the decode.
    expect(started_.some(seconds => seconds > 1.6)).toBe(true);
    expect(r.sent).toHaveLength(1);
    release();
    await r.talk(400);
    expect(r.sent).toHaveLength(2);
  });
});
