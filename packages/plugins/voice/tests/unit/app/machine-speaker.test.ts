import { describe, expect, test } from 'bun:test';
import { installManualClock } from '@ferretry/app/testing';
import { advanceBy } from '../../support/app/clock-until.ts';
import { fitSpeakText, type ReplyState, type SampleCut, SPEAK_QUEUE_MAX } from '../../../contract/index.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import type { SpeakerEvent, SpeakerPort, SpeakRequest } from '../../../app/lib/voice-chat/ports.ts';
import { createMachineSpeaker, READING_WINDOW } from '../../../app/lib/voice-mode/machine-speaker.ts';

function rig(
  options: { state?: ReplyState | undefined; stream?: boolean; remaining?: number; position?: SampleCut } = {},
) {
  const sent: string[] = [];
  let hushes = 0;
  let interrupts = 0;
  let ids = 0;
  let remaining = options.remaining ?? 0;
  let where: SampleCut | undefined = options.position;
  let tick: (() => void) | undefined;
  let late: (() => void) | undefined;
  let lateMs: number | undefined;
  const active: boolean[] = [];
  const waits: boolean[] = [];
  const dropped: (readonly number[])[] = [];
  /** One stream; a reconnect is a new one, whose ids start again at 0. */
  const open = () => ({
    speak: (text: string) => {
      sent.push(text);
      // The stream cuts a line over one frame into several pieces, each with its own id.
      return fitSpeakText(text).map(piece => ({ id: ids++, text: piece }));
    },
    hush: () => {
      hushes += 1;
    },
    interrupt: () => {
      hushes += 1;
      interrupts += 1;
    },
    drop: (taken: readonly number[]) => void dropped.push(taken),
  });
  let stream: ReturnType<typeof open> | undefined = options.stream === false ? undefined : open();
  const speaker = createMachineSpeaker({
    stream: () => stream,
    replyState: () => ('state' in options ? options.state : 'ready'),
    player: { remainingMs: () => remaining, position: () => where },
    onActive: on => void active.push(on),
    onWaiting: on => void waits.push(on),
    after: (fn, ms) => {
      late = fn;
      lateMs = ms;
      return () => {
        late = undefined;
      };
    },
    every: fn => {
      tick = fn;
      return () => {
        tick = undefined;
      };
    },
  });
  const events: SpeakerEvent[] = [];
  const request = (segments: string[]): SpeakRequest => ({ segments, rate: 1, voice: null, language: 'en-US' });
  return {
    speaker,
    sent,
    events,
    active,
    /** What `onWaiting` was told, in order. */
    waits,
    /** The ids taken back with `drop`, one entry per call. */
    dropped,
    request,
    hushes: () => hushes,
    /** Of those, the ones that carry where the person's ears were (the person stopped it). */
    interrupts: () => interrupts,
    ticking: () => tick !== undefined,
    tick: () => tick?.(),
    /** The first-sound timer: how long it waits, and whether it is still running. */
    waitMs: () => lateMs,
    waiting: () => late !== undefined,
    timeUp: () => late?.(),
    /** Where the person's ears are, in samples into a line (16 per ms). */
    playAt: (id: number, ms: number) => {
      where = { id, samples: ms * 16 };
    },
    setRemaining: (ms: number) => {
      remaining = ms;
    },
    start: (segments: string[]) => speaker.speak(request(segments), event => void events.push(event)),
    /** The stream is lost (a reconnect is under way). */
    lose: () => {
      stream = undefined;
    },
    /** The session's next stream is open: its ids start again at 0. */
    reopen: () => {
      ids = 0;
      stream = open();
    },
  };
}

