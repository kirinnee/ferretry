import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { VoiceEngineView } from '../../../contract/index.ts';
import { VoiceModeButton } from '../../../app/components/voice-mode-button.tsx';
import { forgetVoiceOutput, sharedOutputContext } from '../../../app/lib/stream/media-output.ts';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import type { ReadAloudController } from '../../../app/lib/voice-chat/read-aloud.ts';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/** The Voice mode button in the composer's tools: it asks the machine first, and never hides anything on a "no". */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const STARTING = { state: 'loading', voice: 'none', sentence: 'Starting voice mode…' } as const;

const view = (patch: Partial<VoiceEngineView> = {}): VoiceEngineView => ({
  state: 'ready',
  machine: 'desk',
  label: 'Speech is installed on desk',
  sizeBytes: 698_905_830,
  doneBytes: 698_905_830,
  loaded: false,
  ...patch,
});

const press = async (
  answer: () => Promise<unknown>,
  options: { readonly keepOnPhone?: boolean; readonly phoneListens?: 'none' | 'browser' | 'own' } = {},
) => {
  const calls: string[] = [];
  const store = createVoiceModeStore();
  const client = {
    call: async (route: string) => {
      calls.push(route);
      return await answer();
    },
    socket: undefined,
  };
  mounted = await mount(
    <VoiceModeButton
      client={client as never}
      ferretId="ferret-1"
      keepOnPhone={options.keepOnPhone ?? false}
      {...(options.phoneListens === undefined
        ? {}
        : { phoneListens: () => options.phoneListens as 'none' | 'browser' | 'own' })}
      store={store}
    />,
  );
  const button = mounted.container.querySelector('[data-voice-mode-start]') as HTMLButtonElement;
  await interact(() => button.click());
  await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
  return { calls, store, button };
};

describe('the Voice mode button', () => {
  test('a machine whose speech is ready: one read of its state, then voice mode starts naming the machine', async () => {
    const { calls, store } = await press(async () => view());
    expect(calls).toEqual(['GET /v1/voice/engine']);
    expect(store.get('ferret-1')).toEqual({
      active: true,
      engine: 'machine',
      machine: 'desk',
      banner: null,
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

  test('B5-26: speech not installed on the machine: this phone listens at once, with nothing to download, and the banner says why', async () => {
    const { store } = await press(async () => view({ state: 'not_installed', doneBytes: 0 }));
    const state = store.get('ferret-1');
    expect(state.active).toBe(true);
    expect(state.engine).toBe('phone');
    expect(state.machine).toBe('desk');
    expect(state.banner).toContain('desk has no speech installed, so voice mode uses this phone');
    expect(state.banner).toContain('Settings › Voice mode');
    // The person's own engine listens: nothing is said about the browser's maker.
    expect(state.banner).not.toContain('maker');
    expect(state.notice).toBeNull();
  });

  test("B5-26: with only the browser's own speech to listen with, voice mode starts on the phone (its panel says where the audio goes, on every path)", async () => {
    const { store } = await press(async () => view({ state: 'not_installed', doneBytes: 0 }), {
      phoneListens: 'browser',
    });
    expect(store.get('ferret-1').engine).toBe('phone');
    expect(store.get('ferret-1').banner).toContain('desk has no speech installed');
  });

  test('B5-26: nothing can listen anywhere: nothing starts, and the notice carries the jump to Settings and the install', async () => {
    const { store, button } = await press(async () => view({ state: 'not_installed', doneBytes: 0 }), {
      phoneListens: 'none',
    });
    const state = store.get('ferret-1');
    expect(state.active).toBe(false);
    expect(state.toSettings).toBe('speech');
    expect(state.notice).toBe(
      'Voice mode cannot listen yet: desk has no speech installed, and this browser has none of its own.',
    );
    expect(state.offer).toEqual({ machine: 'desk', sizeBytes: 698_905_830, installing: false });
    expect(button.disabled).toBe(false);
  });

  test('B5-26: a machine that cannot be reached, with nothing on the phone to listen with, jumps to Settings and does not start a silent loop', async () => {
    const { store } = await press(
      async () => {
        throw new Error('offline');
      },
      { phoneListens: 'none' },
    );
    expect(store.get('ferret-1').active).toBe(false);
    // The machine is away, not missing speech: the reason says so, and the jump is to the dictation engines.
    expect(store.get('ferret-1').notice).toContain('cannot be reached');
    expect(store.get('ferret-1').notice).not.toContain('no speech installed');
    expect(store.get('ferret-1').toSettings).toBe('dictation');
  });

  test('B5-26: keeping audio on the phone with nothing to listen with jumps to Settings, not into a silent loop', async () => {
    const { calls, store } = await press(async () => view(), { keepOnPhone: true, phoneListens: 'none' });
    expect(calls).toEqual([]);
    expect(store.get('ferret-1').active).toBe(false);
    // The person chose to keep audio on the phone: the reason says so, and the jump is to that very row.
    expect(store.get('ferret-1').notice).toContain('You chose to keep audio on this phone');
    expect(store.get('ferret-1').toSettings).toBe('keep');
  });

  test('speech not installed and nothing to listen with: nothing starts, and the notice offers to install it on that machine', async () => {
    const { store, button } = await press(async () => view({ state: 'not_installed', doneBytes: 0 }), {
      phoneListens: 'none',
    });
    expect(store.get('ferret-1').active).toBe(false);
    expect(store.get('ferret-1').notice).toContain('desk has no speech installed');
    expect(store.get('ferret-1').offer).toEqual({ machine: 'desk', sizeBytes: 698_905_830, installing: false });
    expect(button.disabled).toBe(false);
  });

  test('speech still installing: the notice follows the install that is already going', async () => {
    const { store } = await press(async () => view({ state: 'installing', doneBytes: 1 }));
    expect(store.get('ferret-1').notice).toContain('installing');
    expect(store.get('ferret-1').offer).toEqual({ machine: 'desk', sizeBytes: 698_905_830, installing: true });
  });

  test('a machine that cannot be reached starts voice mode on the phone, with a banner that says why', async () => {
    const { store } = await press(async () => {
      throw new Error('offline');
    });
    expect(store.get('ferret-1')).toEqual({
      active: true,
      engine: 'phone',
      machine: '',
      banner: "Your machine cannot be reached, so voice mode runs on this phone's own speech.",
      notice: null,
      session: expect.stringMatching(/^vm-/u),
      muted: false,
      status: STARTING,
      replyMuted: false,
    });
  });

  test('keeping audio on this phone never asks the machine, and says that is why', async () => {
    const { calls, store } = await press(async () => view(), { keepOnPhone: true });
    expect(calls).toEqual([]);
    expect(store.get('ferret-1')).toEqual({
      active: true,
      engine: 'phone',
      machine: '',
      banner: 'You chose to keep audio on this phone, so voice mode runs on its own speech.',
      notice: null,
      session: expect.stringMatching(/^vm-/u),
      muted: false,
      status: STARTING,
      replyMuted: false,
    });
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

  test('the controls are a group of a waveform, Mute microphone, Mute reply voice and Stop, each a 44 px target with its own name', async () => {
    const { q } = await mountOn();
    expect(q('[data-voice-mode-controls]').getAttribute('role')).toBe('group');
    expect(q('[data-voice-wave]').tagName).toBe('CANVAS');
    expect(q('[data-voice-wave]').parentElement?.getAttribute('aria-hidden')).toBe('true');
    for (const [selector, name] of [
      ['[data-voice-mode-mic-mute]', 'Mute microphone'],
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

  test('Mute microphone: pressed state, a different icon, and the store (which makes every unit that leaves silence)', async () => {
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
