import { describe, expect, test } from 'bun:test';
import type { PluginSocketListeners } from '@ferretry/kernel/manifest';
import {
  decodeSpeakFrame,
  framesFor,
  REPLY_AUDIO_SAMPLES,
  SPEAK_FRAME_BYTES,
  type StreamSnapshot,
  UNIT_SAMPLES,
} from '../../../contract/index.ts';
import { createReplyPlayer, PLAYBACK_LEAD_S, type PlayerContext } from '../../../app/lib/stream/reply-player.ts';
import { createLiveLines } from '../../../app/lib/voice-mode/live-lines.ts';
import { createMachineSpeaker } from '../../../app/lib/voice-mode/machine-speaker.ts';
import {
  openVoiceStream,
  type ReplyPlayer,
  type VoiceStreamEvents,
  type VoiceStreamHandle,
} from '../../../app/lib/stream/voice-stream.ts';
import type { SpeakerEvent } from '../../../app/lib/voice-chat/ports.ts';
import { downUnit } from '../../support/app/stream-wire.ts';
import { nextTurn } from '../../support/turns.ts';

/**
 * A reconnect inside the 150 ms playback lead. The real stream hands a line's packets to the player (`started`) long before the
 * player sounds them; if the socket drops in that gap, nobody heard the line, and the replacement stream must be given it again.
 * The reading and the live lines are wired to the real stream exactly as the voice-mode panel wires them.
 */

const NONCE = 'bbbbbbbbbbbbbbbb';
const unit = (patch: Partial<StreamSnapshot>): Uint8Array =>
  downUnit(
    { nonce: NONCE, ...patch },
    Array.from({ length: framesFor(patch.audio?.samples ?? 0) }, () => new Uint8Array(160).fill(5)),
  );

/** A player whose ears the test moves; like the real one, a stop forgets everything. */
function fakePlayer() {
  const state: { at: { id: number; samples: number } | undefined; remaining: number } = {
    at: undefined,
    remaining: 0,
  };
  const player: ReplyPlayer = {
    play: () => {
      // The sound is scheduled 150 ms ahead: nothing has been heard of it yet.
      state.remaining = 350;
    },
    position: () => state.at,
    stop: () => {
      state.at = undefined;
      state.remaining = 0;
    },
    remainingMs: () => state.remaining,
    close: () => undefined,
  };
  return { player, state };
}

/** Streams the way the panel opens them: each opens a socket whose frames and listeners the test holds; the newest is the shared one. */
function session(
  sinks: {
    onSpeech: VoiceStreamEvents['onSpeech'];
    onHeardCut: VoiceStreamEvents['onHeardCut'];
    onLineWords?: VoiceStreamEvents['onLineWords'];
  },
  real?: ReplyPlayer,
) {
  const fake = fakePlayer();
  const state = fake.state;
  const player = real ?? fake.player;
  let current: VoiceStreamHandle | undefined;
  const opened: { sent: (string | Uint8Array)[]; listeners: PluginSocketListeners }[] = [];
  const open = (): void => {
    const sent: (string | Uint8Array)[] = [];
    const slot = { sent, listeners: undefined as unknown as PluginSocketListeners };
    opened.push(slot);
    const client = {
      socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
        slot.listeners = given;
        return { send: (frame: string | Uint8Array) => void sent.push(frame), close: () => undefined };
      },
    };
    current = openVoiceStream(
      client,
      { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test', reply: 'machine' },
      // A microphone that is never heard from and never fails: a failed one would end the stream before the test drops it.
      { start: async () => undefined, setMuted: () => undefined, stop: () => undefined },
      {
        onSnapshot: () => undefined,
        onWords: () => undefined,
        onEnded: () => {
          current = undefined;
        },
        onMicFailed: () => undefined,
        ...sinks,
      },
      { player },
    );
    slot.listeners.onOpen?.();
  };
  return {
    open,
    player: state,
    playerView: player,
    stream: () => current,
    /** The speak frames the nth stream sent, as the machine would read them. */
    spoken: (nth: number) =>
      (opened[nth]?.sent ?? [])
        .filter((frame): frame is string => typeof frame === 'string' && frame.length === SPEAK_FRAME_BYTES)
        .map(frame => decodeSpeakFrame(frame))
        .map(frame => ('text' in frame ? frame.text : '')),
    /** The machine's sound for a line reaches the page. */
    sound: (nth: number, snapshot: Partial<StreamSnapshot>) => opened[nth]?.listeners.onFrame?.(unit(snapshot)),
    drop: (nth: number) => opened[nth]?.listeners.onClose?.('lost', 1006),
  };
}

