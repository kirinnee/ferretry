import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import type { ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { STREAM_CLOSES, type StreamSnapshot } from '../../../contract/index.ts';
import type { VoicePluginClient } from '../../../app/shell-voice.ts';
import { VoiceModeButton } from '../../../app/components/voice-mode-button.tsx';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import {
  type MicSource,
  type MicState,
  type MicUnit,
  VOICE_STREAM_ROUTE,
} from '../../../app/lib/stream/voice-stream.ts';
import { PANEL_CLASS, downUnit, micUnit, sentUnit, unitValue } from '../../support/app/stream-wire.ts';
import { readReplySpeed } from '../../../app/lib/reply-speed-config.ts';
import { voiceSurfaces } from '../../../app/surfaces.tsx';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { IDLE, type ReadAloudController, type ReadAloudState } from '../../../app/lib/voice-chat/read-aloud.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { pageClock } from '../../support/app/page-clock.ts';

/**
 * Voice mode's runner beside the composer (`conversation.composer`), against a fake machine: there is NO panel (the composer
 * is never hidden or replaced), one chat stream opens for THIS ferret, what the machine is doing goes to the store for the
 * Talk button to show, mute is zero samples, a reply being read mutes the microphone, ending leaves the composer as it was,
 * and a refusal leaves a sentence.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NONCE = 'aaaaaaaaaaaaaaaa';
const unit = (patch: Partial<StreamSnapshot> = {}): Uint8Array => downUnit({ nonce: NONCE, ...patch }, [], PANEL_CLASS);

const rig = (call?: (route: string, init?: unknown) => Promise<unknown>) => {
  const sent: (string | Uint8Array)[] = [];
  const closes: (number | undefined)[] = [];
  let listeners!: PluginSocketListeners;
  let onUnit: ((unit: MicUnit) => void) | undefined;
  let micMuted = false;
  /** Whether the microphone is local only (the phone's voice speaks): the page hears it, zeros are sent. */
  let localOnly = false;
  let micStops = 0;
  let micResumes = 0;
  let tellMic: ((state: MicState) => void) | undefined;
  let opened = 0;
  const socket: PluginSocket = {
    send: frame => void sent.push(frame),
    close: code => void closes.push(code),
  };
  const client = {
    ...(call === undefined ? {} : { call: call as VoicePluginClient['call'] }),
    socket: (route: string, _params: unknown, given: PluginSocketListeners) => {
      expect(route).toBe(VOICE_STREAM_ROUTE);
      opened += 1;
      listeners = given;
      return socket;
    },
  };
  const mic: MicSource = {
    start: async (next, _linkClass, _failed, onState) => {
      onUnit = next;
      tellMic = onState;
    },
    resume: async () => {
      micResumes += 1;
    },
    // The real microphone makes the silence of a mute itself: so does this one.
    setMuted: muted => {
      micMuted = muted;
    },
    setLocalOnly: on => {
      localOnly = on;
    },
    stop: () => {
      micStops += 1;
    },
  };
  let reading: ReadAloudState = IDLE;
  const heard = new Set<() => void>();
  const silences: boolean[] = [];
  const reader = {
    supported: true,
    setSilent: (on: boolean) => void silences.push(on),
    attach: () => undefined,
    stop: () => undefined,
    onCut: () => () => undefined,
    getState: () => reading,
    subscribe: (listener: () => void) => {
      heard.add(listener);
      return () => heard.delete(listener);
    },
  } as unknown as ReadAloudController;
  const createMic = () => mic;
  const store = createVoiceModeStore();
  return {
    sent,
    closes,
    silences,
    store,
    client,
    reader,
    createMic,
    listeners: () => listeners,
    opened: () => opened,
    micStops: () => micStops,
    micResumes: () => micResumes,
    micMuted: () => micMuted,
    localOnly: () => localOnly,
    tellMic: (state: MicState) => interact(() => tellMic?.(state)),
    pcm: (value: number) => onUnit?.(micUnit(micMuted ? 0 : value)),
    setReading: async (on: boolean) => {
      reading = on ? { ...IDLE, status: 'reading', key: 'k' } : IDLE;
      await interact(() => {
        for (const listener of [...heard]) listener();
      });
    },
    uplinks: () =>
      sent.filter((frame): frame is Uint8Array => typeof frame !== 'string').map(frame => sentUnit(frame, PANEL_CLASS)),
  };
};