describe('the machine speaker: which word is sounding', () => {
  /** A 900 ms piece of three words, as the machine estimates it. */
  const piece = { id: 0, offset: 0, text: 'Fix the build', wordsMs: [0, 257, 514] };

  test('the player at 500 ms is on word 1, and the word ends where it ends in the text of the line', () => {
    const r = rig();
    r.start(['Fix the build']);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    r.speaker.onWords(piece);
    r.playAt(0, 500);
    expect(r.speaker.heardWord()).toEqual({ caption: 0, line: 0, word: 1, charEnd: 7 });
    r.playAt(0, 100);
    expect(r.speaker.heardWord()).toMatchObject({ word: 0, charEnd: 3 });
    r.playAt(0, 899);
    expect(r.speaker.heardWord()).toMatchObject({ word: 2, charEnd: 13 });
  });

  test('a second piece continues the same line, and a repeated caption is counted once', () => {
    const r = rig();
    r.start(['Fix the build and run the tests']);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    r.speaker.onWords(piece);
    r.speaker.onWords(piece);
    r.speaker.onWords({ id: 0, offset: 14, text: 'and run', wordsMs: [1_000, 1_300] });
    r.playAt(0, 1_100);
    expect(r.speaker.heardWord()).toMatchObject({ word: 3, charEnd: 17 });
    r.playAt(0, 1_400);
    expect(r.speaker.heardWord()).toMatchObject({ word: 4, charEnd: 21 });
  });

  test('a segment the stream cut into pieces: the mark adds the start of each piece, so it only moves forward', () => {
    const r = rig();
    const segment = Array.from({ length: 480 }, (_, index) => `word${index % 10}`).join(' ');
    const pieces = fitSpeakText(segment);
    expect(pieces.length).toBe(3);
    r.start([segment]);
    let before = 0;
    const ends: number[] = [];
    for (const [id, piece] of pieces.entries()) {
      const words = [...piece.matchAll(/\S+/gu)];
      r.speaker.onSpeech({ id, event: 'started' });
      r.speaker.onWords({ id, offset: 0, text: piece, wordsMs: words.map((_, index) => index * 100) });
      for (const word of [0, Math.floor(words.length / 2), words.length - 1]) {
        r.playAt(id, word * 100 + 1);
        const heard = r.speaker.heardWord();
        const whole = [...segment.matchAll(/\S+/gu)][before + word];
        expect(heard).toMatchObject({ caption: 0, line: id, word });
        expect(heard?.charEnd).toBe((whole?.index ?? 0) + (whole?.[0].length ?? 0));
        ends.push(heard?.charEnd ?? -1);
      }
      before += words.length;
    }
    expect(ends).toEqual([...ends].sort((a, b) => a - b));
    expect(ends.at(-1)).toBe(segment.length);
  });

  test('no word is named when nothing is being read, the line has no timings, or the player cannot say where it is', () => {
    const r = rig();
    expect(r.speaker.heardWord()).toBeUndefined();
    r.start(['Fix the build']);
    r.playAt(0, 500);
    expect(r.speaker.heardWord()).toBeUndefined();
    r.speaker.onWords({ ...piece, id: 9 });
    expect(r.speaker.heardWord()).toBeUndefined();
    r.speaker.onWords(piece);
    r.speaker.stop();
    expect(r.speaker.heardWord()).toBeUndefined();
  });
});