function reading(real?: ReplyPlayer) {
  let tick: (() => void) | undefined;
  const events: SpeakerEvent[] = [];
  const holder: { speaker?: ReturnType<typeof createMachineSpeaker> } = {};
  const s = session(
    {
      onSpeech: event => holder.speaker?.onSpeech(event),
      onHeardCut: heard => holder.speaker?.onStreamCut(heard),
      onLineWords: words => holder.speaker?.onWords(words),
    },
    real,
  );
  holder.speaker = createMachineSpeaker({
    stream: s.stream,
    replyState: () => 'ready',
    player: s.playerView,
    every: fn => {
      tick = fn;
      return () => {
        tick = undefined;
      };
    },
    after: () => () => undefined,
  });
  holder.speaker.speak({ segments: ['One two three.'], rate: 1, voice: null, language: 'en-US' }, event =>
    events.push(event),
  );
  return { s, events, tick: () => tick?.() };
}

describe('a reconnect inside the playback lead (the reading)', () => {
  test('a line whose sound was only scheduled is said again by the replacement stream, and the reading does not end', () => {
    const r = reading();
    r.s.open();
    r.tick();
    expect(r.s.spoken(0)).toEqual(['One two three.']);
    r.s.sound(0, { reply: 'ready', audio: { id: 0, samples: REPLY_AUDIO_SAMPLES, last: true } });
    // The socket drops before the first sample sounds: the ears are at the very start of the line.
    r.s.player.at = { id: 0, samples: 0 };
    r.s.drop(0);
    r.tick();
    expect(r.events.map(event => event.type)).not.toContain('end');
    r.s.open();
    r.tick();
    r.tick();
    expect(r.s.spoken(1)).toEqual(['One two three.']);
    r.s.sound(1, { reply: 'ready', audio: { id: 0, samples: REPLY_AUDIO_SAMPLES, last: true } });
    r.s.player.at = { id: 0, samples: 24000 };
    r.s.player.remaining = 0;
    r.tick();
    expect(r.events.map(event => event.type)).toContain('end');
  });

  test('a line heard to its end before the drop is not said again', () => {
    const r = reading();
    r.s.open();
    r.tick();
    r.s.sound(0, { reply: 'ready', audio: { id: 0, samples: REPLY_AUDIO_SAMPLES, last: true } });
    r.s.player.at = { id: 0, samples: 24000 };
    r.s.player.remaining = 0;
    r.s.drop(0);
    r.s.open();
    r.tick();
    r.tick();
    expect(r.s.spoken(1)).toEqual([]);
    expect(r.events.map(event => event.type)).toContain('end');
  });

  test('a line heard in part goes on from the word after the last one heard', () => {
    const r = reading();
    r.s.open();
    r.tick();
    r.s.sound(0, {
      reply: 'ready',
      audio: { id: 0, samples: REPLY_AUDIO_SAMPLES, last: false },
      line: { id: 0, offset: 0, total: 14, text: 'One two three.', wordsMs: [0, 500, 1000] },
    });
    // The rest of the line's 1.6 s of sound arrives too.
    for (let unit = 1; unit < 8; unit += 1)
      r.s.sound(0, { reply: 'ready', audio: { id: 0, samples: REPLY_AUDIO_SAMPLES, last: unit === 7 } });
    // 600 ms into the line: "two" is sounding.
    r.s.player.at = { id: 0, samples: 600 * 16 };
    r.s.player.remaining = 900;
    r.s.drop(0);
    r.s.open();
    r.tick();
    r.tick();
    expect(r.s.spoken(1)).toEqual(['three.']);
  });
});