const tree = (
  r: ReturnType<typeof rig>,
  turn: { state: 'working' | 'your-turn' | 'needs-input' | null; live: boolean } = { state: 'your-turn', live: true },
): ReactElement => (
  <ReadAloudProvider controller={r.reader}>
    <VoiceModeSlot
      client={r.client}
      createMic={r.createMic}
      fallback={<textarea data-composer="" />}
      ferretId="ferret-1"
      store={r.store}
      turn={turn}
    />
  </ReadAloudProvider>
);

const settle = async (): Promise<void> => {
  await interact(() => new Promise(resolve => setImmediate(resolve)));
};
const q = (selector: string): Element | null => mounted?.container.querySelector(selector) ?? null;
const text = (selector: string): string => q(selector)?.textContent ?? '';
/** What the Talk button is told: the runner's one output while voice mode is on. */
const said = (r: ReturnType<typeof rig>) => r.store.get('ferret-1').status;

const start = async (r: ReturnType<typeof rig>): Promise<void> => {
  await interact(() => r.store.start('ferret-1', 'desk'));
  await interact(() => r.listeners().onOpen?.());
  await settle();
};

const clockOf = pageClock();

describe('two machines on one page', () => {
  /** A machine's client that keeps its voice.yaml, and counts what is written to it. */
  const machine = () => {
    const file = { text: '', writes: 0 };
    const r = rig(async (route, init) => {
      if (route === 'GET /v1/config/file') return { text: file.text, etag: `e${file.writes}` };
      if (route !== 'PUT /v1/config/file') return {};
      file.text = (init as { body: { text: string } }).body.text;
      file.writes += 1;
      return { outcome: 'applied' };
    });
    return { r, file };
  };

  test('"faster" said in a call changes the machine the call runs on, not the one that was opened last', async () => {
    const [first, last] = [machine(), machine()];
    voiceSurfaces(first.r.client as never);
    voiceSurfaces(last.r.client as never);
    mounted = await mount(tree(first.r));
    await start(first.r);
    await interact(() =>
      first.r.listeners().onFrame(unit({ turn: 1, last: { turn: 1, outcome: 'dropped', code: 'speed_faster' } })),
    );
    for (let turn = 0; turn < 10; turn += 1) await settle();
    expect(readReplySpeed(first.file.text)).toBe(1.2);
    expect(first.file.writes).toBe(1);
    expect(last.file.writes).toBe(0);
    expect(text('[data-voice-speed-note]')).toBe('Reply speed 1.2×. Not sent to the ferret.');
  });
});