describe('the machine speaker', () => {
  test('sends each caption to the machine in order, reports each as its sound starts, and ends once it has been heard', () => {
    const r = rig();
    r.start(['Let me check.', 'It passes.']);
    expect(r.sent).toEqual(['Let me check.', 'It passes.']);
    expect(r.active).toEqual([true]);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    r.speaker.onSpeech({ id: 0, event: 'finished' });
    r.speaker.onSpeech({ id: 1, event: 'started' });
    r.speaker.onSpeech({ id: 1, event: 'finished' });
    r.setRemaining(900);
    expect(r.ticking()).toBe(true);
    r.tick();
    expect(r.events).toEqual([
      { type: 'segment', index: 0 },
      { type: 'segment', index: 1 },
    ]);
    r.setRemaining(0);
    r.tick();
    expect(r.events.at(-1)).toEqual({ type: 'end' });
    expect(r.active).toEqual([true, false]);
    expect(r.hushes()).toBe(0);
    expect(r.ticking()).toBe(false);
  });

  test('stop silences it: the machine is hushed, the reading hears "stopped", and nothing more is said', () => {
    const r = rig();
    r.start(['One.', 'Two.']);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    r.speaker.stop();
    expect(r.hushes()).toBe(1);
    expect(r.events.at(-1)).toEqual({ type: 'stopped' });
    expect(r.active).toEqual([true, false]);
    // A late event of the stopped reading is ignored.
    r.speaker.onSpeech({ id: 1, event: 'started' });
    r.speaker.onSpeech({ id: 1, event: 'failed', code: 'reply_voice_absent' });
    expect(r.events).toEqual([{ type: 'segment', index: 0 }, { type: 'stopped' }]);
    // Stopping with nothing playing does nothing.
    r.speaker.stop();
    expect(r.hushes()).toBe(1);
  });

  test('no stream right now (a reconnect) is not an end: the reading waits for the next stream; a machine without the reply voice is "unavailable" and sends nothing', () => {
    const none = rig({ stream: false });
    none.start(['Hello.']);
    expect(none.events).toEqual([]);
    expect(none.sent).toEqual([]);
    expect(none.active).toEqual([true]);
    none.reopen();
    none.tick();
    expect(none.sent).toEqual(['Hello.']);
    none.speaker.onSpeech({ id: 0, event: 'started' });
    none.speaker.onSpeech({ id: 0, event: 'finished' });
    none.tick();
    expect(none.events).toEqual([{ type: 'segment', index: 0 }, { type: 'end' }]);
    const absent = rig({ state: 'absent' });
    absent.start(['Hello.']);
    expect(absent.sent).toEqual([]);
    expect(absent.events).toEqual([{ type: 'error', reason: 'unavailable' }]);
  });

  test('a reply voice that is still loading takes the line (it waits for the voice rather than switching voices)', () => {
    const loading = rig({ state: 'loading' });
    loading.start(['Hello.']);
    expect(loading.sent).toEqual(['Hello.']);
    const unknown = rig({ state: undefined });
    unknown.start(['Hello.']);
    expect(unknown.sent).toEqual(['Hello.']);
  });

  test('a line refused as queue_full is offered again a second later, in order, on the same voice: nothing ends, nothing is hushed', () => {
    const r = rig();
    r.start(['One.', 'Two.', 'Three.']);
    r.speaker.onSpeech({ id: 1, event: 'failed', code: 'queue_full' });
    // The refused line never reached the queue; the one after it may have, so it is taken back and the order holds.
    expect(r.dropped).toEqual([[2]]);
    expect(r.events).toEqual([]);
    expect(r.hushes()).toBe(0);
    for (let tick = 0; tick < 9; tick += 1) r.tick();
    expect(r.sent).toEqual(['One.', 'Two.', 'Three.']);
    r.tick();
    expect(r.sent).toEqual(['One.', 'Two.', 'Three.', 'Two.', 'Three.']);
    // Each sentence is heard once: the first line, then the two offered again (ids 3 and 4).
    for (const id of [0, 3, 4]) {
      r.speaker.onSpeech({ id, event: 'started' });
      r.speaker.onSpeech({ id, event: 'finished' });
    }
    r.tick();
    expect(r.events).toEqual([
      { type: 'segment', index: 0 },
      { type: 'segment', index: 1 },
      { type: 'segment', index: 2 },
      { type: 'end' },
    ]);
    expect(r.hushes()).toBe(0);
  });

  test('a line the machine failed to make (reply_voice_failed) is skipped alone: the rest plays, nothing is hushed', () => {
    const r = rig();
    r.start(['One.', 'Two.']);
    r.speaker.onSpeech({ id: 0, event: 'failed', code: 'reply_voice_failed' });
    expect(r.events).toEqual([]);
    r.speaker.onSpeech({ id: 1, event: 'started' });
    r.speaker.onSpeech({ id: 1, event: 'finished' });
    r.tick();
    expect(r.events).toEqual([{ type: 'segment', index: 1 }, { type: 'end' }]);
    expect(r.hushes()).toBe(0);
    expect(r.dropped).toEqual([]);
    // Every line failed and nothing was heard: "failed" (never read by the device), and still no hush.
    const all = rig();
    all.start(['One.']);
    all.speaker.onSpeech({ id: 0, event: 'failed', code: 'reply_voice_failed' });
    expect(all.events).toEqual([{ type: 'error', reason: 'failed' }]);
    expect(all.hushes()).toBe(0);
    expect(all.active).toEqual([true, false]);
  });

  test('a line failed as absent or slow, before any sound, is "unavailable": the device reads it', () => {
    for (const code of ['reply_voice_absent', 'reply_voice_slow']) {
      const r = rig();
      r.start(['One.', 'Two.']);
      r.speaker.onSpeech({ id: 0, event: 'failed', code });
      expect(r.events).toEqual([{ type: 'error', reason: 'unavailable' }]);
      expect(r.hushes()).toBe(1);
      expect(r.active).toEqual([true, false]);
    }
  });

  test('a voice that goes after sound is "failed" (never read twice by the device), and the machine is hushed', () => {
    const late = rig();
    late.start(['One.', 'Two.', 'Three.']);
    late.speaker.onSpeech({ id: 0, event: 'started' });
    late.speaker.onSpeech({ id: 0, event: 'finished' });
    late.speaker.onSpeech({ id: 1, event: 'failed', code: 'reply_voice_absent' });
    expect(late.events.at(-1)).toEqual({ type: 'error', reason: 'failed' });
    expect(late.hushes()).toBe(1);
  });

  test('V3: the person’s stop says where their ears were; a reading failed is only flushed, and a new reading hushes nothing', () => {
    const stopped = rig();
    stopped.start(['One.']);
    stopped.speaker.onSpeech({ id: 0, event: 'started' });
    stopped.speaker.stop('person');
    expect([stopped.hushes(), stopped.interrupts()]).toEqual([1, 1]);
    const automatic = rig();
    automatic.start(['One.']);
    automatic.speaker.onSpeech({ id: 0, event: 'started' });
    automatic.speaker.stop();
    expect([automatic.hushes(), automatic.interrupts()]).toEqual([1, 0]);
    const replaced = rig();
    replaced.start(['First.']);
    replaced.speaker.onSpeech({ id: 0, event: 'started' });
    replaced.speaker.speak(replaced.request(['Second.']), event => void replaced.events.push(event));
    expect([replaced.hushes(), replaced.interrupts()]).toEqual([0, 0]);
    const failed = rig();
    failed.start(['One.']);
    failed.speaker.onSpeech({ id: 0, event: 'started' });
    failed.speaker.onSpeech({ id: 0, event: 'failed', code: 'reply_voice_absent' });
    expect([failed.hushes(), failed.interrupts()]).toEqual([1, 0]);
  });

  test('a new reading queues behind the one being said: nothing is hushed, and it begins whole once the one before it is over', () => {
    const r = rig();
    r.start(['First.', 'Also first.']);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    const second: SpeakerEvent[] = [];
    r.speaker.speak(r.request(['Second.']), event => void second.push(event));
    // Nothing of the second is sent, nothing is hushed, the first is not told it was stopped.
    expect(r.hushes()).toBe(0);
    expect(r.sent).toEqual(['First.', 'Also first.']);
    expect(r.events).toEqual([{ type: 'segment', index: 0 }]);
    expect(second).toEqual([]);
    // The first is said to its end; only then does the second begin, in order, and say its own events.
    r.speaker.onSpeech({ id: 0, event: 'finished' });
    r.speaker.onSpeech({ id: 1, event: 'started' });
    r.speaker.onSpeech({ id: 1, event: 'finished' });
    r.tick();
    expect(r.events.at(-1)).toEqual({ type: 'end' });
    expect(r.sent).toEqual(['First.', 'Also first.', 'Second.']);
    expect(r.hushes()).toBe(0);
    r.speaker.onSpeech({ id: 2, event: 'started' });
    expect(second).toEqual([{ type: 'segment', index: 0 }]);
    r.speaker.onSpeech({ id: 2, event: 'finished' });
    r.tick();
    expect(second.at(-1)).toEqual({ type: 'end' });
    expect(r.hushes()).toBe(0);
  });

  test('only a reading that says it restarts the one being said goes on with the same reply’s words (it adds the new ones, hushing nothing); a queued one stays behind it', () => {
    const r = rig();
    r.start(['One.', 'Two.']);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    const later: SpeakerEvent[] = [];
    r.speaker.speak(r.request(['Another block.']), event => void later.push(event));
    r.speaker.speak({ ...r.request(['One.', 'Two.', 'Three.']), restarts: true }, () => undefined);
    // The restart adds the new block to the reading being said: nothing is hushed or said twice, and the other block still waits behind it.
    expect(r.hushes()).toBe(0);
    for (const id of [0, 1]) {
      r.speaker.onSpeech({ id, event: 'started' });
      r.speaker.onSpeech({ id, event: 'finished' });
      r.tick();
    }
    expect(r.sent).toEqual(['One.', 'Two.', 'Three.']);
    expect(later).toEqual([]);
  });

  test('recovering a block of reply B while B waits behind reply A hushes nothing and REPLACES the queued B: B is said once (review 4015, round 1)', () => {
    const r = rig();
    r.speaker.speak({ ...r.request(['A one.', 'A two.']), key: 'a' }, event => void r.events.push(event));
    r.speaker.onSpeech({ id: 0, event: 'started' });
    const queuedB: SpeakerEvent[] = [];
    r.speaker.speak({ ...r.request(['B one.']), key: 'b' }, event => void queuedB.push(event));
    // A line of B failed to be made elsewhere: the reading of B asked for again, with everything of B still owed.
    const rebuilt: SpeakerEvent[] = [];
    r.speaker.speak(
      { ...r.request(['B one.', 'B two.']), key: 'b', restarts: true },
      event => void rebuilt.push(event),
    );
    expect(r.hushes()).toBe(0);
    expect(r.events.at(-1)).not.toEqual({ type: 'stopped' });
    // A is said to its end, then B once, as the rebuilt reading: the queued copy never begins.
    for (const id of [0, 1]) {
      r.speaker.onSpeech({ id, event: 'started' });
      r.speaker.onSpeech({ id, event: 'finished' });
    }
    r.tick();
    for (const id of [2, 3]) {
      r.speaker.onSpeech({ id, event: 'started' });
      r.speaker.onSpeech({ id, event: 'finished' });
    }
    r.tick();
    expect(r.sent).toEqual(['A one.', 'A two.', 'B one.', 'B two.']);
    expect(queuedB).toEqual([]);
    expect(rebuilt.at(-1)).toEqual({ type: 'end' });
  });

  test('a restart keeps the queue in order: the replaced reading stays where it was, behind the one being said and ahead of later ones', () => {
    const r = rig();
    r.speaker.speak({ ...r.request(['A.']), key: 'a' }, () => undefined);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    r.speaker.speak({ ...r.request(['B.']), key: 'b' }, () => undefined);
    r.speaker.speak({ ...r.request(['C.']), key: 'c' }, () => undefined);
    r.speaker.speak({ ...r.request(['B again.']), key: 'b', restarts: true }, () => undefined);
    for (const id of [0, 1, 2]) {
      r.speaker.onSpeech({ id, event: 'started' });
      r.speaker.onSpeech({ id, event: 'finished' });
      r.tick();
    }
    expect(r.sent).toEqual(['A.', 'B again.', 'C.']);
  });

  test('a later failure in the same reply goes on from the first unheard block: what was already submitted is never submitted twice (review 4015, round 2)', () => {
    const r = rig();
    r.speaker.speak({ ...r.request(['Block one.', 'Block two.']), key: 'b' }, event => void r.events.push(event));
    // The first recovered block is heard to its end, the second begins...
    r.speaker.onSpeech({ id: 0, event: 'started' });
    r.speaker.onSpeech({ id: 0, event: 'finished' });
    r.tick();
    const later: SpeakerEvent[] = [];
    r.speaker.onSpeech({ id: 1, event: 'started' });
    // ...and a third block of the same reply fails live: the words are asked for again with it added, restarting the reading.
    r.speaker.speak(
      { ...r.request(['Block one.', 'Block two.', 'Block three.']), key: 'b', restarts: true },
      event => void later.push(event),
    );
    expect(r.hushes()).toBe(0);
    r.speaker.onSpeech({ id: 1, event: 'finished' });
    r.tick();
    r.speaker.onSpeech({ id: 2, event: 'started' });
    r.speaker.onSpeech({ id: 2, event: 'finished' });
    r.tick();
    expect(r.sent).toEqual(['Block one.', 'Block two.', 'Block three.']);
    expect(later.at(-1)).toEqual({ type: 'end' });
  });

  test('a restart whose words are not an extension of the reading being said still takes its place, from the start', () => {
    const r = rig();
    r.speaker.speak({ ...r.request(['One.', 'Two.']), key: 'b' }, () => undefined);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    r.speaker.speak({ ...r.request(['Other words.']), key: 'b', restarts: true }, () => undefined);
    expect(r.hushes()).toBe(1);
    expect(r.sent).toEqual(['One.', 'Two.', 'Other words.']);
  });

  test('a stop is for everything the voice had to say: the queued readings go with the one being said', () => {
    const r = rig();
    r.start(['First.']);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    const second: SpeakerEvent[] = [];
    r.speaker.speak(r.request(['Second.']), event => void second.push(event));
    r.speaker.speak(r.request(['Third.']), event => void second.push(event));
    r.speaker.stop('person');
    expect([r.hushes(), r.interrupts()]).toEqual([1, 1]);
    expect(r.events.at(-1)).toEqual({ type: 'stopped' });
    r.tick();
    r.speaker.onSpeech({ id: 1, event: 'started' });
    expect(r.sent).toEqual(['First.']);
    expect(second).toEqual([]);
  });

  test('a queued reading with nothing to say, or while the voice is gone, never strands the ones behind it', () => {
    const r = rig();
    r.start(['First.']);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    const empty: SpeakerEvent[] = [];
    const third: SpeakerEvent[] = [];
    r.speaker.speak(r.request(['  ']), event => void empty.push(event));
    r.speaker.speak(r.request(['Third.']), event => void third.push(event));
    r.speaker.onSpeech({ id: 0, event: 'finished' });
    r.tick();
    expect(empty).toEqual([{ type: 'error', reason: 'unavailable' }]);
    expect(r.sent).toEqual(['First.', 'Third.']);
  });

  test('a reading still being said when the stream ends goes on in the next stream, and the reading queued behind it follows, in order', () => {
    const r = rig();
    r.start(['One two.', 'Three four.']);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    r.speaker.onSpeech({ id: 0, event: 'finished' });
    const second: SpeakerEvent[] = [];
    r.speaker.speak(r.request(['Next block.']), event => void second.push(event));
    // The stream is lost with the second caption still unsaid.
    r.speaker.onStreamCut({ through: 0 });
    r.lose();
    r.tick();
    r.reopen();
    r.tick();
    // The next stream is handed what was not heard of the first reading (not the part already said), and nothing was hushed.
    expect(r.sent).toEqual(['One two.', 'Three four.', 'Three four.']);
    expect(r.hushes()).toBe(0);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    r.speaker.onSpeech({ id: 0, event: 'finished' });
    r.tick();
    expect(r.events.at(-1)).toEqual({ type: 'end' });
    // Then the queued reading, in that same stream.
    expect(r.sent.at(-1)).toBe('Next block.');
    expect(second).toEqual([]);
    r.speaker.onSpeech({ id: 1, event: 'started' });
    expect(second).toEqual([{ type: 'segment', index: 0 }]);
  });
});