function live(real?: ReplyPlayer) {
  let tick: (() => void) | undefined;
  const holder: { lines?: ReturnType<typeof createLiveLines> } = {};
  const s = session(
    {
      onSpeech: event => holder.lines?.onSpeech(event),
      onHeardCut: heard => holder.lines?.onStreamCut(heard),
      onLineWords: words => holder.lines?.onWords(words),
    },
    real,
  );
  const make = () =>
    createLiveLines({
      stream: s.stream,
      replyState: () => 'ready',
      player: s.playerView,
      every: fn => {
        tick = fn;
        return () => {
          tick = undefined;
        };
      },
      after: () => () => undefined,
    });
  holder.lines = make();
  return { s, holder, make, tick: () => tick?.() };
}

describe('a reconnect inside the playback lead (a live line)', () => {
  test('a line only scheduled is carried to the next stream, not told played', () => {
    const l = live();
    l.s.open();
    const told: string[] = [];
    expect(l.holder.lines?.say({ id: 'a', text: 'Checking the build.', kind: 'first' }, o => told.push(o))).toBe(true);
    expect(l.s.spoken(0)).toEqual(['Checking the build.']);
    l.s.sound(0, { reply: 'ready', audio: { id: 0, samples: REPLY_AUDIO_SAMPLES, last: true } });
    l.s.player.at = { id: 0, samples: 0 };
    l.s.drop(0);
    l.tick();
    expect(told).toEqual([]);
    // The panel's reopen: the old lines hand over what is pending, the new stream's lines adopt it.
    const pending = l.holder.lines?.takePending() ?? [];
    expect(pending.map(each => each.line.text)).toEqual(['Checking the build.']);
    l.holder.lines?.dispose();
    l.s.open();
    l.holder.lines = l.make();
    l.holder.lines.adopt(pending);
    expect(l.s.spoken(1)).toEqual(['Checking the build.']);
    expect(told).toEqual([]);
  });

  test('a line heard to its end before the drop is told played', () => {
    const l = live();
    l.s.open();
    const told: string[] = [];
    l.holder.lines?.say({ id: 'a', text: 'Done.', kind: 'first' }, o => told.push(o));
    l.s.sound(0, { reply: 'ready', audio: { id: 0, samples: REPLY_AUDIO_SAMPLES, last: true } });
    l.s.player.at = { id: 0, samples: 24000 };
    l.s.player.remaining = 0;
    l.s.drop(0);
    expect(told).toEqual(['played']);
    expect(l.holder.lines?.takePending()).toEqual([]);
  });
});

/**
 * The REAL reply player on an audio clock the test holds, with a decoder that answers only when the test lets it: the player decodes
 * asynchronously and sounds each piece 150 ms after it is scheduled, so what was heard is what the player itself says, never a fake.
 */
function realPlayer() {
  const clock = { time: 10 };
  const scheduled: number[] = [];
  const context: PlayerContext = {
    get currentTime() {
      return clock.time;
    },
    state: 'running',
    destination: {},
    resume: async () => undefined,
    close: async () => undefined,
    createBuffer: (_channels, length, rate) => ({ duration: length / rate, copyToChannel: () => undefined }),
    createBufferSource: () => ({
      buffer: undefined,
      connect: () => undefined,
      onended: null,
      start: at => void scheduled.push(at),
      stop: () => undefined,
    }),
  };
  /** Packets waiting to be decoded: each is answered when the test calls `decode`. */
  const waiting: (() => void)[] = [];
  const player = createReplyPlayer(context, async () => ({
    engine: 'wasm',
    decode: () => new Promise<Float32Array>(resolve => waiting.push(() => resolve(new Float32Array(UNIT_SAMPLES)))),
    close: () => undefined,
  }));
  /** Lets every packet handed over so far be decoded and scheduled. */
  const decode = async (): Promise<void> => {
    for (let round = 0; round < 40; round += 1) {
      for (const answer of waiting.splice(0)) answer();
      await nextTurn();
    }
  };
  /** Moves the audio clock to `ms` after the first piece was scheduled to sound. */
  const at = (ms: number): void => {
    clock.time = (scheduled[0] ?? clock.time) + ms / 1000;
  };
  return { player, clock, scheduled, decode, at };
}