describe('voice mode in front of the composer', () => {
  test('off: the composer is drawn as it was and nothing opens', async () => {
    const r = rig();
    mounted = await mount(tree(r));
    expect(q('[data-composer]')).not.toBeNull();
    expect(q('[data-voice-mode]')).toBeNull();
    expect(r.opened()).toBe(0);
  });

  test('on: no panel opens, the composer stays exactly as it was and shown, and one chat stream opens for this ferret', async () => {
    const r = rig();
    mounted = await mount(tree(r));
    const box = q('[data-composer]') as HTMLTextAreaElement;
    box.value = 'half a thought';
    await start(r);
    expect(r.opened()).toBe(1);
    expect(JSON.parse(r.sent[0] as string)).toEqual({
      t: 'start',
      v: 2,
      codec: 'opus',
      class: 'clean', // a call opens clean whatever the cold link reads (it steps down only after a sustained failure)
      purpose: 'chat',
      ferretId: 'ferret-1',
      session: expect.stringMatching(/^vm-[0-9a-f-]{36}$/u),
      style: 'quick',
      // the speaker lock is OFF unless the person turned it on (Settings › Voice mode › Only my voice; owner 2026-12-25)
      speaker: 'off',
      timeline: 1,
      behind: 1,
    });
    // The overlay is gone: nothing but the composer is drawn, and it is not hidden.
    expect(q('[data-voice-mode]')).toBeNull();
    expect(q('[data-voice-mode-status]')).toBeNull();
    expect(mounted.container.querySelectorAll('section').length).toBe(0);
    expect(q('[data-composer]')).toBe(box);
    expect(box.closest('[style*="display: none"]')).toBeNull();
    expect(box.value).toBe('half a thought');
  });

  test("ending (the Talk button's Stop) closes the stream, stops the microphone, tells the machine, and leaves the same composer with its draft", async () => {
    const r = rig();
    mounted = await mount(tree(r));
    const box = q('[data-composer]') as HTMLTextAreaElement;
    box.value = 'keep me';
    await start(r);
    await interact(() => r.store.end('ferret-1'));
    expect(r.uplinks().at(-1)?.control).toBe('end');
    expect(r.closes).toEqual([1000]);
    expect(r.micStops()).toBe(1);
    expect(r.store.get('ferret-1').active).toBe(false);
    expect(q('[data-composer]')).toBe(box);
    expect(box.value).toBe('keep me');
    expect(q('[data-voice-mode-notice]')).toBeNull();
  });

  test("tells the Talk button the machine's state, in words, and Working while the ferret works; draws nothing itself", async () => {
    const r = rig();
    mounted = await mount(tree(r));
    await start(r);
    await interact(() => r.pcm(1)); // the microphone is heard; the machine is still loading
    expect(said(r).sentence).toContain('Loading speech on desk');
    expect(said(r).state).toBe('loading');
    await interact(() => r.listeners().onFrame(unit()));
    expect(said(r).sentence).toContain('Listening');
    expect(said(r).state).toBe('listening');
    await interact(() =>
      r.listeners().onFrame(
        unit({
          state: 'hearing',
          turn: 1,
          words: { turn: 1, rev: 0, offset: 0, total: 9, text: 'fix tests', final: false },
        }),
      ),
    );
    expect(said(r).sentence).toContain('Hearing you');
    // What was heard is the person's message in the chat once it is sent: it is not drawn here as live words.
    expect(mounted.container.textContent).not.toContain('fix tests');
    expect(q('[data-voice-mode-words]')).toBeNull();
    // A turn that went well needs no sentence (the chat shows the message); one that did not says so.
    await interact(() => r.listeners().onFrame(unit({ turn: 1, last: { turn: 1, outcome: 'sent' } })));
    expect(said(r).sentence).not.toContain('Sent.');
    await interact(() => r.listeners().onFrame(unit({ turn: 2, last: { turn: 2, outcome: 'failed' } })));
    expect(said(r).sentence).toContain('could not turn that into words');
    await mounted.render(tree(r, { state: 'working', live: true }));
    expect(said(r).sentence).toContain('Working');
    expect(said(r).state).toBe('working');
    // A turn the chat did not read live from the daemon is never claimed as working.
    await mounted.render(tree(r, { state: 'working', live: false }));
    expect(said(r).sentence).toContain('Listening');
  });

  test('a Mute (from the lock screen: there is no Mute button) uploads zero samples and says so; Unmute brings the audio back', async () => {
    const r = rig();
    mounted = await mount(tree(r));
    await start(r);
    await interact(() => r.store.setMuted('ferret-1', true));
    r.pcm(900);
    r.pcm(900);
    const muted = r.uplinks().slice(-2);
    expect(muted[0]?.control).toBe('muted');
    expect(unitValue(muted[1]?.packet ?? micUnit(1).packet)).toBe(0);
    expect(said(r).sentence).toContain('Muted');
    expect(said(r).state).toBe('muted');
    await interact(() => r.store.setMuted('ferret-1', false));
    r.pcm(900);
    r.pcm(900);
    const back = r.uplinks().slice(-2);
    expect(back[0]?.control).toBe('unmuted');
    expect(unitValue(back[1]?.packet ?? new Uint8Array(2))).toBe(900);
  });

  test('while a reply is read aloud the microphone is local only (the page listens, the machine is not told Mute), and it returns when the reading ends', async () => {
    const r = rig();
    mounted = await mount(tree(r));
    await start(r);
    await interact(() => r.pcm(1));
    await r.setReading(true);
    expect(r.localOnly()).toBe(true);
    expect(r.micMuted()).toBe(false);
    r.pcm(700);
    r.pcm(700);
    expect(
      r
        .uplinks()
        .slice(-2)
        .every(sent => sent.control !== 'muted'),
    ).toBe(true);
    expect(said(r).sentence).toContain('Reading the reply');
    expect(said(r).voice).toBe('device');
    await r.setReading(false);
    expect(r.localOnly()).toBe(false);
    r.pcm(700);
    expect(unitValue(r.uplinks().at(-1)?.packet ?? new Uint8Array(2))).toBe(700);
  });

  test("a refusal in the machine's own sentence ends voice mode, gives the composer back and leaves the sentence", async () => {
    const r = rig();
    mounted = await mount(tree(r));
    await start(r);
    await interact(() =>
      r
        .listeners()
        .onFrame(unit({ error: { code: 'fleet_not_granted', message: 'Voice chat needs fleet permission.' } })),
    );
    await interact(() => r.listeners().onClose('voice chat needs the fleet permission as well', 4403));
    expect(r.store.get('ferret-1').active).toBe(false);
    expect(text('[data-voice-mode-notice]')).toContain('Voice chat needs fleet permission.');
    expect(q('[data-composer]')).not.toBeNull();
    await interact(() => (q('[data-voice-mode-notice] button') as HTMLButtonElement).click());
    expect(q('[data-voice-mode-notice]')).toBeNull();
  });

  test.each([
    [4401, 'This device may no longer use voice on this machine.'],
    [4403, 'Voice mode also needs permission to talk to ferrets on this machine.'],
  ])(
    'a refused close with code %i and no sentence of its own is said in words, and not reopened',
    async (code, sentence) => {
      const r = rig();
      mounted = await mount(tree(r));
      await start(r);
      await interact(() => r.listeners().onClose('closed', code));
      expect(text('[data-voice-mode-notice]')).toContain(sentence);
      expect(r.store.get('ferret-1').active).toBe(false);
    },
  );

  test.each([4408, 4429, 4450, 1011])(
    'a close with code %i is not the end: voice mode stays on and reopens the stream ("Reconnecting…"), never on the phone',
    async code => {
      const r = rig();
      mounted = await mount(tree(r));
      await start(r);
      await interact(() => r.listeners().onClose(code === 4429 ? STREAM_CLOSES.busy.reason : 'closed', code));
      expect(r.store.get('ferret-1')).toMatchObject({ active: true, notice: null });
      // This made-up device has neither a player nor a voice, and the page says that too.
      expect(r.store.get('ferret-1').status.sentence).toStartWith('Reconnecting…');
    },
  );

  test('a microphone that is refused ends voice mode with what to do', async () => {
    const r = rig();
    const refused: MicSource = {
      start: async () => {
        throw new Error('denied');
      },
      setMuted: () => undefined,
      stop: () => undefined,
    };
    const trial = { ...r, createMic: () => refused };
    mounted = await mount(tree(trial));
    await interact(() => r.store.start('ferret-1', 'desk'));
    await interact(() => r.listeners().onOpen?.());
    await settle();
    expect(text('[data-voice-mode-notice]')).toContain('microphone could not be opened');
    expect(r.store.get('ferret-1').active).toBe(false);
  });

  test('a browser with no way to open a stream says so and keeps the composer', async () => {
    const r = rig();
    mounted = await mount(
      <VoiceModeSlot
        client={{ socket: undefined }}
        fallback={<textarea data-composer="" />}
        ferretId="ferret-1"
        store={r.store}
        turn={undefined}
      />,
    );
    await interact(() => r.store.start('ferret-1', 'desk'));
    await settle();
    expect(text('[data-voice-mode-notice]')).toContain('cannot open a voice stream');
    expect(q('[data-composer]')).not.toBeNull();
  });

  test('leaving the chat while voice mode is on ends it and closes the stream', async () => {
    const r = rig();
    mounted = await mount(tree(r));
    await start(r);
    await mounted.unmount();
    mounted = null;
    expect(r.store.get('ferret-1').active).toBe(false);
    expect(r.micStops()).toBe(1);
  });
});

