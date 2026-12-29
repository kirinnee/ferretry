import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { publishLinkMode } from '@ferretry/plugin-connections/contract';
import type { VoiceEngineView } from '../../../contract/index.ts';
import { VoiceModeButton } from '../../../app/components/voice-mode-button.tsx';
import { VoiceModeSlot } from '../../../app/components/voice-mode-panel.tsx';
import { forgetVoiceOutput, sharedOutputContext } from '../../../app/lib/stream/media-output.ts';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import { DEFAULT_LIVE_VOICE_SETTINGS } from '../../../app/lib/voice-chat/live-settings.ts';
import type { ReadAloudController } from '../../../app/lib/voice-chat/read-aloud.ts';
import { beginVoiceMode } from '../../../app/components/begin-talk.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/** The Voice mode button in the composer's tools: it asks the machine first, and never hides anything on a "no". */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** Pressing Talk first asks Ferrets whether the ferret is stopped. */
const FERRET_READ = 'GET /v1/ferrets/:ferretId';

const STARTING = { state: 'loading', voice: 'none', sentence: 'Starting voice mode…', micStarting: true } as const;

const view = (patch: Partial<VoiceEngineView> = {}): VoiceEngineView => ({
  state: 'ready',
  machine: 'desk',
  label: 'Speech is installed on desk',
  sizeBytes: 698_905_830,
  doneBytes: 698_905_830,
  loaded: false,
  ...patch,
});

const press = async (answer: (route: string) => Promise<unknown>) => {
  const calls: string[] = [];
  const store = createVoiceModeStore();
  const client = {
    call: async (route: string) => {
      calls.push(route);
      return await answer(route);
    },
    socket: undefined,
  };
  mounted = await mount(<VoiceModeButton client={client as never} ferretId="ferret-1" store={store} />);
  const button = mounted.container.querySelector('[data-voice-mode-start]') as HTMLButtonElement;
  await interact(() => button.click());
  await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
  return { calls, store, button };
};