/** "One two three." with "three" starting at 300 ms: the first 200 ms unit holds "One" and "two" only. */
const THREE_WORDS: NonNullable<StreamSnapshot['line']> = {
  id: 0,
  offset: 0,
  total: 14,
  text: 'One two three.',
  wordsMs: [0, 100, 300],
};

describe('a drop after the sound drained, before the rest of the line arrived (the real player)', () => {
  test('the reading goes on from the word after the last heard', async () => {
    const p = realPlayer();
    const r = reading(p.player);
    r.s.open();
    r.tick();
    expect(r.s.spoken(0)).toEqual(['One two three.']);
    r.s.sound(0, { reply: 'ready', audio: { id: 0, samples: REPLY_AUDIO_SAMPLES, last: false }, line: THREE_WORDS });
    await p.decode();
    expect(p.scheduled.length).toBeGreaterThan(0);
    // The whole first unit was heard ("One two") and the link died before "three." arrived; the drop is noticed late.
    p.at(400);
    r.tick();
    r.s.drop(0);
    r.s.open();
    r.tick();
    r.tick();
    expect(r.s.spoken(1)).toEqual(['three.']);
    expect(r.events.map(event => event.type)).not.toContain('end');
  });

  test('the live line goes on from the word after the last heard, and is not told played', async () => {
    const p = realPlayer();
    const l = live(p.player);
    l.s.open();
    const told: string[] = [];
    l.holder.lines?.say({ id: 'a', text: 'One two three.', kind: 'first' }, o => told.push(o));
    l.s.sound(0, { reply: 'ready', audio: { id: 0, samples: REPLY_AUDIO_SAMPLES, last: false }, line: THREE_WORDS });
    await p.decode();
    p.at(400);
    l.tick();
    l.s.drop(0);
    expect(told).toEqual([]);
    const pending = l.holder.lines?.takePending() ?? [];
    expect(pending.map(each => each.line.text)).toEqual(['three.']);
    l.holder.lines?.dispose();
    l.s.open();
    l.holder.lines = l.make();
    l.holder.lines.adopt(pending);
    expect(l.s.spoken(1)).toEqual(['three.']);
    expect(told).toEqual([]);
  });

  test('a line whose last sound arrived and was all heard is not said again', async () => {
    const p = realPlayer();
    const r = reading(p.player);
    r.s.open();
    r.tick();
    r.s.sound(0, { reply: 'ready', audio: { id: 0, samples: REPLY_AUDIO_SAMPLES, last: true }, line: THREE_WORDS });
    await p.decode();
    p.at(400);
    r.tick();
    expect(r.events.map(event => event.type)).toContain('end');
    r.s.drop(0);
    r.s.open();
    r.tick();
    expect(r.s.spoken(1)).toEqual([]);
  });
});