describe('the microphone paused, not ended (V-11, B-3)', () => {
  const warm = async (r: ReturnType<typeof rig>): Promise<void> => {
    await start(r);
    await interact(() => r.listeners().onFrame(unit()));
  };

  test('a paused microphone keeps the stream open, mutes it the way Mute does, and says so', async () => {
    const r = rig();
    mounted = await mount(tree(r));
    await warm(r);
    await r.tellMic({ paused: true });
    expect(said(r).sentence).toContain('Mic paused');
    expect(said(r).state).toBe('muted');
    expect(r.micMuted()).toBe(true);
    expect(r.closes).toHaveLength(0);
    expect(r.store.get('ferret-1').active).toBe(true);
    // The person's own Mute is untouched.
    expect(r.store.get('ferret-1').muted).toBe(false);
  });

  test('M3: paused while the page is VISIBLE shows Resume (nothing else brings the mic back), and it asks the mic again', async () => {
    const r = rig();
    mounted = await mount(tree(r));
    await warm(r);
    await r.tellMic({ paused: true });
    expect(said(r).sentence).toContain('Mic paused');
    expect(text('[data-voice-mode-resume-notice]')).toContain('Tap Resume');
    const resume = q('[data-voice-mode-resume]') as HTMLButtonElement;
    expect(resume.textContent).toContain('Resume');
    await interact(() => resume.click());
    expect(r.micResumes()).toBe(1);
  });

  test('M3: paused while the page is HIDDEN has no Resume (the mic reopens by itself); it shows once the page is back', async () => {
    const r = rig();
    mounted = await mount(tree(r));
    await warm(r);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    await interact(() => void document.dispatchEvent(new Event('visibilitychange')));
    await r.tellMic({ paused: true });
    expect(q('[data-voice-mode-resume]')).toBeNull();
    expect(said(r).sentence).toContain('back when this page is');
    Reflect.deleteProperty(document, 'visibilityState');
    await interact(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(q('[data-voice-mode-resume]')).not.toBeNull();
  });

  test('the microphone coming back unmutes it and says "Mic back" for a moment', async () => {
    const r = rig();
    mounted = await mount(tree(r));
    await warm(r);
    await r.tellMic({ paused: true });
    await r.tellMic({ paused: false });
    expect(r.micMuted()).toBe(false);
    expect(q('[data-voice-mode-resume]')).toBeNull();
    expect(said(r).sentence).toContain('Mic back.');
    expect(said(r).sentence).not.toContain('Listening');
    await interact(() => r.pcm(1)); // real sound leaves again
    expect(said(r).sentence).toContain('Listening');
    await clockOf.wait(3_100);
    expect(said(r).sentence).not.toContain('Mic back');
  }, 10_000);

  test('a reopen that failed shows why and a Resume button, which asks the microphone to try again', async () => {
    const r = rig();
    mounted = await mount(tree(r));
    await warm(r);
    await r.tellMic({ paused: true, failure: 'The microphone is blocked. Allow it for this site, then tap Resume.' });
    expect(said(r).sentence).toContain('blocked');
    expect(text('[data-voice-mode-resume-notice]')).toContain('blocked');
    const resume = q('[data-voice-mode-resume]') as HTMLButtonElement;
    expect(resume.textContent).toContain('Resume');
    await interact(() => resume.click());
    expect(r.micResumes()).toBe(1);
  });

  test('the person’s Mute stays on when the microphone comes back', async () => {
    const r = rig();
    mounted = await mount(tree(r));
    await warm(r);
    await interact(() => r.store.setMuted('ferret-1', true));
    await r.tellMic({ paused: true });
    await r.tellMic({ paused: false });
    expect(r.micMuted()).toBe(true);
    expect(said(r).sentence).toContain('Muted');
  });

  test('the "keep Ferretry open" banner is gone: a hidden page changes nothing the person sees', async () => {
    const r = rig();
    mounted = await mount(tree(r));
    await warm(r);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    await interact(() => void document.dispatchEvent(new Event('visibilitychange')));
    Reflect.deleteProperty(document, 'visibilityState');
    expect(q('[data-voice-mode-keep-open]')).toBeNull();
    expect(said(r).sentence).not.toContain('Keep Ferretry');
  });

  test('a new stream starts un-paused', async () => {
    const r = rig();
    mounted = await mount(tree(r));
    await warm(r);
    await r.tellMic({ paused: true });
    await interact(() => r.store.end('ferret-1'));
    await start(r);
    expect(said(r).sentence).not.toContain('Mic paused');
  });

  test('the lock-screen controls name the ferret while voice mode is on', async () => {
    const handlers = new Map<string, (() => void) | null>();
    const session = {
      metadata: null as unknown,
      playbackState: 'none',
      setActionHandler: (a: string, h: (() => void) | null) => void handlers.set(a, h),
    };
    Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: session });
    (globalThis as { MediaMetadata?: unknown }).MediaMetadata = class {
      constructor(readonly init: { artist: string }) {}
    };
    const r = rig();
    mounted = await mount(tree(r));
    await warm(r);
    // A surface with no call board has no name to give: the id as it is, never a title-cased id.
    expect((session.metadata as { init: { artist: string } }).init.artist).toBe('ferret-1');
    await interact(() => handlers.get('stop')?.());
    expect(r.store.get('ferret-1').active).toBe(false);
    Reflect.deleteProperty(navigator, 'mediaSession');
    Reflect.deleteProperty(globalThis, 'MediaMetadata');
  });
});