describe('the Voice mode button', () => {
  test('the models load when the call is opened, before the browser has its answer about the microphone', async () => {
    const calls: string[] = [];
    let sockets = 0;
    let signal: AbortSignal | undefined;
    const store = createVoiceModeStore();
    const client = {
      call: async (route: string, init?: { readonly signal?: AbortSignal }) => {
        calls.push(route);
        if (route === 'POST /v1/voice/warm') signal = init?.signal;
        return view();
      },
      socket: () => {
        sockets += 1;
        return { send: () => undefined, close: () => undefined };
      },
    };
    const mic = {
      ask: () => new Promise<void>(() => undefined), // the question stands
      start: async () => undefined,
      setMuted: () => undefined,
      stop: () => undefined,
    };
    mounted = await mount(
      <>
        <VoiceModeButton client={client as never} ferretId="ferret-1" store={store} />
        <VoiceModeSlot
          client={client as never}
          createMic={() => mic}
          fallback={<i />}
          ferretId="ferret-1"
          store={store}
          turn={undefined}
        />
      </>,
    );
    await interact(() => mounted?.container.querySelector<HTMLButtonElement>('[data-voice-mode-start]')?.click());
    await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
    // The notice of the fast voice reads the machine's two engines once, as the call opens (`fast-voice.tsx`).
    expect(calls).toEqual([
      FERRET_READ,
      'GET /v1/voice/engine',
      // How fast the reply is spoken, for the button beside Mute (`reply-speed-control.tsx`).
      'GET /v1/config/file',
      'GET /v1/voice/engine',
      'GET /v1/voice/reply-voice',
      'POST /v1/voice/warm',
      // The call itself asks once whether the machine has a reply voice (one voice for the whole call).
      'GET /v1/voice/reply-voice',
    ]);
    expect(store.get('ferret-1')).toMatchObject({ active: true });
    expect(sockets).toBe(0);
    // It is the call's: once the call ends, nothing of it waits on (for an unlock) or is sent again.
    expect(signal?.aborted).toBe(false);
    await interact(() => store.end('ferret-1'));
    expect(signal?.aborted).toBe(true);
  });

  /** Presses Talk on a page whose own voice notes what it is told, or refuses it. The machine never answers, so all of it is said inside the tap. */
  const taps = async (replyOnPhone: boolean | 'unreadable', refusals: number, times: number, speech = true) => {
    const said: { text: string; volume: number }[] = [];
    const errors: unknown[] = [];
    let refuse = refusals;
    const had = { synth: globalThis.speechSynthesis, utterance: globalThis.SpeechSynthesisUtterance };
    const stored = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => {
          if (replyOnPhone === 'unreadable') throw new Error('no storage here');
          return JSON.stringify({ ...DEFAULT_LIVE_VOICE_SETTINGS, replyOnPhone });
        },
      },
    });
    const warned = spyOn(console, 'warn').mockImplementation(() => undefined);
    const synth = {
      getVoices: () => [],
      speak: (each: { text: string; volume: number }) => {
        if (refuse > 0) {
          refuse -= 1;
          throw new Error('not allowed');
        }
        said.push(each);
      },
    };
    Object.assign(globalThis, {
      speechSynthesis: speech ? synth : undefined,
      SpeechSynthesisUtterance: class {
        volume = 1;
        constructor(readonly text: string) {}
      },
    });
    try {
      const calls: string[] = [];
      const client = {
        call: (route: string) => {
          calls.push(route);
          return new Promise<never>(() => undefined);
        },
      };
      const createPlayer = (): never => {
        throw new Error('no audio here');
      };
      for (let tap = 0; tap < times; tap += 1)
        void beginVoiceMode({
          store: createVoiceModeStore(),
          ferretId: 'ferret-1',
          client: client as never,
          createPlayer,
        }).catch((error: unknown) => void errors.push(error));
      return {
        said: said.map(each => [each.text, each.volume]),
        asked: calls.length,
        errors,
        warned: warned.mock.calls.map(call => String(call[0])).filter(text => text.includes('own voice')),
      };
    } finally {
      if (stored === undefined) Reflect.deleteProperty(globalThis, 'localStorage');
      else Object.defineProperty(globalThis, 'localStorage', stored);
      warned.mockRestore();
      Object.assign(globalThis, { speechSynthesis: had.synth, SpeechSynthesisUtterance: had.utterance });
    }
  };

  test('the computer reads the replies, or nobody knows who does: the tap says nothing with this device’s voice', async () => {
    // Safari may cut the page's other sound off when speech begins, and the computer's voice is that other sound.
    expect(await taps(false, 0, 2)).toEqual({ said: [], asked: 2, errors: [], warned: [] });
    expect(await taps('unreadable', 0, 1)).toEqual({ said: [], asked: 1, errors: [], warned: [] });
  });

  test('this device was chosen to read and its browser has no voice at all: the call starts all the same', async () => {
    expect(await taps(true, 0, 1, false)).toEqual({ said: [], asked: 1, errors: [], warned: [] });
  });

  test('this device was chosen to read: the tap lets its voice in, once for the page, and a refusal never stops the call', async () => {
    // The first tap is refused (the call starts all the same, one line in the log), the second one lets it in, the third has nothing to do.
    expect(await taps(true, 1, 3)).toEqual({
      said: [[' ', 0]],
      asked: 3,
      errors: [],
      warned: ['voice: this device refused to let its own voice begin'],
    });
  });

  test('a machine whose speech is ready: one read of its state, then voice mode starts naming the machine', async () => {
    const { calls, store } = await press(async () => view());
    // The last one is the speed button's, once the call is on.
    expect(calls).toEqual([FERRET_READ, 'GET /v1/voice/engine', 'GET /v1/config/file']);
    expect(store.get('ferret-1')).toEqual({
      active: true,
      machine: 'desk',
      notice: null,
      session: expect.stringMatching(/^vm-/u),
      muted: false,
      status: STARTING,
      replyMuted: false,
    });
    // While it is on, the Talk icon becomes the controls: the waveform, two toggles and Stop (never disabled).
    const stop = mounted?.container.querySelector('[data-voice-mode-start]') as HTMLButtonElement;
    expect(stop.disabled).toBe(false);
    expect(stop.getAttribute('aria-label')).toBe('Stop voice mode');
  });

  test('a ferret that is stopped: Talk says so and offers Resume, asks the machine for no speech, and never starts "Listening."', async () => {
    const { calls, store } = await press(async route => (route === FERRET_READ ? { state: 'stopped' } : view()));
    expect(calls).toEqual([FERRET_READ]);
    expect(store.get('ferret-1')).toMatchObject({ active: false, notice: 'This ferret is stopped', stopped: true });
  });

  test('a ferret that cannot be read is not taken for a stopped one: voice mode starts', async () => {
    const { store } = await press(async route => {
      if (route === FERRET_READ) throw new Error('no');
      return view();
    });
    expect(store.get('ferret-1')).toMatchObject({ active: true, notice: null });
  });

  test('the button is an icon alone (no "Talk" word taking the box), and keeps its name and a 44 px target', async () => {
    mounted = await mount(
      <VoiceModeButton
        client={{ call: async () => view(), socket: undefined } as never}
        ferretId="ferret-1"
        store={createVoiceModeStore()}
      />,
    );
    const button = mounted.container.querySelector('[data-voice-mode-start]') as HTMLButtonElement;
    expect(button.querySelector('.fy-voice-talk-word')).toBeNull();
    expect(button.textContent?.includes('Talk')).toBe(false);
    expect(button.getAttribute('aria-label')).toBe('Start voice mode');
    expect(button.className).toContain('min-h-[44px]');
    expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  test('D2: speech not installed on the machine: Talk STARTS THE INSTALL and the notice follows it (nothing starts on this phone)', async () => {
    const { calls, store, button } = await press(async route =>
      route === 'POST /v1/voice/engine/install'
        ? view({ state: 'installing', doneBytes: 1 })
        : view({ state: 'not_installed', doneBytes: 0 }),
    );
    expect(calls).toEqual([FERRET_READ, 'GET /v1/voice/engine', 'POST /v1/voice/engine/install']);
    const state = store.get('ferret-1');
    expect(state.active).toBe(false);
    expect(state.notice).toBe('Installing speech on desk…');
    expect(state.offer).toEqual({
      machine: 'desk',
      sizeBytes: 698_905_830,
      installing: true,
      stale: expect.any(Function),
    });
    expect(button.disabled).toBe(false);
  });

  test('D2: an install that fails says why on the notice, with the way to try again', async () => {
    const { store } = await press(async route =>
      route === 'POST /v1/voice/engine/install'
        ? view({
            state: 'failed',
            doneBytes: 0,
            failure: { code: 'download_failed', sentence: 'The download stopped. Try again.' },
          })
        : view({ state: 'not_installed', doneBytes: 0 }),
    );
    expect(store.get('ferret-1').notice).toBe('The download stopped. Try again.');
    expect(store.get('ferret-1').offer).toEqual({
      machine: 'desk',
      sizeBytes: 698_905_830,
      installing: false,
      stale: expect.any(Function),
    });
  });

  test('D2: an install that is already going is followed, not started a second time', async () => {
    const { calls, store } = await press(async () => view({ state: 'installing', doneBytes: 1 }));
    expect(calls).toEqual([FERRET_READ, 'GET /v1/voice/engine']);
    expect(store.get('ferret-1').notice).toContain('Installing speech on desk');
    expect(store.get('ferret-1').offer).toEqual({
      machine: 'desk',
      sizeBytes: 698_905_830,
      installing: true,
      stale: expect.any(Function),
    });
  });

  test('a machine that cannot be reached leaves a notice that says so, with Retry, and starts NOTHING on this phone', async () => {
    const started: string[] = [];
    const g = globalThis as unknown as Record<string, unknown>;
    g.SpeechRecognition = function SpeechRecognition() {
      started.push('SpeechRecognition');
    };
    g.webkitSpeechRecognition = function webkitSpeechRecognition() {
      started.push('webkitSpeechRecognition');
    };
    try {
      const { store } = await press(async () => {
        throw new Error('offline');
      });
      expect(store.get('ferret-1')).toEqual({
        active: false,
        machine: '',
        notice: 'Your machine cannot be reached. Voice mode listens on your machine only, so nothing was started.',
        retry: true,
        session: '',
        muted: false,
        status: STARTING,
        replyMuted: false,
      });
      // The browser's recognition is spied on: the page never even constructed one.
      expect(started).toEqual([]);
    } finally {
      Reflect.deleteProperty(g, 'SpeechRecognition');
      Reflect.deleteProperty(g, 'webkitSpeechRecognition');
    }
  });

  test('a slow link (high performance mode) still asks the machine and starts on it: never the phone', async () => {
    const withdraw = publishLinkMode({ linkMode: () => 'saver', subscribe: () => () => undefined });
    try {
      const { calls, store } = await press(async () => view());
      // The last one is the speed button's, once the call is on.
      expect(calls).toEqual([FERRET_READ, 'GET /v1/voice/engine', 'GET /v1/config/file']);
      expect(store.get('ferret-1')).toMatchObject({ active: true, machine: 'desk', notice: null });
    } finally {
      withdraw();
    }
  });

  test('V-11: the page’s one sound output is made and started inside the tap, before anything is awaited', async () => {
    forgetVoiceOutput();
    const order: string[] = [];
    (globalThis as { AudioContext?: unknown }).AudioContext = class {
      currentTime = 0;
      state = 'suspended';
      async resume() {
        order.push('context resumed');
      }
      async close() {}
      createMediaStreamDestination() {
        return { stream: {} };
      }
    };
    // The page here has no MediaStream to give an element.
    const audioProto = Object.getPrototypeOf(document.createElement('audio')) as object;
    Object.defineProperty(audioProto, 'srcObject', { configurable: true, set: () => undefined, get: () => null });
    try {
      await press(async () => {
        order.push('machine asked');
        return view();
      });
      // The context is resumed (and the element started, see media-output.test.ts) before the machine is even asked.
      expect(order[0]).toBe('context resumed');
      expect(order.indexOf('machine asked')).toBeGreaterThan(0);
      expect(document.querySelectorAll('audio')).toHaveLength(1);
      expect(sharedOutputContext()).not.toBeNull();
    } finally {
      Reflect.deleteProperty(globalThis, 'AudioContext');
      Reflect.deleteProperty(Object.getPrototypeOf(document.createElement('audio')) as object, 'srcObject');
      forgetVoiceOutput();
      document.querySelector('audio')?.remove();
    }
  });

  test('V-11 review H2: a play the browser refuses is logged as a code only, and the sound is not lost', async () => {
    forgetVoiceOutput();
    (globalThis as { AudioContext?: unknown }).AudioContext = class {
      currentTime = 0;
      state = 'suspended';
      destination = { id: 'hardware' };
      async resume() {}
      async close() {}
      createMediaStreamDestination() {
        return { stream: {} };
      }
    };
    const audioProto = Object.getPrototypeOf(document.createElement('audio')) as object;
    Object.defineProperty(audioProto, 'srcObject', { configurable: true, set: () => undefined, get: () => null });
    const play = spyOn(audioProto as { play(): Promise<void> }, 'play').mockRejectedValue(
      Object.assign(new Error('private detail'), { name: 'NotAllowedError' }),
    );
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await press(async () => view());
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('NotAllowedError');
      expect(String(warn.mock.calls[0]?.[0])).not.toContain('private detail');
      expect(sharedOutputContext()?.destination).toEqual({ id: 'hardware' });
    } finally {
      play.mockRestore();
      warn.mockRestore();
      Reflect.deleteProperty(globalThis, 'AudioContext');
      Reflect.deleteProperty(audioProto, 'srcObject');
      forgetVoiceOutput();
      document.querySelector('audio')?.remove();
    }
  });
});

