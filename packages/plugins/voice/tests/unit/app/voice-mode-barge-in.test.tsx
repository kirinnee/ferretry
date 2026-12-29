import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import type { ReactElement } from 'react';
import {
  type StreamSnapshot,
  UNIT_MS,
  UNIT_SAMPLES,
  SPEAK_FRAME_BYTES,
  decodeLineFrame,
} from '../../../contract/index.ts';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import type { PausableReplyPlayer } from '../../../app/lib/stream/pausable-player.ts';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import { type MicSource, type MicUnit, VOICE_STREAM_ROUTE } from '../../../app/lib/stream/voice-stream.ts';
import { BARGE_IN_MS, ECHO_CHECK_MS, PHONE_BARGE_IN_MS } from '../../../app/lib/voice-mode/barge-in.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { silentVoice } from '../../../app/lib/voice-chat/silent-voice.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import type { SpeakerPort, SpeakRequest } from '../../../app/lib/voice-chat/ports.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { PANEL_CLASS, isSilence, replyUnit, sentUnit, unitOf } from '../../support/app/stream-wire.ts';

/**
 * Voice mode speaks a reply with the machine's reply voice and lets the person talk over it. The whole page half is real
 * (panel, stream client, machine speaker, the read-aloud controller, the barge-in detector); the machine, the microphone,
 * the sound output and the device's voice are fakes. The numbers it proves: speech injected mid-reply stops the sound at the
 * unit that completes ${BARGE_IN_MS} ms of it, the machine is hushed, and the microphone stays open under the machine's
 * voice but not under the device's.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NONCE = 'cccccccccccccccc';
const unit = (patch: Partial<StreamSnapshot> = {}): Uint8Array => replyUnit({ nonce: NONCE, reply: 'ready', ...patch });

const QUIET = new Int16Array(UNIT_SAMPLES).fill(60);
const SPEECH = new Int16Array(UNIT_SAMPLES).fill(7_000);

function rig() {
  const sent: (string | Uint8Array)[] = [];
  let listeners!: PluginSocketListeners;
  let onUnit: ((unit: MicUnit) => void) | undefined;
  let micMuted = false;
  /** The microphone's local-only mode (V3), as the real one makes it: silence upstream, the real unit kept for a release. */
  let localOnly = false;
  let kept: MicUnit[] = [];
  /** The stream's probe: the real microphone stamps each unit with it at CAPTURE (`markHeard`), so does this one. */
  let heardNow: (() => boolean) | undefined;
  /** While set, captured units wait here, as behind a slow Opus encoder; `flush` sends them on, in order. */
  let encoding: MicUnit[] | undefined;
  const stamp = (each: MicUnit): MicUnit => (heardNow === undefined ? each : { ...each, heard: heardNow() });
  const deliver = (each: MicUnit): void => {
    if (encoding === undefined) onUnit?.(each);
    else encoding.push(each);
  };
  /** How many samples each play call was told are sound. */
  const played: number[] = [];
  /** Sound is in the player: it was played and not stopped since (the panel counts only that as the reply being heard). */
  let audible = false;
  const player = { stops: 0, closed: 0, pauses: 0, resumes: 0 };
  const fakePlayer: PausableReplyPlayer = {
    // The person has heard half of what was played, all of it line 0.
    position: () =>
      played.length === 0 ? undefined : { id: 0, samples: played.reduce((all, samples) => all + samples, 0) / 2 },
    play: (_packets, samples) => {
      played.push(samples);
      audible = true;
    },
    stop: () => {
      player.stops += 1;
      audible = false;
    },
    pause: () => {
      player.pauses += 1;
    },
    resume: () => {
      player.resumes += 1;
    },
    // A sound in the player is heard at once and is never "still to come": only whether there is any is modelled.
    remainingMs: () => (audible ? 1 : 0),
    close: () => {
      player.closed += 1;
    },
  };
  const socket: PluginSocket = { send: frame => void sent.push(frame), close: () => undefined };
  const client = {
    socket: (route: string, _params: unknown, given: PluginSocketListeners) => {
      expect(route).toBe(VOICE_STREAM_ROUTE);
      listeners = given;
      return socket;
    },
  };
  const mic: MicSource = {
    start: async next => {
      onUnit = next;
    },
    markHeard: probe => {
      heardNow = probe;
    },
    // The real microphone makes the silence of a mute itself: so does this one.
    setMuted: muted => {
      micMuted = muted;
      kept = [];
    },
    setLocalOnly: on => {
      localOnly = on;
      if (!on) kept = [];
    },
    release: () => {
      const burst = kept;
      kept = [];
      localOnly = false;
      for (const each of burst) onUnit?.(each);
    },
    stop: () => undefined,
  };
  const deviceSaid: SpeakRequest[] = [];
  let deviceStops = 0;
  /** A reading begins with a stop of whatever was speaking: stops are counted from the last time the device was told to speak. */
  let stopsAtSpeak = 0;
  const device: SpeakerPort = {
    supported: true,
    voices: () => [{ id: 'd', name: 'Device', lang: 'en-US', local: true, isDefault: true }],
    unlock: () => undefined,
    speak: request => {
      deviceSaid.push(request);
      stopsAtSpeak = deviceStops;
    },
    stop: () => {
      deviceStops += 1;
    },
  };
  const controller = createReadAloud({ speaker: device, language: () => 'en-US' });
  const store = createVoiceModeStore();
  return {
    sent,
    played,
    player,
    controller,
    store,
    client,
    mic,
    fakePlayer,
    device,
    deviceSaid,
    deviceStops: () => deviceStops - stopsAtSpeak,
    listeners: () => listeners,
    pcm: (pcm: Int16Array) => {
      if (!localOnly || micMuted) return deliver(stamp(unitOf(pcm, micMuted)));
      kept.push(stamp(unitOf(pcm, false)));
      if (kept.length > 15) kept.shift();
      deliver(stamp({ ...unitOf(pcm, true), local: pcm }));
    },
    /** The encoder stalls: units are still captured (and stamped) but none is sent until {@link flush}. */
    hold: () => {
      encoding ??= [];
    },
    flush: () => {
      const waiting = encoding ?? [];
      encoding = undefined;
      for (const each of waiting) onUnit?.(each);
    },
    uplinks: () =>
      sent.filter((frame): frame is Uint8Array => typeof frame !== 'string').map(frame => sentUnit(frame, PANEL_CLASS)),
    lineFrames: () =>
      sent
        .filter((frame): frame is string => typeof frame === 'string' && frame.length === SPEAK_FRAME_BYTES)
        .map(frame => decodeLineFrame(frame)),
  };
}