/** The Talk controls and the runner together, on one store, as the page has them. */
const withControls = (r: ReturnType<typeof rig>): ReactElement => (
  <ReadAloudProvider controller={r.reader}>
    <VoiceModeButton
      client={{ call: async () => ({}), socket: undefined } as never}
      ferretId="ferret-1"
      store={r.store}
    />
    <VoiceModeSlot
      client={r.client}
      createMic={r.createMic}
      fallback={<textarea data-composer="" />}
      ferretId="ferret-1"
      store={r.store}
      turn={{ state: 'your-turn', live: true }}
    />
  </ReadAloudProvider>
);

describe('the mute buttons, end to end', () => {
  test('Mute microphone: no audio leaves (every unit after the press is silence), the waveform level reads flat, and Unmute brings it back', async () => {
    const r = rig();
    mounted = await mount(withControls(r));
    await start(r);
    r.pcm(900);
    expect(r.store.level('ferret-1')).toBeGreaterThan(0);
    expect(unitValue(r.uplinks().at(-1)?.packet ?? micUnit(1).packet)).toBe(900);

    await interact(() => (q('[data-voice-mode-mic-mute]') as HTMLButtonElement).click());
    expect(r.micMuted()).toBe(true);
    r.pcm(900);
    r.pcm(900);
    r.pcm(900);
    const afterMute = r.uplinks().slice(-3);
    expect(afterMute.every(entry => unitValue(entry.packet) === 0)).toBe(true);
    expect(afterMute[0]?.control).toBe('muted');
    expect(r.store.level('ferret-1')).toBe(0);
    expect(q('[data-voice-mode-mic-mute]')?.getAttribute('aria-pressed')).toBe('true');
    // The stream stays open (a mute is not a stop), and the machine was told.
    expect(r.closes).toHaveLength(0);

    await interact(() => (q('[data-voice-mode-mic-mute]') as HTMLButtonElement).click());
    r.pcm(900);
    r.pcm(900);
    expect(r.uplinks().slice(-2)[0]?.control).toBe('unmuted');
    expect(unitValue(r.uplinks().at(-1)?.packet ?? new Uint8Array(2))).toBe(900);
  });

  test('Mute reply voice: the reader is told to say nothing, the microphone is untouched, and Unmute gives speech back; ending always gives it back', async () => {
    const r = rig();
    mounted = await mount(withControls(r));
    await start(r);
    expect(r.silences).toEqual([]);
    await interact(() => (q('[data-voice-mode-reply-mute]') as HTMLButtonElement).click());
    expect(r.silences).toEqual([true]);
    expect(r.micMuted()).toBe(false);
    expect(q('[data-voice-mode-reply-mute]')?.getAttribute('aria-pressed')).toBe('true');
    await interact(() => (q('[data-voice-mode-reply-mute]') as HTMLButtonElement).click());
    expect(r.silences).toEqual([true, false]);
    await interact(() => (q('[data-voice-mode-reply-mute]') as HTMLButtonElement).click());
    await interact(() => (q('[data-voice-mode-start]') as HTMLButtonElement).click());
    expect(r.silences).toEqual([true, false, true, false]);
    expect(r.store.get('ferret-1').active).toBe(false);
  });

  test('Stop (the Talk controls) closes the stream, stops the microphone and tells the machine', async () => {
    const r = rig();
    mounted = await mount(withControls(r));
    await start(r);
    await interact(() => (q('[data-voice-mode-start]') as HTMLButtonElement).click());
    expect(r.uplinks().at(-1)?.control).toBe('end');
    expect(r.closes).toEqual([1000]);
    expect(r.micStops()).toBe(1);
  });
});

