import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import type { ReactElement } from 'react';
import {
  type StreamSnapshot,
  type TextCut,
  UNIT_MS,
  UNIT_SAMPLES,
  SPEAK_FRAME_BYTES,
  decodeLineFrame,
} from '../../../contract/index.ts';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import type { MicSource, MicUnit, ReplyPlayer } from '../../../app/lib/stream/voice-stream.ts';
import { BARGE_IN_MS } from '../../../app/lib/voice-mode/barge-in.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { createReadAloud } from '../../../app/lib/voice-chat/read-aloud.ts';
import type { SpeakerPort, SpokenWord } from '../../../app/lib/voice-chat/ports.ts';
import { readingMark } from '../../../app/lib/voice-chat/reading-mark.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { pageClock } from '../../support/app/page-clock.ts';
import { replyUnit, unitOf } from '../../support/app/stream-wire.ts';

/**
 * V4 in the panel: a `<voice>` line the ferret finishes mid-turn plays at once through the machine's voice, a stale progress
 * line is taken back, the person can talk over it, and the whole voice-mode session keeps ONE name across a reconnect.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NONCE = 'dddddddddddddddd';
const unit = (patch: Partial<StreamSnapshot> = {}): Uint8Array => replyUnit({ nonce: NONCE, reply: 'ready', ...patch });
const SPEECH = new Int16Array(UNIT_SAMPLES).fill(7_000);
const QUIET = new Int16Array(UNIT_SAMPLES).fill(60);

function rig() {
  const sent: (string | Uint8Array)[] = [];
  const starts: Record<string, unknown>[] = [];
  let listeners!: PluginSocketListeners;
  let onUnit: ((unit: MicUnit) => void) | undefined;
  let micMuted = false;
  /** How many samples each play call was told are sound. */
  const played: number[] = [];
  /** Sound is in the player: it was played and not stopped since (the panel counts only that as the reply being heard). */
  let audible = false;
  let stops = 0;
  /** This device's sound decoder could not open (B5-7). */
  const decoder = { broken: false };
  const fakePlayer: ReplyPlayer = {
    failed: () => decoder.broken,
    // The person has heard half of what was played, all of it line 0.
    position: () =>
      played.length === 0 ? undefined : { id: 0, samples: played.reduce((all, samples) => all + samples, 0) / 2 },
    play: (_packets, samples) => {
      played.push(samples);
      audible = true;
    },
    stop: () => {
      stops += 1;
      audible = false;
    },
    // A sound in the player is heard at once and is never "still to come": only whether there is any is modelled.
    remainingMs: () => (audible ? 1 : 0),
    close: () => undefined,
  };
  const socket: PluginSocket = {
    send: frame => {
      sent.push(frame);
      if (typeof frame === 'string' && frame.startsWith('{"t":"start"')) starts.push(JSON.parse(frame));
    },
    close: () => undefined,
  };
  const client = {
    socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
      listeners = given;
      return socket;
    },
  };
  const mic: MicSource = {
    start: async next => {
      onUnit = next;
    },
    // The real microphone makes the silence of a mute itself: so does this one.
    setMuted: muted => {
      micMuted = muted;
    },
    stop: () => undefined,
  };
  /** Where the device's own voice says the person cut it off (it speaks the words itself, so it tells them in words). */
  const cutListeners = new Set<(cut: TextCut) => void>();
  const device: SpeakerPort = {
    supported: true,
    voices: () => [],
    unlock: () => undefined,
    speak: () => undefined,
    stop: () => undefined,
    onCut: listener => {
      cutListeners.add(listener);
      return () => void cutListeners.delete(listener);
    },
  };
  /** This phone's own voice for the live lines (V1): what it was handed, and what stopped it. */
  const said: string[] = [];
  const phone = { stops: 0, supported: true };
  /** Who is told where this phone's own voice has got to in the line it says. */
  const wordListeners = new Set<(word: SpokenWord) => void>();
  /** Every mark the page was told, in order (`null`: nothing marked any more). */
  const marks: ({ readonly text: string; readonly charEnd: number } | null)[] = [];
  const liveVoice: SpeakerPort = {
    get supported() {
      return phone.supported;
    },
    voices: () => [{ id: 'own', name: 'Own', lang: 'en-US', local: true, isDefault: true }],
    unlock: () => undefined,
    speak: request => void said.push(request.segments.join(' ')),
    stop: () => {
      phone.stops += 1;
    },
    onWord: listener => {
      wordListeners.add(listener);
      return () => void wordListeners.delete(listener);
    },
  };
  return {
    marks,
    wordListeners: () => wordListeners.size,
    phoneSays: (word: SpokenWord) => {
      for (const listener of [...wordListeners]) listener(word);
    },
    cut: (cut: TextCut) => {
      for (const listener of [...cutListeners]) listener(cut);
    },
    cutListeners: () => cutListeners.size,
    sent,
    starts,
    micIsMuted: () => micMuted,
    said,
    phone,
    liveVoice,
    played,
    decoder,
    stops: () => stops,
    client,
    mic,
    fakePlayer,
    controller: createReadAloud({
      speaker: device,
      language: () => 'en-US',
      onMark: mark => void marks.push(mark),
    }),
    store: createVoiceModeStore(),
    listeners: () => listeners,
    pcm: (pcm: Int16Array) => onUnit?.(unitOf(pcm, micMuted)),
    /** How many microphone units have gone up: the count the machine places a turn's `began` on. */
    unitsUp: () => sent.filter(frame => typeof frame !== 'string').length,
    lineFrames: () =>
      sent
        .filter((frame): frame is string => typeof frame === 'string' && frame.length === SPEAK_FRAME_BYTES)
        .map(frame => decodeLineFrame(frame)),
  };
}