/** The device's own voice: records what it is asked to say. */
function device(): SpeakerPort & { said: SpeakRequest[]; stops: number } {
  const port = {
    said: [] as SpeakRequest[],
    stops: 0,
    supported: true,
    voices: () => [{ id: 'd', name: 'Device', lang: 'en-US', local: true, isDefault: true }],
    unlock: () => undefined,
    speak(request: SpeakRequest) {
      port.said.push(request);
    },
    stop() {
      port.stops += 1;
    },
  };
  return port;
}

describe('the read-aloud controller with the machine voice attached', () => {
  const reply = '<voice>Let me check.</voice>\n\nSome detail the screen shows.';

  test('a reading goes to the machine, with no device voice needed, and says the text stays on the machine', () => {
    const port = device();
    const none: SpeakerPort = { ...port, voices: () => [] };
    const controller = createReadAloud({ speaker: none });
    expect(controller.supported).toBe(true);
    const r = rig();
    controller.attach(r.speaker);
    controller.read('k', reply);
    expect(r.sent).toEqual(['Let me check.']);
    expect(controller.getState().status).toBe('reading');
    expect(controller.getState().voiceNote).toBeNull();
    r.speaker.onSpeech({ id: 0, event: 'started' });
    r.speaker.onSpeech({ id: 0, event: 'finished' });
    r.tick();
    expect(controller.getState().status).toBe('finished');
  });

  test('a machine without the reply voice hands the same words to the device voice', () => {
    const port = device();
    const controller = createReadAloud({ speaker: port });
    const r = rig({ state: 'absent' });
    controller.attach(r.speaker);
    controller.read('k', reply);
    expect(r.sent).toEqual([]);
    expect(port.said).toHaveLength(1);
    expect(port.said[0]?.segments).toEqual(['Let me check.']);
    expect(controller.getState().status).toBe('reading');
  });

  test('a machine voice that is gone on the first line falls back once, and stop then silences the device voice', () => {
    const port = device();
    const controller = createReadAloud({ speaker: port });
    const r = rig();
    controller.attach(r.speaker);
    controller.read('k', reply);
    r.speaker.onSpeech({ id: 0, event: 'failed', code: 'reply_voice_absent' });
    expect(port.said).toHaveLength(1);
    controller.stop();
    expect(port.stops).toBeGreaterThan(0);
    expect(controller.getState().status).toBe('stopped');
  });

  test('a refused first line is never read by the device: queue_full is offered again, reply_voice_failed is skipped', () => {
    for (const code of ['queue_full', 'reply_voice_failed']) {
      const port = device();
      const controller = createReadAloud({ speaker: port });
      const r = rig();
      controller.attach(r.speaker);
      controller.read('k', reply);
      r.speaker.onSpeech({ id: 0, event: 'failed', code });
      expect(port.said).toEqual([]);
      expect(controller.getState().status).toBe(code === 'queue_full' ? 'reading' : 'failed');
    }
  });

  test('a long reading is handed to the machine a window at a time, never all at once', () => {
    const controller = createReadAloud({ speaker: device() });
    const r = rig();
    controller.attach(r.speaker);
    const long = Array.from({ length: 24 }, (_, index) => `<voice>Sentence number ${index}.</voice>`).join('\n\n');
    controller.read('k', long);
    expect(r.sent.length).toBe(READING_WINDOW);
    // A line made makes room for the next.
    r.speaker.onSpeech({ id: 0, event: 'started' });
    r.speaker.onSpeech({ id: 0, event: 'finished' });
    expect(r.sent.length).toBe(READING_WINDOW + 1);
  });

  test('a line failing after it was heard is skipped, and the device does not read it again', () => {
    const port = device();
    const controller = createReadAloud({ speaker: port });
    const r = rig();
    controller.attach(r.speaker);
    controller.read('k', reply);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    r.speaker.onSpeech({ id: 0, event: 'failed', code: 'reply_voice_failed' });
    expect(port.said).toEqual([]);
    expect(controller.getState().status).toBe('finished');
  });

  test('stop (the person’s, or barge-in) hushes the machine', () => {
    const controller = createReadAloud({ speaker: device() });
    const r = rig();
    controller.attach(r.speaker);
    controller.read('k', reply);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    controller.stop();
    expect(r.hushes()).toBe(1);
    expect(controller.getState().status).toBe('stopped');
  });

  test('detaching (voice mode ended) stops the reading, and the device voice is the reader again', () => {
    const port = device();
    const controller = createReadAloud({ speaker: port });
    const r = rig();
    controller.attach(r.speaker);
    controller.read('k', reply);
    controller.attach(null);
    expect(r.hushes()).toBe(1);
    expect(controller.getState().status).toBe('stopped');
    controller.read('k2', reply);
    expect(port.said).toHaveLength(1);
  });

  test('with no device voice and no machine voice attached nothing changes: the reading is unavailable', () => {
    const controller = createReadAloud({ speaker: { ...device(), voices: () => [] } });
    controller.read('k', reply);
    expect(controller.getState().status).toBe('unavailable');
  });

  test('a machine that cannot begin, with no device voice either, is unavailable and says so', () => {
    const controller = createReadAloud({ speaker: { ...device(), voices: () => [] } });
    const r = rig({ state: 'absent' });
    controller.attach(r.speaker);
    controller.read('k', reply);
    expect(controller.getState().status).toBe('unavailable');
  });
});