const said = (r: {
  readonly store: { get(id: string): { status: { sentence: string; voice: string; state: string } } };
}) => r.store.get('ferret-1').status;

const tree = (r: ReturnType<typeof rig>): ReactElement => (
  <ReadAloudProvider controller={r.controller}>
    <VoiceModeSlot
      client={r.client}
      createMic={() => r.mic}
      createPlayer={() => r.fakePlayer}
      deviceSpeaker={() => r.device}
      fallback={<textarea data-composer="" />}
      ferretId="ferret-1"
      store={r.store}
      turn={{ state: 'your-turn', live: true }}
    />
  </ReadAloudProvider>
);

const settle = async (): Promise<void> => {
  await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
};

/** `count` units of the microphone, in one act. */
const talk = async (r: ReturnType<typeof rig>, pcm: Int16Array, count: number): Promise<void> => {
  await interact(() => {
    for (let index = 0; index < count; index += 1) r.pcm(pcm);
  });
};

/** Voice mode on, the stream open, the machine's reply voice ready, and a quiet room learned. */
async function begin(r: ReturnType<typeof rig>, reply: StreamSnapshot['reply'] = 'ready'): Promise<void> {
  mounted = await mount(tree(r));
  await interact(() => r.store.start('ferret-1', 'desk'));
  await interact(() => r.listeners().onOpen?.());
  await settle();
  await interact(() => r.listeners().onFrame?.(unit({ reply })));
  await talk(r, QUIET, 50);
}