describe('the screen is kept awake while voice mode is on', () => {
  test('a wake lock is held while it runs and let go when it ends', async () => {
    let held = 0;
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request: async () => {
          held += 1;
          return {
            release: async () => {
              held -= 1;
            },
            addEventListener: () => undefined,
          };
        },
      },
    });
    const r = rig();
    mounted = await mount(tree(r));
    await start(r);
    expect(held).toBe(1);
    await interact(() => r.store.end('ferret-1'));
    await settle();
    expect(held).toBe(0);
    Reflect.deleteProperty(navigator, 'wakeLock');
  });
});

describe('voice mode on a server render', () => {
  test('a page drawn on the server (no microphone, no stream) shows the composer, never the panel', () => {
    const r = rig();
    r.store.start('ferret-1', 'desk');
    const html = renderToString(tree(r));
    expect(html).toContain('data-composer');
    expect(html).not.toContain('data-voice-mode="on"');
  });
});

/** The reply's speed, read once by a call whose page drew the surfaces (another suite of this process may have). */
const SPEED_READ = 'GET /v1/config/file';
/** What the call does beside looking into a stopped ferret: the warm call, the speed and the fast-voice notice's two reads (`fast-voice.tsx`). */
const NOT_ABOUT_STOPPED = new Set([
  'POST /v1/voice/warm',
  'GET /v1/voice/engine',
  'GET /v1/voice/reply-voice',
  SPEED_READ,
]);