describe('the machine speaker on its own clock', () => {
  test('has no device voices to offer, nothing to unlock, and ends a finished reading on a real timer', async () => {
    const clock = installManualClock();
    const events: SpeakerEvent[] = [];
    const speaker = createMachineSpeaker({
      stream: () => ({
        speak: text => [{ id: 0, text }],
        hush: () => undefined,
        interrupt: () => undefined,
        drop: () => undefined,
      }),
      replyState: () => 'ready',
      player: { remainingMs: () => 0 },
    });
    expect(speaker.voices()).toEqual([]);
    expect(speaker.unlock()).toBeUndefined();
    speaker.speak({ segments: ['Hello.'], rate: 1, voice: null, language: 'en-US' }, event => void events.push(event));
    speaker.onSpeech({ id: 0, event: 'started' });
    speaker.onSpeech({ id: 0, event: 'finished' });
    await advanceBy(clock, 250);
    clock.restore();
    expect(events.at(-1)).toEqual({ type: 'end' });
  });
});

describe('the machine speaker when no sound ever starts', () => {
  test("a reading with no first sound for 9 s is still the machine's: told waiting at 1.5 s, never an error, never hushed", () => {
    const r = rig();
    r.start(['Let me check.']);
    expect(r.waitMs()).toBe(1_500);
    expect(r.waits).toEqual([]);
    r.timeUp();
    expect(r.waits).toEqual([true]);
    // Nine seconds on, nothing has switched: no error, no hush, the machine still holds the reading.
    expect(r.events).toEqual([]);
    expect(r.hushes()).toBe(0);
    expect(r.active).toEqual([true]);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    expect(r.waits).toEqual([true, false]);
    expect(r.events).toEqual([{ type: 'segment', index: 0 }]);
  });

  test('a sound that comes in time is never called waiting, and the end or a stop of a waiting reading clears it', () => {
    const quick = rig();
    quick.start(['One.']);
    quick.speaker.onSpeech({ id: 0, event: 'started' });
    expect(quick.waits).toEqual([]);
    const stopped = rig();
    stopped.start(['Two.']);
    stopped.timeUp();
    stopped.speaker.stop('automatic');
    expect(stopped.waits).toEqual([true, false]);
    const refused = rig();
    refused.start(['Three.']);
    refused.timeUp();
    refused.speaker.onSpeech({ id: 0, event: 'failed', code: 'reply_voice_failed' });
    expect(refused.waits).toEqual([true, false]);
  });

  test('the limit stops once sound has started, and a stopped reading never fires it', () => {
    const r = rig();
    r.start(['One.']);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    expect(r.waiting()).toBe(false);
    r.speaker.onSpeech({ id: 0, event: 'finished' });
    r.tick();
    const other = rig();
    other.start(['Two.']);
    other.speaker.stop('automatic');
    expect(other.waiting()).toBe(false);
  });
});