const REPLY = '<voice>Let me check.</voice>';

/**
 * The machine's interim words for the turn being heard: a snapshot in `hearing` that carries them, and `began`, the uplink unit its
 * speech began in (where the machine placed it: the page counts the same units).
 */
const heard = (text: string, turn = 1, began?: number): Partial<StreamSnapshot> => ({
  state: 'hearing',
  turn,
  ...(began === undefined ? {} : { began }),
  words: { turn, rev: 0, offset: 0, total: text.length, text, final: false },
});

describe('voice mode speaks with the machine and can be talked over', () => {
  test('the stream asks for the machine voice, and a reply is sent to it line by line', async () => {
    const r = rig();
    await begin(r);
    const start = r.sent.find(
      (frame): frame is string => typeof frame === 'string' && frame.startsWith('{"t":"start"'),
    );
    expect(JSON.parse(start ?? '{}')).toMatchObject({ purpose: 'chat', ferretId: 'ferret-1', reply: 'machine' });
    await interact(() => r.controller.read('k', REPLY));
    expect(r.lineFrames()).toEqual([{ t: 'speak', id: 0, text: 'Let me check.' }]);
    expect(r.deviceSaid).toEqual([]);
    await interact(() => r.listeners().onFrame?.(unit({ audio: { id: 0, samples: 100, last: false } })));
    expect(r.played).toHaveLength(1);
    expect(said(r).voice).toBe('machine');
    expect(said(r).sentence).toContain('Talk any time to interrupt');
  });

  test('the microphone stays open under the machine voice: sound over it pauses at 300 ms, and its words stop it and hush the machine', async () => {
    const r = rig();
    await begin(r);
    await interact(() => r.controller.read('k', REPLY));
    await interact(() => r.listeners().onFrame?.(unit({ audio: { id: 0, samples: 100, last: false } })));
    const stopsBefore = r.player.stops;
    const unitsBefore = r.uplinks().length;
    // Less than 300 ms of speech: the reply carries on.
    const needed = Math.ceil(BARGE_IN_MS / UNIT_MS);
    await talk(r, SPEECH, needed - 1);
    expect(r.controller.getState().status).toBe('reading');
    expect(r.player.stops).toBe(stopsBefore);
    // The unit that completes 300 ms PAUSES it, in that very unit: nothing is stopped and the machine is told nothing.
    await talk(r, SPEECH, 1);
    expect(r.player.pauses).toBe(1);
    expect(r.player.stops).toBe(stopsBefore);
    expect(r.controller.getState().status).toBe('reading');
    expect(r.lineFrames()).toEqual([{ t: 'speak', id: 0, text: 'Let me check.' }]);
    // Two real words from the machine prove it was speech: now it is stopped and the machine is hushed.
    await interact(() => r.listeners().onFrame?.(unit(heard('please change', 1, unitsBefore))));
    expect(r.controller.getState().status).toBe('stopped');
    expect(r.player.stops).toBeGreaterThan(stopsBefore);
    expect(r.lineFrames().at(-1)).toEqual({ t: 'hush', cut: { id: 0, samples: 50 }, turn: 1 }); // a words stop names its turn
    expect(needed * UNIT_MS).toBeLessThanOrEqual(320);
    // What the machine heard is the person's voice, untouched: it sends it after the pause as usual.
    const sentUp = r.uplinks().slice(unitsBefore);
    expect(sentUp).toHaveLength(needed);
    expect(sentUp.every(entry => !isSilence(entry.packet))).toBe(true);
    expect(said(r).sentence).toContain('Stopped');
    // Sound of the line that was hushed that still arrives is not played.
    const playedBefore = r.played.length;
    await interact(() => r.listeners().onFrame?.(unit({ audio: { id: 0, samples: 100, last: true } })));
    expect(r.played).toHaveLength(playedBefore);
  });

  test('noise over the reply (a cough, a fan, "mm-hm") pauses it and gives it back: no hush, no cut note, nothing lost', async () => {
    const r = rig();
    await begin(r);
    await interact(() => r.controller.read('k', REPLY));
    await interact(() => r.listeners().onFrame?.(unit({ audio: { id: 0, samples: 100, last: false } })));
    const spoke = r.uplinks().length;
    const stopsBefore = r.player.stops;
    // A cough: 400 ms of sound. It pauses at 300 ms.
    await talk(r, SPEECH, 10);
    expect(r.player.pauses).toBe(1);
    // "Mm-hm" is heard as words, but is no interruption.
    await interact(() => r.listeners().onFrame?.(unit(heard('Mm-hm.', 1, spoke))));
    expect(r.player.stops).toBe(stopsBefore);
    // Quiet again: the machine's turn is still open over the reply (it may be a slow computer, and the words may be coming), so the
    // reply stays paused; once the machine drops the turn as a backchannel it carries on from the same word.
    await talk(r, QUIET, Math.ceil(1_600 / UNIT_MS));
    expect(r.player.resumes).toBe(0);
    await interact(() =>
      r
        .listeners()
        .onFrame?.(unit({ state: 'listening', turn: 1, last: { turn: 1, outcome: 'dropped', code: 'backchannel' } })),
    );
    expect(r.player.resumes).toBe(1);
    expect(r.player.stops).toBe(stopsBefore);
    expect(r.controller.getState().status).toBe('reading');
    expect(r.lineFrames()).toEqual([{ t: 'speak', id: 0, text: 'Let me check.' }]);
    expect(said(r).sentence).not.toContain('Stopped');
  });

  test('one stop word ("wait") stops the reply on its own', async () => {
    const r = rig();
    await begin(r);
    await interact(() => r.controller.read('k', REPLY));
    await interact(() => r.listeners().onFrame?.(unit({ audio: { id: 0, samples: 100, last: false } })));
    const spoke = r.uplinks().length;
    await talk(r, SPEECH, 8);
    await interact(() => r.listeners().onFrame?.(unit(heard('wait', 1, spoke))));
    expect(r.controller.getState().status).toBe('stopped');
    expect(r.lineFrames().at(-1)).toEqual({ t: 'hush', cut: { id: 0, samples: 50 }, turn: 1 }); // a words stop names its turn
  });

  test('a one-word turn SENT over a playing reply ends it with a plain hush: no cut note, no message of its own (castiel 2026-12-26, B2)', async () => {
    const r = rig();
    await begin(r);
    await interact(() => r.controller.read('k', REPLY));
    await interact(() => r.listeners().onFrame?.(unit({ audio: { id: 0, samples: 100, last: false } })));
    const spoke = r.uplinks().length;
    const stopsBefore = r.player.stops;
    // The live voice reader is told of a cut by this: a cut that falls on the NEW turn would silence its whole answer.
    let cuts = 0;
    const kinds: (string | undefined)[] = [];
    r.store.onCut('ferret-1', kind => {
      kinds.push(kind);
      if (kind !== 'retire') cuts += 1;
    });
    await talk(r, SPEECH, 10);
    expect(r.player.pauses).toBe(1);
    // "Yes." is one real word: no stop on its own, so the reply stays paused until the machine says what became of the turn.
    await interact(() => r.listeners().onFrame?.(unit(heard('Yes.', 1, spoke))));
    expect(r.player.stops).toBe(stopsBefore);
    await interact(() =>
      r.listeners().onFrame?.(unit({ state: 'listening', turn: 1, last: { turn: 1, outcome: 'sent', sendId: 's-1' } })),
    );
    // The old answer is over for good, and every voice of it is hushed ...
    expect(r.player.stops).toBeGreaterThan(stopsBefore);
    expect(r.controller.getState().status).toBe('stopped');
    expect(r.player.resumes).toBe(0);
    // ... with a hush that carries no cut and names no turn: the ferret is told nothing (its message has gone; a note would be a second turn).
    const hushes = r.lineFrames().filter(frame => frame.t === 'hush');
    expect(hushes).toEqual([{ t: 'hush' }]);
    expect(cuts).toBe(0);
    // The live reader hears it as a plain retire, once.
    expect(kinds).toEqual(['retire']);
  });

  test('a sent turn whose own row is already on the page ends nothing: no hush, no cut, and the pause the voice made is given back (jazmyn 2026-12-26, row 6)', async () => {
    const r = rig();
    await begin(r);
    await interact(() => r.controller.read('k', REPLY));
    await interact(() => r.listeners().onFrame?.(unit({ audio: { id: 0, samples: 100, last: false } })));
    const spoke = r.uplinks().length;
    const stopsBefore = r.player.stops;
    // The page's live reader says the sent turn's row is already there (the answer in hand is the new one's).
    r.store.onCut('ferret-1', () => false);
    await talk(r, SPEECH, 10);
    await interact(() => r.listeners().onFrame?.(unit(heard('Yes.', 1, spoke))));
    await interact(() =>
      r.listeners().onFrame?.(unit({ state: 'listening', turn: 1, last: { turn: 1, outcome: 'sent', sendId: 's-1' } })),
    );
    expect(r.player.stops).toBe(stopsBefore);
    expect(r.player.resumes).toBe(1);
    expect(r.lineFrames().filter(frame => frame.t === 'hush')).toEqual([]);
    expect(r.controller.getState().status).toBe('reading');
  });

  test('late words of a turn that opened before the reply was heard never cut it (review 3358 fix1, 1)', async () => {
    const r = rig();
    await begin(r);
    // Turn 1 is open before the reply; the reader becomes active and the first sound plays while the microphone is quiet.
    const opened = r.uplinks().length;
    await interact(() => r.listeners().onFrame?.(unit({ state: 'hearing', turn: 1, began: opened })));
    await talk(r, QUIET, 3);
    await interact(() => r.controller.read('k', REPLY));
    // Every snapshot says so (a frame here is a whole snapshot): turn 1 is still open as the first sound arrives.
    await interact(() =>
      r
        .listeners()
        .onFrame?.(unit({ state: 'hearing', turn: 1, began: opened, audio: { id: 0, samples: 100, last: false } })),
    );
    // The reply plays on for a while.
    await talk(r, QUIET, 10);
    const stopsBefore = r.player.stops;
    // Turn 1's words (two real words and a stop word) arrive late, after the sound began: no hush at sample zero, no stop, no pause.
    await interact(() => r.listeners().onFrame?.(unit(heard('please change the name, wait', 1, opened))));
    expect(r.controller.getState().status).toBe('reading');
    expect(r.player.stops).toBe(stopsBefore);
    expect(r.player.pauses).toBe(0);
    expect(r.lineFrames()).toEqual([{ t: 'speak', id: 0, text: 'Let me check.' }]);
    // A turn that opens over the reply still stops it.
    await interact(() => r.listeners().onFrame?.(unit(heard('wait', 2, r.uplinks().length))));
    expect(r.controller.getState().status).toBe('stopped');
  });

  test('speech said before the player had any sound never cuts it, though its turn is told of 400 ms into playback (review 3358 fix2, 1)', async () => {
    const r = rig();
    await begin(r);
    // The reader is active, nothing is in the player yet: 280 ms of "please check the build".
    await interact(() => r.controller.read('k', REPLY));
    const spoke = r.uplinks().length;
    await talk(r, SPEECH, 7);
    // The first sound arrives; from here on the microphone hears only silence.
    await interact(() => r.listeners().onFrame?.(unit({ audio: { id: 0, samples: 100, last: false } })));
    await talk(r, QUIET, 10);
    // 400 ms into playback the machine tells of turn 1 (placed where its speech began) with its words.
    await interact(() => r.listeners().onFrame?.(unit(heard('please check the build', 1, spoke))));
    await talk(r, QUIET, 5);
    expect(r.controller.getState().status).toBe('reading');
    expect(r.lineFrames()).toEqual([{ t: 'speak', id: 0, text: 'Let me check.' }]);
  });
  test('HELD encoding: speech captured before the first sound never cuts the reply, however late it is sent (review 3361 fix3, 1)', async () => {
    const r = rig();
    await begin(r);
    await interact(() => r.controller.read('k', REPLY));
    // "please check the build", 280 ms said while the player is still silent, stuck behind a slow encoder.
    const spoke = r.uplinks().length;
    r.hold();
    await talk(r, SPEECH, 7);
    expect(r.uplinks()).toHaveLength(spoke);
    // The first sound plays, THEN the encoder catches up: all seven go out while the reply is sounding.
    await interact(() => r.listeners().onFrame?.(unit({ audio: { id: 0, samples: 100, last: false } })));
    expect(r.played.length).toBeGreaterThan(0);
    await interact(() => r.flush());
    expect(
      r
        .uplinks()
        .slice(spoke)
        .map(sent => sent.heard === true),
    ).toEqual(Array(7).fill(false));
    await talk(r, QUIET, 10);
    // The machine places the turn where its speech began (unit `spoke`, before the reply), and its words arrive.
    await interact(() => r.listeners().onFrame?.(unit(heard('please check the build, wait', 1, spoke))));
    await talk(r, QUIET, 5);
    expect(r.controller.getState().status).toBe('reading');
    expect(r.player.stops).toBe(0);
    expect(r.lineFrames()).toEqual([{ t: 'speak', id: 0, text: 'Let me check.' }]);
    // Speech captured over the reply, also behind the slow encoder, still stops it.
    const over = r.uplinks().length;
    r.hold();
    await talk(r, SPEECH, 3);
    await interact(() => r.flush());
    expect(
      r
        .uplinks()
        .slice(over)
        .map(sent => sent.heard === true),
    ).toEqual([true, true, true]);
    await interact(() => r.listeners().onFrame?.(unit(heard('wait', 2, over))));
    expect(r.controller.getState().status).toBe('stopped');
  });

  test('speech while no reply is playing never stops anything', async () => {
    const r = rig();
    await begin(r);
    await talk(r, SPEECH, 30);
    expect(r.player.stops).toBe(0);
    expect(r.lineFrames()).toEqual([]);
  });

  test('a person who muted themselves cannot interrupt (nothing of the room leaves, and nothing is heard here)', async () => {
    const r = rig();
    await begin(r);
    await interact(() => r.controller.read('k', REPLY));
    // Muted from the lock screen (there is no Mute button any more).
    await interact(() => r.store.setMuted('ferret-1', true));
    await talk(r, SPEECH, 30);
    expect(r.controller.getState().status).toBe('reading');
    expect(
      r
        .uplinks()
        .slice(-5)
        .every(entry => isSilence(entry.packet)),
    ).toBe(true);
  });

  test('a machine without the reply voice: the device voice reads the same words, the page listens and zeros go upstream', async () => {
    const r = rig();
    await begin(r, 'absent');
    await interact(() => r.controller.read('k', REPLY));
    expect(r.deviceSaid).toHaveLength(1);
    expect(r.deviceSaid[0]?.segments).toEqual(['Let me check.']);
    expect(r.lineFrames()).toEqual([]);
    expect(said(r).voice).toBe('device');
    const before = r.uplinks().length;
    // Loud room under the phone's voice, but far less than the 2 s echo check: nothing fires and every unit sent is silence.
    await talk(r, SPEECH, 20);
    const sent = r.uplinks().slice(before);
    expect(sent).toHaveLength(20);
    expect(sent.every(entry => isSilence(entry.packet))).toBe(true);
    expect(r.controller.getState().status).toBe('reading');
    // The waveform keeps moving: it draws what the page hears, not the zeros that were sent.
    expect(r.store.level('ferret-1')).toBeGreaterThan(0.05);
    expect(said(r).sentence).toContain('Mute reply voice');
  });

  test('ending voice mode stops a reply that is being spoken and gives the device voice back', async () => {
    const r = rig();
    await begin(r);
    await interact(() => r.controller.read('k', REPLY));
    await interact(() => r.store.end('ferret-1'));
    expect(r.controller.getState().status).toBe('stopped');
    expect(r.player.closed).toBe(1);
    await interact(() => r.controller.read('k2', REPLY));
    expect(r.deviceSaid).toHaveLength(1);
  });
});