const said = (r: {
  readonly store: { get(id: string): { status: { sentence: string; voice: string; state: string } } };
}) => r.store.get('ferret-1').status;

const tree = (r: ReturnType<typeof rig>, client = r.client): ReactElement => (
  <ReadAloudProvider controller={r.controller}>
    <VoiceModeSlot
      client={client}
      createMic={() => r.mic}
      createPlayer={() => r.fakePlayer}
      deviceSpeaker={() => r.liveVoice}
      fallback={<textarea data-composer="" />}
      ferretId="ferret-1"
      store={r.store}
      turn={{ state: 'working', live: true }}
    />
  </ReadAloudProvider>
);

const settle = async (): Promise<void> => {
  await interact(() => new Promise(resolve => setImmediate(resolve)));
};
const talk = async (r: ReturnType<typeof rig>, pcm: Int16Array, count: number): Promise<void> => {
  await interact(() => {
    for (let index = 0; index < count; index += 1) r.pcm(pcm);
  });
};

async function begin(r: ReturnType<typeof rig>): Promise<void> {
  mounted = await mount(tree(r));
  await interact(() => r.store.start('ferret-1', 'desk'));
  await interact(() => r.listeners().onOpen?.());
  await settle();
  await interact(() => r.listeners().onFrame?.(unit()));
  await talk(r, QUIET, 50);
}