describe('the machine speaker when the stream has ended', () => {
  test('a stream that takes no line (it is over, not yet replaced) is not an end: the reading goes to the next stream', () => {
    const events: SpeakerEvent[] = [];
    const active: boolean[] = [];
    let tick: (() => void) | undefined;
    const quiet = { hush: () => undefined, interrupt: () => undefined, drop: () => undefined };
    const over = { ...quiet, speak: () => [] };
    const next = { ...quiet, speak: (text: string) => [{ id: 0, text }] };
    let stream: typeof over | typeof next = over;
    const speaker = createMachineSpeaker({
      stream: () => stream,
      replyState: () => 'ready',
      player: { remainingMs: () => 0 },
      onActive: on => void active.push(on),
      every: fn => {
        tick = fn;
        return () => {
          tick = undefined;
        };
      },
      after: () => () => undefined,
    });
    speaker.speak({ segments: ['Hello.'], rate: 1, voice: null, language: 'en-US' }, event => void events.push(event));
    expect(events).toEqual([]);
    expect(active).toEqual([true]);
    stream = next;
    tick?.();
    speaker.onSpeech({ id: 0, event: 'started' });
    speaker.onSpeech({ id: 0, event: 'finished' });
    tick?.();
    expect(events).toEqual([{ type: 'segment', index: 0 }, { type: 'end' }]);
  });

  test('a reading across a reconnect: what was heard is not said again, the line the ears were in goes on from the next word', () => {
    const r = rig({ remaining: 500 });
    r.start(['Fix the build now.', 'Then run it.']);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    r.speaker.onWords({ id: 0, offset: 0, text: 'Fix the build now.', wordsMs: [0, 200, 400, 600] });
    // The ears are on "build" when the stream is lost.
    r.playAt(0, 450);
    r.tick();
    r.lose();
    r.tick();
    expect(r.events).toEqual([{ type: 'segment', index: 0 }]);
    r.reopen();
    r.tick();
    expect(r.sent.slice(2)).toEqual(['now.', 'Then run it.']);
    // The next stream's ids start at 0 again.
    r.setRemaining(0);
    for (const id of [0, 1]) {
      r.speaker.onSpeech({ id, event: 'started' });
      r.speaker.onSpeech({ id, event: 'finished' });
    }
    r.tick();
    expect(r.events).toEqual([{ type: 'segment', index: 0 }, { type: 'segment', index: 1 }, { type: 'end' }]);
    expect(r.hushes()).toBe(0);
  });

  test('two seconds of sound are here before they play: the caption shown is the one the ears are in, not the one that arrived', () => {
    const r = rig({ remaining: 2_000 });
    r.start(['One.', 'Two.', 'Three.']);
    r.speaker.onSpeech({ id: 0, event: 'started' });
    r.playAt(0, 100);
    for (const id of [1, 2]) r.speaker.onSpeech({ id, event: 'started' });
    r.tick();
    expect(r.events).toEqual([{ type: 'segment', index: 0 }]);
    r.playAt(1, 0);
    r.tick();
    expect(r.events).toHaveLength(1);
    r.playAt(1, 10);
    r.tick();
    r.tick();
    expect(r.events.slice(1)).toEqual([{ type: 'segment', index: 1 }]);
    // The last one played out between two looks: it is named all the same, before the end.
    for (const id of [0, 1, 2]) r.speaker.onSpeech({ id, event: 'finished' });
    r.setRemaining(0);
    r.tick();
    expect(r.events.slice(2)).toEqual([{ type: 'segment', index: 2 }, { type: 'end' }]);
  });

  test('the connection drops with later lines already here: nothing is said twice and nothing is left out', () => {
    const r = rig({ remaining: 2_000 });
    r.start(['Fix the build now.', 'Then run it.', 'Then stop.']);
    r.speaker.onWords({ id: 0, offset: 0, text: 'Fix the build now.', wordsMs: [0, 200, 400, 600] });
    for (const id of [0, 1]) {
      r.speaker.onSpeech({ id, event: 'started' });
      r.speaker.onSpeech({ id, event: 'finished' });
    }
    r.playAt(0, 450);
    r.tick();
    // The player had the end of line 0 and all of line 1 in store; the stream says where the ears really were.
    r.speaker.onStreamCut({ through: -1, into: { id: 0, samples: 450 * 16 } });
    r.lose();
    r.tick();
    r.reopen();
    r.tick();
    expect(r.sent.slice(3)).toEqual(['now.', 'Then run it.', 'Then stop.']);
  });

  test('a reading handed to a retry that closed before it opened is said by the stream after it, once', () => {
    const r = rig();
    r.start(['One.', 'Two.']);
    r.lose();
    r.tick();
    // The first retry takes the lines and closes before it opens: none of them is heard.
    r.reopen();
    r.tick();
    r.lose();
    r.tick();
    r.reopen();
    r.tick();
    expect(r.sent).toEqual(['One.', 'Two.', 'One.', 'Two.', 'One.', 'Two.']);
    for (const id of [0, 1]) {
      r.speaker.onSpeech({ id, event: 'started' });
      r.speaker.onSpeech({ id, event: 'finished' });
    }
    r.tick();
    expect(r.events).toEqual([{ type: 'segment', index: 0 }, { type: 'segment', index: 1 }, { type: 'end' }]);
  });

  test('a reading waiting for a stream when the voice goes is read by the device', () => {
    let state: ReplyState = 'ready';
    const port = device();
    const controller = createReadAloud({ speaker: port });
    let tick: (() => void) | undefined;
    const speaker = createMachineSpeaker({
      stream: () => undefined,
      replyState: () => state,
      player: { remainingMs: () => 0 },
      every: fn => {
        tick = fn;
        return () => {
          tick = undefined;
        };
      },
      after: () => () => undefined,
    });
    controller.attach(speaker);
    controller.read('k', '<voice>Let me check.</voice>');
    tick?.();
    expect(port.said).toEqual([]);
    state = 'absent';
    tick?.();
    expect(port.said[0]?.segments).toEqual(['Let me check.']);
  });
});