describe('a one-unit live line whose sound is still decoding (the real player)', () => {
  test('it is not told played until its sound has really played', async () => {
    const p = realPlayer();
    const l = live(p.player);
    l.s.open();
    const told: string[] = [];
    l.holder.lines?.say({ id: 'a', text: 'Done.', kind: 'first' }, o => told.push(o));
    // Its one unit arrives with `last`: everything of it is handed over, none of it is decoded yet.
    l.s.sound(0, { reply: 'ready', audio: { id: 0, samples: REPLY_AUDIO_SAMPLES, last: true } });
    l.tick();
    expect(told).toEqual([]);
    await p.decode();
    // Scheduled, 150 ms from sounding: still not played.
    l.tick();
    expect(told).toEqual([]);
    p.at(REPLY_AUDIO_SAMPLES / 16 + 1);
    l.tick();
    expect(told).toEqual(['played']);
    // Heard to its end: a drop now says nothing again.
    l.s.drop(0);
    expect(l.holder.lines?.takePending()).toEqual([]);
  });

  test('a drop while it decodes, or inside the playback lead, says it again on the next stream, once', async () => {
    for (const decodeFirst of [false, true]) {
      const p = realPlayer();
      const l = live(p.player);
      l.s.open();
      const told: string[] = [];
      l.holder.lines?.say({ id: 'a', text: 'Done.', kind: 'first' }, o => told.push(o));
      l.s.sound(0, { reply: 'ready', audio: { id: 0, samples: REPLY_AUDIO_SAMPLES, last: true } });
      l.tick();
      if (decodeFirst) {
        await p.decode();
        // 100 ms after it was scheduled: the 150 ms lead has not run out, nothing was heard.
        p.at(-PLAYBACK_LEAD_S * 1000 + 100);
        l.tick();
      }
      l.s.drop(0);
      expect(told).toEqual([]);
      const pending = l.holder.lines?.takePending() ?? [];
      expect(pending.map(each => each.line.text)).toEqual(['Done.']);
      l.holder.lines?.dispose();
      l.s.open();
      l.holder.lines = l.make();
      l.holder.lines.adopt(pending);
      expect(l.s.spoken(1)).toEqual(['Done.']);
      // The first stream's decode finishing late never sounds it: the stop forgot it.
      await p.decode();
      expect(told).toEqual([]);
    }
  });
});

describe('a drop after a line was heard to its end while the next line is still decoding (the real player)', () => {
  test('the heard line is told played and nothing of it is said again; only the next line is carried over', async () => {
    const p = realPlayer();
    const l = live(p.player);
    l.s.open();
    const told: Record<string, string[]> = { a: [], b: [] };
    // The machine spells the number out, so its captions' places fall short of the end of the text as written.
    const text = 'One two three. 00000000000000000042.';
    l.holder.lines?.say({ id: 'a', text, kind: 'first' }, o => told.a?.push(o));
    l.holder.lines?.say({ id: 'b', text: 'Next.', kind: 'first' }, o => told.b?.push(o));
    expect(l.s.spoken(0)).toEqual([text, 'Next.']);
    const caption = { id: 0, total: 25 };
    l.s.sound(0, {
      reply: 'ready',
      audio: { id: 0, samples: REPLY_AUDIO_SAMPLES, last: false },
      line: { ...caption, offset: 0, text: 'One two three.', wordsMs: [0, 60, 120] },
    });
    l.s.sound(0, {
      reply: 'ready',
      audio: { id: 0, samples: REPLY_AUDIO_SAMPLES, last: true },
      line: { ...caption, offset: 15, text: 'forty two.', wordsMs: [200, 300] },
    });
    await p.decode();
    // Every sample of the first line was heard; before the next drain check, the second line's one unit arrives and is still decoding.
    p.at(((2 * REPLY_AUDIO_SAMPLES) / 16_000) * 1000 + 10);
    expect(p.player.position()).toEqual({ id: 0, samples: 2 * REPLY_AUDIO_SAMPLES });
    l.s.sound(0, { reply: 'ready', audio: { id: 1, samples: REPLY_AUDIO_SAMPLES, last: true } });
    l.s.drop(0);
    expect(told).toEqual({ a: ['played'], b: [] });
    const pending = l.holder.lines?.takePending() ?? [];
    expect(pending.map(each => each.line.text)).toEqual(['Next.']);
    l.holder.lines?.dispose();
    l.s.open();
    l.holder.lines = l.make();
    l.holder.lines.adopt(pending);
    expect(l.s.spoken(1)).toEqual(['Next.']);
  });
});