describe('a ferret that is stopped', () => {
  const REFUSED = { turn: 1, outcome: 'failed', code: 'send_refused' } as const;
  /** A machine whose ferret reads as `state`; every call it gets is kept. */
  const machine = (state: string) => {
    const calls: string[] = [];
    return {
      calls,
      call: async (route: string) => {
        calls.push(route);
        return route === 'GET /v1/ferrets/:ferretId' ? { state } : {};
      },
    };
  };

  test('a send the machine refused, to a ferret that is stopped, says so with Resume (never "Listening.") and ends voice mode', async () => {
    const m = machine('stopped');
    const r = rig(m.call);
    mounted = await mount(tree(r));
    await start(r);
    await interact(() => r.listeners().onFrame(unit({ turn: 1, last: REFUSED })));
    await settle();
    const state = r.store.get('ferret-1');
    expect(state).toMatchObject({ active: false, notice: 'This ferret is stopped', stopped: true });
    expect(text('[data-voice-mode-notice]')).toContain('This ferret is stopped');
    expect(q('[data-voice-mode-ferret-resume]')).not.toBeNull();
    expect(mounted.container.textContent).not.toContain('Listening');
    expect(r.closes).toEqual([1000]);
  });

  test('a refused send to a ferret that is running is left as it was: still on, the turn says it could not be sent', async () => {
    const m = machine('idle');
    const r = rig(m.call);
    mounted = await mount(tree(r));
    await start(r);
    await interact(() => r.listeners().onFrame(unit({ turn: 1, last: REFUSED })));
    await settle();
    expect(m.calls.filter(call => !NOT_ABOUT_STOPPED.has(call))).toEqual(['GET /v1/ferrets/:ferretId']);
    expect(r.store.get('ferret-1')).toMatchObject({ active: true, notice: null });
    expect(q('[data-voice-mode-ferret-resume]')).toBeNull();
  });

  test('a refused turn is looked into once, however many times the machine repeats it', async () => {
    const m = machine('idle');
    const r = rig(m.call);
    mounted = await mount(tree(r));
    await start(r);
    for (let i = 0; i < 3; i += 1) await interact(() => r.listeners().onFrame(unit({ turn: 1, last: REFUSED })));
    await settle();
    expect(m.calls.filter(call => !NOT_ABOUT_STOPPED.has(call))).toEqual(['GET /v1/ferrets/:ferretId']);
  });

  test('Resume brings the ferret back and voice mode then starts', async () => {
    const m = machine('stopped');
    const r = rig(async (route: string) => {
      m.calls.push(route);
      if (route === 'GET /v1/ferrets/:ferretId')
        return { state: m.calls.includes('POST /v1/ferrets/:ferretId/resume') ? 'starting' : 'stopped' };
      if (route === 'GET /v1/voice/engine')
        return { state: 'ready', machine: 'desk', label: 'x', sizeBytes: 1, doneBytes: 1, loaded: false };
      return {};
    });
    mounted = await mount(tree(r));
    await interact(() => r.store.end('ferret-1', 'This ferret is stopped', undefined, undefined, true));
    await settle();
    expect(text('[data-voice-mode-notice]')).toContain('This ferret is stopped');
    await interact(() => (q('[data-voice-mode-ferret-resume]') as HTMLButtonElement).click());
    await settle();
    expect(m.calls.filter(call => call !== 'GET /v1/voice/reply-voice' && call !== SPEED_READ)).toEqual([
      'POST /v1/ferrets/:ferretId/resume',
      'GET /v1/ferrets/:ferretId',
      'GET /v1/voice/engine',
      // The fast-voice notice reads the machine's engines once as the call opens.
      'GET /v1/voice/engine',
      'POST /v1/voice/warm',
    ]);
    expect(r.store.get('ferret-1')).toMatchObject({ active: true, machine: 'desk', notice: null });
  });

  test('a resume the machine refuses keeps the notice, in words', async () => {
    const r = rig(async (route: string) => {
      if (route === 'POST /v1/ferrets/:ferretId/resume') throw new Error('refused');
      return {};
    });
    mounted = await mount(tree(r));
    await interact(() => r.store.end('ferret-1', 'This ferret is stopped', undefined, undefined, true));
    await interact(() => (q('[data-voice-mode-ferret-resume]') as HTMLButtonElement).click());
    await settle();
    expect(r.store.get('ferret-1')).toMatchObject({ active: false, stopped: true });
    expect(text('[data-voice-mode-notice]')).toContain('could not be resumed');
  });
});