describe('a long reading on a busy machine', () => {
  /**
   * The machine's queue as the daemon keeps it: up to SPEAK_QUEUE_MAX lines wait, one more is refused `queue_full` (the refusal
   * reaches the phone after the lines before it), and each step the first waiting line is made and played.
   */
  function busyMachine(liveAhead: number) {
    const waiting: number[] = [];
    const texts = new Map<number, string>();
    const refusals: number[] = [];
    const played: string[] = [];
    let ids = 0;
    let tick: (() => void) | undefined;
    const stream = {
      speak: (text: string) =>
        fitSpeakText(text).map(piece => {
          const id = ids++;
          texts.set(id, piece);
          if (waiting.length >= SPEAK_QUEUE_MAX) refusals.push(id);
          else waiting.push(id);
          return { id, text: piece };
        }),
      drop: (taken: readonly number[]) => {
        for (const id of taken) if (waiting.includes(id)) waiting.splice(waiting.indexOf(id), 1);
      },
      hush: () => undefined,
      interrupt: () => undefined,
    };
    for (let line = 0; line < liveAhead; line += 1) stream.speak(`Live line ${line}.`);
    const speaker = createMachineSpeaker({
      stream: () => stream,
      replyState: () => 'ready',
      player: { remainingMs: () => 0 },
      every: fn => {
        tick = fn;
        return () => {
          tick = undefined;
        };
      },
      after: () => () => undefined,
    });
    /** One step of the machine: refusals arrive, the first waiting line is made and played, and a tick passes. */
    const step = (): void => {
      for (const id of refusals.splice(0)) speaker.onSpeech({ id, event: 'failed', code: 'queue_full' });
      const id = waiting.shift();
      if (id !== undefined) {
        played.push(texts.get(id) ?? '');
        speaker.onSpeech({ id, event: 'started' });
        speaker.onSpeech({ id, event: 'finished' });
      }
      tick?.();
    };
    return { speaker, step, played };
  }

  /** 70 short sentences, about 840 characters: within one minute's reading. */
  const sentences = Array.from({ length: 70 }, (_, index) => `Item ${index} ok.`);
  const markdown = sentences.map(sentence => `<voice>${sentence}</voice>`).join('\n\n');

  for (const [name, liveAhead] of [
    ['on an idle machine', 0],
    ['queued behind live speech', 60],
  ] as const) {
    test(`70 sentences ${name}: every sentence is heard once, in order, on the machine, and the reading finishes`, () => {
      const port = device();
      const controller = createReadAloud({ speaker: port });
      const machine = busyMachine(liveAhead);
      controller.attach(machine.speaker);
      controller.read('k', markdown);
      expect(controller.getState().segments).toEqual(sentences);
      for (let step = 0; step < 2_000 && controller.getState().status === 'reading'; step += 1) machine.step();
      expect(machine.played.filter(text => text.startsWith('Item'))).toEqual(sentences);
      expect(port.said).toEqual([]);
      expect(controller.getState().status).toBe('finished');
    });
  }
});
