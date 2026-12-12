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
import type { SpeakerPort } from '../../../app/lib/voice-chat/ports.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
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
  let stops = 0;
  /** This device's sound decoder could not open (B5-7). */
  const decoder = { broken: false };
  const fakePlayer: ReplyPlayer = {
    failed: () => decoder.broken,
    // The person has heard half of what was played, all of it line 0.
    position: () =>
      played.length === 0 ? undefined : { id: 0, samples: played.reduce((all, samples) => all + samples, 0) / 2 },
    play: (_packets, samples) => void played.push(samples),
    stop: () => {
      stops += 1;
    },
    remainingMs: () => 0,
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
  const liveVoice: SpeakerPort = {
    get supported() {
      return phone.supported;
    },
    voices: () => [],
    unlock: () => undefined,
    speak: request => void said.push(request.segments.join(' ')),
    stop: () => {
      phone.stops += 1;
    },
  };
  return {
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
    controller: createReadAloud({ speaker: device, language: () => 'en-US' }),
    store: createVoiceModeStore(),
    listeners: () => listeners,
    pcm: (pcm: Int16Array) => onUnit?.(unitOf(pcm, micMuted)),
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
  await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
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

  test('talking over a live line stops the sound at 300 ms and hushes the machine', async () => {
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
    await talk(r, SPEECH, needed - 1);
    expect(r.stops()).toBe(stopsBefore);
    await talk(r, SPEECH, 1);
    expect(r.stops()).toBeGreaterThan(stopsBefore);
    expect(r.lineFrames().at(-1)).toEqual({ t: 'hush', cut: { id: 0, samples: 50 } });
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
    expect(said(r).sentence).toContain("This device cannot play desk's voice, so its own voice reads the replies.");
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