describe('V4: voice mode speaks while the ferret works', () => {
  test('a line finished mid-turn goes to the machine at once, behind nothing, with no reading started', async () => {
    const r = rig();
    await begin(r);
    const sink = r.store.live('ferret-1');
    expect(sink).toBeDefined();
    await interact(
      () =>
        void sink?.say({ id: 'Looking at the build.', text: 'Looking at the build.', kind: 'first' }, () => undefined),
    );
    expect(r.lineFrames()).toEqual([{ t: 'speak', id: 0, text: 'Looking at the build.' }]);
    expect(r.controller.getState().status).not.toBe('reading');
    await interact(() => r.listeners().onFrame?.(unit({ audio: { id: 0, samples: 100, last: false } })));
    expect(r.played).toHaveLength(1);
    expect(said(r).voice).toBe('machine');
    expect(said(r).sentence).toContain('Talk any time to interrupt');
  });

  test('Mute reply voice: a line is refused at the door and not one is sent to the machine; nothing is read at the end of the turn either; Unmute gives it back', async () => {
    const r = rig();
    await begin(r);
    await interact(() => r.store.setReplyMuted('ferret-1', true));
    const none = (): void => undefined;
    expect(r.store.live('ferret-1')?.say({ id: 'Muted.', text: 'Muted.', kind: 'first' }, none)).toBe(false);
    await interact(() => r.controller.read('k', '<voice>Done.</voice>'));
    expect(r.lineFrames()).toEqual([]);
    expect(r.controller.getState().status).toBe('finished');
    await interact(() => r.store.setReplyMuted('ferret-1', false));
    expect(r.store.live('ferret-1')?.say({ id: 'Back.', text: 'Back.', kind: 'first' }, none)).toBe(true);
    expect(r.lineFrames()).toEqual([{ t: 'speak', id: 0, text: 'Back.' }]);
  });

  test('a waiting line the ferret is KNOWN to have worked past is taken back when a newer one is behind it; the first line and the rest are not', async () => {
    const r = rig();
    await begin(r);
    const sink = r.store.live('ferret-1');
    const none = (): void => undefined;
    await interact(() => {
      sink?.say({ id: 'First.', text: 'First.', kind: 'first' }, none);
      sink?.say({ id: 'Step one.', text: 'Step one.', kind: 'line' }, none);
      sink?.say({ id: 'Step two.', text: 'Step two.', kind: 'line' }, none);
      sink?.say({ id: 'All done.', text: 'All done.', kind: 'line' }, none);
    });
    // Arrival alone takes nothing back: nobody said any of them was progress.
    expect(r.lineFrames().filter(frame => frame.t === 'drop')).toEqual([]);
    await interact(() => sink?.outdate(['First.', 'Step one.', 'Step two.']));
    expect(r.lineFrames().filter(frame => frame.t === 'drop')).toEqual([
      { t: 'drop', id: 1 },
      { t: 'drop', id: 2 },
    ]);
  });

  test('closing the panel with a line still waiting leaves no poll running and tells the reader it was not played', async () => {
    const r = rig();
    await begin(r);
    const told: string[] = [];
    await interact(
      () =>
        void r.store
          .live('ferret-1')
          ?.say({ id: 'First.', text: 'First.', kind: 'first' }, outcome => told.push(outcome)),
    );
    await mounted?.unmount();
    mounted = null;
    expect(told).toEqual(['unplayed']);
  });

  test('talking over a live line pauses the sound at 300 ms, and its words stop it and hush the machine', async () => {
    const r = rig();
    await begin(r);
    await interact(
      () =>
        void r.store
          .live('ferret-1')
          ?.say({ id: 'A long line to talk over.', text: 'A long line to talk over.', kind: 'first' }, () => undefined),
    );
    await interact(() => r.listeners().onFrame?.(unit({ audio: { id: 0, samples: 100, last: false } })));
    const stopsBefore = r.stops();
    const needed = Math.ceil(BARGE_IN_MS / UNIT_MS);
    const spoke = r.unitsUp();
    await talk(r, SPEECH, needed - 1);
    expect(r.stops()).toBe(stopsBefore);
    await talk(r, SPEECH, 1);
    expect(r.stops()).toBe(stopsBefore);
    await interact(() =>
      r.listeners().onFrame?.(
        unit({
          state: 'hearing',
          turn: 1,
          began: spoke,
          words: { turn: 1, rev: 0, offset: 0, total: 13, text: 'please change', final: false },
        }),
      ),
    );
    expect(r.stops()).toBeGreaterThan(stopsBefore);
    expect(r.lineFrames().at(-1)).toEqual({ t: 'hush', cut: { id: 0, samples: 50 }, turn: 1 }); // a words stop names its turn
    expect(said(r).sentence).toContain('Stopped');
  });

  test("V4: the person stopping the device's own voice tells the machine, in words, where they were cut off; closing the panel stops listening", async () => {
    const r = rig();
    await begin(r);
    expect(r.cutListeners()).toBe(1);
    const stopsBefore = r.stops();
    await interact(() => r.cut({ heard: 'First sentence.', notHeard: 'Second one.' }));
    expect(r.lineFrames().at(-1)).toEqual({ t: 'hush', cut: { heard: 'First sentence.', notHeard: 'Second one.' } });
    // The machine's player was stopped too: nothing of the machine's sound plays on.
    expect(r.stops()).toBeGreaterThan(stopsBefore);
    const frames = r.lineFrames().length;
    await mounted?.unmount();
    mounted = null;
    expect(r.cutListeners()).toBe(0);
    r.cut({ heard: '', notHeard: 'Too late.' });
    expect(r.lineFrames()).toHaveLength(frames);
  });

  test("a machine without the reply voice is sent no live line: this phone's own voice says it, and with no voice at all the end-of-turn reading keeps it", async () => {
    const r = rig();
    mounted = await mount(tree(r));
    await interact(() => r.store.start('ferret-1', 'desk'));
    await interact(() => r.listeners().onOpen?.());
    await interact(() => r.listeners().onFrame?.(unit({ reply: 'absent' })));
    expect(
      r.store.live('ferret-1')?.say({ id: 'Said here.', text: 'Said here.', kind: 'first' }, () => undefined),
    ).toBe(true);
    expect(r.said).toEqual(['Said here.']);
    r.phone.supported = false;
    expect(
      r.store
        .live('ferret-1')
        ?.say({ id: 'Nobody can say this.', text: 'Nobody can say this.', kind: 'line' }, () => undefined),
    ).toBe(false);
    expect(r.lineFrames()).toEqual([]);
  });

  test('RED→GREEN B5-7 (before: the machine spoke into a decoder that never opened, so nothing was heard): a device that cannot play the machine’s sound sends it no line and says why', async () => {
    const r = rig();
    r.decoder.broken = true;
    mounted = await mount(tree(r));
    await interact(() => r.store.start('ferret-1', 'desk'));
    await interact(() => r.listeners().onOpen?.());
    await interact(() => r.listeners().onFrame?.(unit({ reply: 'ready' })));
    // The device's own voice takes it instead (V1): the machine is sent nothing.
    expect(
      r.store
        .live('ferret-1')
        ?.say({ id: 'Heard on the phone.', text: 'Heard on the phone.', kind: 'first' }, () => undefined),
    ).toBe(true);
    expect(r.said).toEqual(['Heard on the phone.']);
    expect(r.lineFrames()).toEqual([]);
    await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
    expect(said(r).sentence).toContain("This device cannot play desk's voice. This device's own voice reads this call.");
  });

  test("B5-12 RED→GREEN (before: no way to choose this phone's own voice): when the person chose it, the machine is sent no line and no failure is said", async () => {
    const r = rig();
    const settings = new LiveVoiceSettingsStore(null);
    settings.update({ replyOnPhone: true });
    mounted = await mount(<LiveVoiceSettingsProvider store={settings}>{tree(r)}</LiveVoiceSettingsProvider>);
    await interact(() => r.store.start('ferret-1', 'desk'));
    await interact(() => r.listeners().onOpen?.());
    await interact(() => r.listeners().onFrame?.(unit({ reply: 'ready' })));
    // The machine's voice is ready, yet the line is the phone's: the device's own voice says it, as it lands, and the machine is sent nothing.
    expect(
      r.store
        .live('ferret-1')
        ?.say({ id: 'Read on the phone.', text: 'Read on the phone.', kind: 'first' }, () => undefined),
    ).toBe(true);
    expect(r.said).toEqual(['Read on the phone.']);
    expect(r.lineFrames()).toEqual([]);
    expect(said(r).sentence).not.toContain('cannot play');
  });

  test('turning the choice on mid-chat moves the next line to the phone without a new stream', async () => {
    const r = rig();
    const settings = new LiveVoiceSettingsStore(null);
    mounted = await mount(<LiveVoiceSettingsProvider store={settings}>{tree(r)}</LiveVoiceSettingsProvider>);
    await interact(() => r.store.start('ferret-1', 'desk'));
    await interact(() => r.listeners().onOpen?.());
    await interact(() => r.listeners().onFrame?.(unit({ reply: 'ready' })));
    const none = (): void => undefined;
    expect(r.store.live('ferret-1')?.say({ id: 'One.', text: 'One.', kind: 'first' }, none)).toBe(true);
    await interact(() => void settings.update({ replyOnPhone: true }));
    expect(r.store.live('ferret-1')?.say({ id: 'Two.', text: 'Two.', kind: 'line' }, none)).toBe(true);
    expect(r.said).toEqual(['Two.']);
    expect(r.lineFrames().map(frame => frame.t)).toEqual(['speak']);
    expect(r.starts).toHaveLength(1);
  });

  describe("V1: this phone's own voice says each line as it lands", () => {
    const onPhone = async (r: ReturnType<typeof rig>): Promise<void> => {
      const settings = new LiveVoiceSettingsStore(null);
      settings.update({ replyOnPhone: true });
      mounted = await mount(<LiveVoiceSettingsProvider store={settings}>{tree(r)}</LiveVoiceSettingsProvider>);
      await interact(() => r.store.start('ferret-1', 'desk'));
      await interact(() => r.listeners().onOpen?.());
      await interact(() => r.listeners().onFrame?.(unit({ reply: 'ready' })));
    };

    test('a line closed mid-turn (the turn is still working) is spoken at once; the machine is sent nothing', async () => {
      const r = rig();
      await onPhone(r);
      const told: string[] = [];
      await interact(
        () =>
          void r.store
            .live('ferret-1')
            ?.say({ id: 'row#0', text: 'Looking at it.', kind: 'first' }, outcome => told.push(outcome)),
      );
      expect(r.said).toEqual(['Looking at it.']);
      expect(told).toEqual([]);
      expect(r.lineFrames()).toEqual([]);
      expect(said(r).voice).toBe('device');
    });

    test("the microphone is not muted under the phone's voice (it is local only, V3); only the person's Mute mutes", async () => {
      const r = rig();
      await onPhone(r);
      await talk(r, QUIET, 3);
      await interact(
        () => void r.store.live('ferret-1')?.say({ id: 'row#0', text: 'Working.', kind: 'first' }, () => undefined),
      );
      expect(said(r).state).not.toBe('muted');
      expect(r.micIsMuted()).toBe(false);
    });

    test('Mute reply voice stops a phone line that is being said and refuses the next one', async () => {
      const r = rig();
      await onPhone(r);
      const told: string[] = [];
      await interact(
        () => void r.store.live('ferret-1')?.say({ id: 'row#0', text: 'Working.', kind: 'first' }, o => told.push(o)),
      );
      await interact(() => r.store.setReplyMuted('ferret-1', true));
      expect(r.phone.stops).toBeGreaterThan(0);
      expect(told).toEqual(['hushed']);
      expect(r.store.live('ferret-1')?.say({ id: 'row#1', text: 'More.', kind: 'line' }, () => undefined)).toBe(false);
      expect(r.said).toEqual(['Working.']);
    });

    test('a device with no speech at all leaves the line to the end-of-turn reading', async () => {
      const r = rig();
      r.phone.supported = false;
      await onPhone(r);
      expect(
        r.store.live('ferret-1')?.say({ id: 'row#0', text: 'Nobody hears.', kind: 'first' }, () => undefined),
      ).toBe(false);
    });

    test('leaving voice mode with a phone line waiting stops the voice and tells the reader it was not played', async () => {
      const r = rig();
      await onPhone(r);
      const told: string[] = [];
      await interact(
        () => void r.store.live('ferret-1')?.say({ id: 'row#0', text: 'Working.', kind: 'first' }, o => told.push(o)),
      );
      await mounted?.unmount();
      mounted = null;
      expect(told).toEqual(['unplayed']);
      expect(r.phone.stops).toBeGreaterThan(0);
    });
  });

  test('a device whose decoder opened shows no such note and gives the machine its lines', async () => {
    const r = rig();
    await begin(r);
    expect(said(r).sentence).not.toContain('cannot play');
    expect(
      r.store.live('ferret-1')?.say({ id: 'Said by desk.', text: 'Said by desk.', kind: 'first' }, () => undefined),
    ).toBe(true);
  });

  test('ending voice mode takes the voice back from live lines', async () => {
    const r = rig();
    await begin(r);
    expect(r.store.live('ferret-1')).toBeDefined();
    await interact(() => r.store.end('ferret-1'));
    expect(r.store.live('ferret-1')).toBeUndefined();
  });
});