describe("the hint over the icon: the person's hover or Tab, never the page's own doing", () => {
  const KEY = 'fy:voice:voice-mode-hint';
  afterEach(() => localStorage.removeItem(KEY));

  test('gone for good after the first tap (remembered on this device, so a later load draws none)', async () => {
    localStorage.removeItem(KEY);
    const { button } = await press(async () => view({ state: 'not_installed', doneBytes: 0 }));
    // the press ran inside `press`; the hint is already dismissed and remembered
    expect(button.querySelector('[data-voice-hint]')).toBeNull();
    expect(localStorage.getItem(KEY)).toBe('1');
    await mounted?.unmount();
    mounted = await mount(
      <VoiceModeButton
        client={{ call: async () => view(), socket: undefined } as never}
        ferretId="ferret-1"
        store={createVoiceModeStore()}
      />,
    );
    expect(mounted.container.querySelector('[data-voice-hint]')).toBeNull();
  });

  const mountFresh = async () => {
    localStorage.removeItem(KEY);
    mounted = await mount(
      <VoiceModeButton
        client={{ call: async () => view(), socket: undefined } as never}
        ferretId="ferret-1"
        store={createVoiceModeStore()}
      />,
    );
    const button = mounted.container.querySelector('[data-voice-mode-start]') as HTMLButtonElement;
    const hint = () => mounted?.container.querySelector('[data-voice-hint]') ?? null;
    return { button, hint };
  };
  const pointer = (type: 'pointerover' | 'pointerout', target: HTMLElement, pointerType: string) =>
    interact(() => {
      const event = new Event(type, { bubbles: true }) as Event & { pointerType: string };
      Object.defineProperty(event, 'pointerType', { value: pointerType });
      target.dispatchEvent(event);
    });

  test('NOT drawn at load, and not by a focus a script gave the button (an autofocus)', async () => {
    const { button, hint } = await mountFresh();
    expect(hint(), 'nothing is drawn at load').toBeNull();
    await interact(() => button.focus());
    expect(document.activeElement, 'the button holds the focus').toBe(button);
    expect(hint(), 'a programmatic focus is not a person arriving').toBeNull();
  });

  test('drawn while a mouse hovers the icon, hidden from screen readers (the accessible name is unchanged), gone when it leaves', async () => {
    const { button, hint } = await mountFresh();
    await pointer('pointerover', button, 'mouse');
    expect(hint()?.textContent?.trim()).toBe('Talk to this ferret');
    expect(hint()?.getAttribute('aria-hidden')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe('Start voice mode');
    await pointer('pointerout', button, 'mouse');
    expect(hint()).toBeNull();
  });

  test('a touch does not draw it, and a Tab arrival does until the focus leaves', async () => {
    const { button, hint } = await mountFresh();
    await pointer('pointerover', button, 'touch');
    expect(hint(), 'a finger is a press, not a hover').toBeNull();
    await interact(() => {
      button.focus();
      button.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', bubbles: true }));
    });
    expect(hint()?.textContent?.trim(), 'a keyboard arrival shows it').toBe('Talk to this ferret');
    await interact(() => button.blur());
    expect(hint()).toBeNull();
  });

  test('once dismissed by a tap it is never drawn again, hover or not', async () => {
    const { button } = await press(async () => view({ state: 'not_installed', doneBytes: 0 }));
    await pointer('pointerover', button, 'mouse');
    expect(mounted?.container.querySelector('[data-voice-hint]')).toBeNull();
  });
});

describe('while voice mode is on: the waveform, two mutes and Stop (no words about listening or speaking)', () => {
  const stops: (string | undefined)[] = [];
  const silent: boolean[] = [];
  const reader = {
    supported: true,
    stop: (reason?: string) => void stops.push(reason),
    setSilent: (on: boolean) => void silent.push(on),
  } as unknown as ReadAloudController;
  const mountOn = async (store = createVoiceModeStore()) => {
    store.start('ferret-1', 'desk');
    mounted = await mount(
      <ReadAloudProvider controller={reader}>
        <VoiceModeButton
          client={{ call: async () => view(), socket: undefined } as never}
          ferretId="ferret-1"
          store={store}
        />
      </ReadAloudProvider>,
    );
    const q = <T extends Element = HTMLButtonElement>(selector: string) =>
      mounted?.container.querySelector(selector) as T;
    return { store, q };
  };
  afterEach(() => {
    stops.length = 0;
    silent.length = 0;
  });

  test('the controls are a group of a waveform, Mute mic, Mute reply voice and Stop, each a 44 px target with its own name', async () => {
    const { q } = await mountOn();
    expect(q('[data-voice-mode-controls]').getAttribute('role')).toBe('group');
    expect(q('[data-voice-wave]').tagName).toBe('CANVAS');
    expect(q('[data-voice-wave]').parentElement?.getAttribute('aria-hidden')).toBe('true');
    for (const [selector, name] of [
      ['[data-voice-mode-mic-mute]', 'Mute mic'],
      ['[data-voice-mode-reply-mute]', 'Mute reply voice'],
      ['[data-voice-mode-start]', 'Stop voice mode'],
    ] as const) {
      expect(q(selector).getAttribute('aria-label')).toBe(name);
      expect(q(selector).className).toContain('min-h-[44px]');
      expect(q(selector).className).toContain('min-w-[44px]');
    }
    // Nothing visible says "Listening" or "Speaking": the only words are for a screen reader.
    const visible = [...(mounted?.container.querySelectorAll('button') ?? [])]
      .map(button =>
        [...button.childNodes]
          .filter(node => node.nodeType === 3)
          .map(node => node.textContent)
          .join(''),
      )
      .join('');
    expect(visible).toBe('');
    expect(mounted?.container.querySelector('[data-voice-mode-status]')?.className).toBe('sr-only');
  });

  test('Mute mic: pressed state, a different icon, and the store (which makes every unit that leaves silence)', async () => {
    const { store, q } = await mountOn();
    const toggle = q('[data-voice-mode-mic-mute]');
    const before = toggle.querySelector('svg')?.getAttribute('class');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    await interact(() => toggle.click());
    expect(store.get('ferret-1').muted).toBe(true);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.getAttribute('data-on')).toBe('true');
    expect(toggle.title).toBe('Microphone is off. Tap to turn it on.');
    expect(toggle.querySelector('svg')?.getAttribute('class')).not.toBe(before);
    expect(q('[data-voice-mode-status]').textContent).toBe('Microphone is off.');
    await interact(() => toggle.click());
    expect(store.get('ferret-1').muted).toBe(false);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
  });

  test('Mute reply voice: pressed state, a different icon, and the store; the microphone is untouched', async () => {
    const { store, q } = await mountOn();
    const toggle = q('[data-voice-mode-reply-mute]');
    const before = toggle.querySelector('svg')?.getAttribute('class');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    await interact(() => toggle.click());
    expect(store.get('ferret-1').replyMuted).toBe(true);
    expect(store.get('ferret-1').muted).toBe(false);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.getAttribute('data-on')).toBe('true');
    expect(toggle.querySelector('svg')?.getAttribute('class')).not.toBe(before);
    await interact(() => toggle.click());
    expect(store.get('ferret-1').replyMuted).toBe(false);
  });

  test('both mutes are the person’s and are cleared by a new voice mode', async () => {
    const { store } = await mountOn();
    store.setMuted('ferret-1', true);
    store.setReplyMuted('ferret-1', true);
    store.end('ferret-1');
    store.start('ferret-1', 'desk');
    expect(store.get('ferret-1')).toMatchObject({ muted: false, replyMuted: false });
  });

  test('Stop ends the listening AND the speaking, from one press, and the Talk icon comes back', async () => {
    const { store, q } = await mountOn();
    store.setStatus('ferret-1', { state: 'listening', voice: 'device', sentence: 'Reading the reply.' });
    await interact(() => q('[data-voice-mode-start]').click());
    expect(stops).toEqual(['person']);
    expect(store.get('ferret-1').active).toBe(false);
    expect(q('[data-voice-mode-controls]')).toBeNull();
    expect(q('[data-voice-mode-start]').getAttribute('aria-label')).toBe('Start voice mode');
  });

  test('a screen reader hears the state change in a short word (and the tooltip has the whole sentence)', async () => {
    const { store, q } = await mountOn();
    await interact(() =>
      store.setStatus('ferret-1', { state: 'listening', voice: 'none', sentence: 'Listening. Just talk.' }),
    );
    expect(q('[data-voice-mode-start]').title).toBe('Listening. Just talk. Tap to stop.');
    expect(q('[data-voice-mode-status]').textContent).toBe('Listening.');
    await interact(() => store.setStatus('ferret-1', { state: 'listening', voice: 'machine', sentence: 'Speaking.' }));
    expect(q('[data-voice-mode-status]').textContent).toBe('Speaking.');
  });

  test('the same status again re-renders nothing', async () => {
    const { store } = await mountOn();
    const status = { state: 'listening', voice: 'none', sentence: 'Listening. Just talk.' } as const;
    await interact(() => store.setStatus('ferret-1', status));
    let woken = 0;
    store.subscribe(() => {
      woken += 1;
    });
    store.setStatus('ferret-1', { ...status });
    expect(woken).toBe(0);
  });
});