/** The phone's own voice is reading a reply, and the echo check has listened to a quiet 2 s of it. */
async function phoneReading(r: ReturnType<typeof rig>, checkedWith: Int16Array = QUIET): Promise<void> {
  await begin(r, 'absent');
  await interact(() => r.controller.read('k', REPLY));
  await talk(r, checkedWith, ECHO_CHECK_MS / UNIT_MS);
}

describe("talking over the phone's own voice (V3)", () => {
  test('before the detector fires ZERO samples go upstream, and a quiet echo never fires', async () => {
    const r = rig();
    await phoneReading(r);
    const before = r.uplinks().length;
    await talk(r, QUIET, 100);
    const sent = r.uplinks().slice(before);
    expect(sent).toHaveLength(100);
    expect(sent.every(entry => isSilence(entry.packet))).toBe(true);
    expect(r.controller.getState().status).toBe('reading');
    expect(r.deviceStops()).toBe(0);
  });

  test('500 ms of speech (no words to confirm with under the phone voice) cancels the voice in the firing unit, then the kept 600 ms goes up in order, then live audio', async () => {
    const r = rig();
    await phoneReading(r);
    const needed = Math.ceil(PHONE_BARGE_IN_MS / UNIT_MS);
    const before = r.uplinks().length;
    await talk(r, SPEECH, needed - 1);
    expect(r.deviceStops()).toBe(0);
    expect(r.controller.getState().status).toBe('reading');
    // The unit that completes 300 ms: the voice is cancelled right there.
    await talk(r, SPEECH, 1);
    expect(r.deviceStops()).toBeGreaterThan(0);
    expect(r.controller.getState().status).toBe('stopped');
    // Live audio after the fire follows the kept sound.
    await talk(
      r,
      Int16Array.from(SPEECH, () => 5_000),
      2,
    );
    const sent = r.uplinks().slice(before);
    // needed units went up as zeros while the detector listened; then the 15 kept units, in order; then 2 live units.
    const zeros = sent.slice(0, needed);
    const burst = sent.slice(needed, needed + 15);
    const live = sent.slice(needed + 15);
    expect(zeros.every(entry => isSilence(entry.packet))).toBe(true);
    expect(burst).toHaveLength(15);
    expect(burst.every(entry => !isSilence(entry.packet))).toBe(true);
    expect(live).toHaveLength(2);
    expect(live.every(entry => !isSilence(entry.packet))).toBe(true);
    expect(said(r).sentence).toContain('Stopped');
  });

  test('an echo check that fails leaves barge-in off for the session, and Mute reply voice then stops the reading at once', async () => {
    const r = rig();
    await begin(r, 'absent');
    await interact(() => r.controller.read('k', REPLY));
    // The phone hears itself: loud speech in the first 2 s fails the check (and nothing is cut by it).
    await talk(r, SPEECH, Math.ceil(PHONE_BARGE_IN_MS / UNIT_MS));
    expect(r.deviceStops()).toBe(0);
    expect(r.controller.getState().status).toBe('reading');
    await talk(r, SPEECH, 100);
    expect(r.deviceStops()).toBe(0);
    expect(r.controller.getState().status).toBe('reading');
    expect(
      r
        .uplinks()
        .slice(-100)
        .every(entry => isSilence(entry.packet)),
    ).toBe(true);
    expect(said(r).sentence).toContain('Mute reply voice');
    // The fallback: one tap stops the reading now, and what the microphone heard is still not sent.
    await interact(() => r.store.setReplyMuted('ferret-1', true));
    expect(r.deviceStops()).toBeGreaterThan(0);
    expect(r.controller.getState().status).not.toBe('reading');
    expect(
      r
        .uplinks()
        .slice(-100)
        .every(entry => isSilence(entry.packet)),
    ).toBe(true);
  });

  test('the echo check logs counts only', async () => {
    const lines: unknown[][] = [];
    const original = console.info;
    console.info = (...args: unknown[]) => void lines.push(args);
    try {
      const r = rig();
      await phoneReading(r);
      const line = lines.find(args => args[0] === '[voice-mode] echo check');
      expect(line).toEqual(['[voice-mode] echo check', 'passed', { units: ECHO_CHECK_MS / UNIT_MS, loudUnits: 0 }]);
    } finally {
      console.info = original;
    }
  });

  describe('words the browser holds and does not say yet (a tap is missing)', () => {
    const browser = {};
    afterEach(() => silentVoice.ends(browser));
    /** The device was told to read, and its browser has not begun. */
    const waiting = async (r: ReturnType<typeof rig>): Promise<void> => {
      await begin(r, 'absent');
      await interact(() => {
        silentVoice.handed(browser);
        r.controller.read('k', REPLY);
      });
      expect(r.deviceSaid).toHaveLength(1);
    };
    const checks = async (run: () => Promise<void>): Promise<unknown[]> => {
      const lines: unknown[] = [];
      const original = console.info;
      console.info = (...args: unknown[]) => {
        if (args[0] === '[voice-mode] echo check') lines.push(args[1]);
      };
      try {
        await run();
      } finally {
        console.info = original;
      }
      return lines;
    };

    test('the person talks into that silence: every word goes to the ferret, and it is never taken for an echo', async () => {
      const r = rig();
      const verdicts = await checks(async () => {
        await waiting(r);
        const before = r.uplinks().length;
        await talk(r, SPEECH, ECHO_CHECK_MS / UNIT_MS + 20);
        const sent = r.uplinks().slice(before);
        expect(sent).toHaveLength(ECHO_CHECK_MS / UNIT_MS + 20);
        expect(sent.every(entry => !isSilence(entry.packet))).toBe(true);
      });
      expect(verdicts).toEqual([]);
      expect(said(r).sentence).not.toContain('Mute reply voice');
    });

    test('they are quiet in it: that proves nothing. The check begins with the sound, and a loudspeaker that is heard fails it', async () => {
      const r = rig();
      const verdicts = await checks(async () => {
        await waiting(r);
        await talk(r, QUIET, ECHO_CHECK_MS / UNIT_MS + 20);
        await interact(() => silentVoice.speaks(browser, true));
        const before = r.uplinks().length;
        await talk(r, SPEECH, ECHO_CHECK_MS / UNIT_MS);
        // Its own sound is neither sent to the ferret nor cuts the reading.
        expect(
          r
            .uplinks()
            .slice(before)
            .every(entry => isSilence(entry.packet)),
        ).toBe(true);
        expect(r.deviceStops()).toBe(0);
        expect(r.controller.getState().status).toBe('reading');
      });
      expect(verdicts).toEqual(['failed']);
    });
  });

  test("Mute mic still means zero samples and no barge-in under the phone's voice", async () => {
    const r = rig();
    await phoneReading(r);
    await interact(() => r.store.setMuted('ferret-1', true));
    await talk(r, SPEECH, 30);
    expect(r.deviceStops()).toBe(0);
    expect(r.controller.getState().status).toBe('reading');
    expect(
      r
        .uplinks()
        .slice(-30)
        .every(entry => isSilence(entry.packet)),
    ).toBe(true);
  });
});