/**
 * A timed frame: `samples` of sound of line 0, and, on the first, the line's one piece with where each of its three words starts
 * (0, 30 and 50 ms). The fake player reports half of what was played: after one 640-sample frame it is 20 ms in, after two 40 ms,
 * after three 60 ms, which is word one, two and three.
 */
const timedFrame = (samples: number, text: string | null): Uint8Array =>
  unit({
    audio: { id: 0, samples, last: false },
    ...(text === null ? {} : { line: { id: 0, offset: 0, total: text.length, text, wordsMs: [0, 30, 50] } }),
  });
/** A mark is read off the player on a tick of 100 ms. */
const TEXT = 'Fix the build';
const clockOf = pageClock();
const tick = (): Promise<void> => clockOf.wait(160);

describe('S5: the words said are marked on the page, whichever voice says them', () => {
  test('a live line in the machine voice marks each word, in order, from the S4 timings, and clears when it ends', async () => {
    const r = rig();
    const heard: ({ readonly text: string; readonly charEnd: number } | null)[] = [];
    const stop = readingMark.subscribe(() => heard.push(readingMark.current()));
    try {
      await begin(r);
      await interact(
        () => void r.store.live('ferret-1')?.say({ id: 'Fix', text: 'Fix the build', kind: 'first' }, () => undefined),
      );
      await interact(() => r.listeners().onFrame?.(timedFrame(640, TEXT)));
      await tick();
      await interact(() => r.listeners().onFrame?.(timedFrame(640, null)));
      await tick();
      await interact(() => r.listeners().onFrame?.(timedFrame(640, null)));
      await tick();
      expect(r.played).toHaveLength(3);
      expect(heard).toEqual([
        { text: 'Fix the build', charEnd: 3 },
        { text: 'Fix the build', charEnd: 7 },
        { text: 'Fix the build', charEnd: 13 },
      ]);
      // Hushing it (the person talks over it) clears the mark.
      await interact(() => r.store.live('ferret-1')?.quiet());
      expect(heard.at(-1)).toBeNull();
    } finally {
      stop();
      readingMark.set(null);
    }
  });

  test('the end-of-turn reading in the machine voice marks each word, in order, from the S4 timings', async () => {
    const r = rig();
    await begin(r);
    await interact(() => r.controller.read('k', '<voice>Fix the build.</voice>'));
    expect(r.lineFrames()).toEqual([{ t: 'speak', id: 0, text: 'Fix the build.' }]);
    await interact(() => r.listeners().onFrame?.(timedFrame(640, 'Fix the build.')));
    await tick();
    await interact(() => r.listeners().onFrame?.(timedFrame(640, null)));
    await tick();
    await interact(() => r.listeners().onFrame?.(timedFrame(640, null)));
    await tick();
    expect(r.marks).toEqual([
      { text: 'Fix the build.', charEnd: 3 },
      { text: 'Fix the build.', charEnd: 7 },
      { text: 'Fix the build.', charEnd: 14 },
    ]);
  });

  test("a live line in this phone's own voice marks the words that voice says, and only while it says that line", async () => {
    const r = rig();
    const settings = new LiveVoiceSettingsStore(null);
    settings.update({ replyOnPhone: true });
    const heard: ({ readonly text: string; readonly charEnd: number } | null)[] = [];
    const stop = readingMark.subscribe(() => heard.push(readingMark.current()));
    try {
      mounted = await mount(<LiveVoiceSettingsProvider store={settings}>{tree(r)}</LiveVoiceSettingsProvider>);
      await interact(() => r.store.start('ferret-1', 'desk'));
      await interact(() => r.listeners().onOpen?.());
      await interact(() => r.listeners().onFrame?.(unit({ reply: 'ready' })));
      // Before a line is handed to the voice nobody listens to its words.
      expect(r.wordListeners()).toBe(0);
      await interact(
        () => void r.store.live('ferret-1')?.say({ id: 'Fix', text: 'Fix the build', kind: 'first' }, () => undefined),
      );
      expect(r.said).toEqual(['Fix the build']);
      expect(r.wordListeners()).toBe(1);
      await interact(() => {
        r.phoneSays({ segment: 0, charEnd: 3 });
        r.phoneSays({ segment: 0, charEnd: 7 });
        r.phoneSays({ segment: 0, charEnd: 13 });
      });
      expect(heard).toEqual([
        { text: 'Fix the build', charEnd: 3 },
        { text: 'Fix the build', charEnd: 7 },
        { text: 'Fix the build', charEnd: 13 },
      ]);
      // Stopping the line stops listening and clears the mark.
      await interact(() => r.store.live('ferret-1')?.quiet());
      expect(r.wordListeners()).toBe(0);
      expect(heard.at(-1)).toBeNull();
    } finally {
      stop();
      readingMark.set(null);
    }
  });
});

describe('V1: the voice-mode session is named once and the stream says that name every time it opens', () => {
  test('a stream that reopens inside the session (a new client, a dropped carrier) carries the same name; a new voice mode, a new one', async () => {
    const r = rig();
    await begin(r);
    const session = r.store.get('ferret-1').session;
    expect(r.starts[0]).toMatchObject({ purpose: 'chat', ferretId: 'ferret-1', session });
    // The carrier changed under the same voice mode: the panel opens another stream.
    const second = { ...r.client };
    await mounted?.render(tree(r, second));
    await interact(() => r.listeners().onOpen?.());
    expect(r.starts).toHaveLength(2);
    expect(r.starts[1]?.session).toBe(session);
    await interact(() => r.store.end('ferret-1'));
    await interact(() => r.store.start('ferret-1', 'desk'));
    await interact(() => r.listeners().onOpen?.());
    expect(r.starts.at(-1)?.session).not.toBe(session);
  });
});
