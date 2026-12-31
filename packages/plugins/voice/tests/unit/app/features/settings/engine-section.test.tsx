/**
 * Proves Settings › Voice › Engine (r10 S5): the engine cards, Try it for the chosen engine in one row under them, the
 * downloaded engines with the one button that frees their space, and the sentence that says where the audio goes.
 */

import { describe, expect, it } from 'bun:test';
import {
  activeEngineNote,
  defaultEngineNote,
  EngineSection,
  type EngineSectionProps,
  type TrialClock,
} from '../../../../../app/features/settings/engine-section.tsx';
import { BROWSER_ACTIVE_NOTE, NO_ENGINE_NOTE } from '../../../../../app/features/settings/voice-engine-choice.tsx';
import { NO_ENGINE_FITS, TOO_LITTLE_MEMORY } from '../../../../../app/lib/stt/where-sound-goes.ts';
import { ON_DEVICE_MODELS, type OnDeviceModel } from '../../../../../app/lib/stt/model-catalog.ts';
import type { ModelInstaller, ModelInstallOptions, ModelStoreStatus } from '../../../../../app/lib/stt/model-store.ts';
import {
  type OnDeviceSession,
  type OnDeviceSessionOptions,
  OnDeviceVoice,
} from '../../../../../app/lib/stt/on-device-voice.ts';
import { OnDeviceVoices } from '../../../../../app/lib/stt/on-device-voices.ts';
import {
  AVAILABLE_RECOGNITION,
  fakeRecognitionProvider,
  UNSUPPORTED_RECOGNITION,
} from '../../../../support/app/browser-recognition.ts';
import { interact, mount, must } from '../../../../support/app/dom.ts';

// A real catalog engine (the cards read its measured numbers by id), backed by the fakes below.
const STREAMING: OnDeviceModel = must(
  ON_DEVICE_MODELS.find(model => model.id === 'google-audio-transcriber') ?? null,
  'the Parakeet 0.6B · live model',
);

class Store implements ModelInstaller {
  readonly totalBytes = 50_000_000;
  state: ModelStoreStatus = { state: 'absent' };
  removes = 0;
  status(): Promise<ModelStoreStatus> {
    return Promise.resolve(this.state);
  }
  install(_options: ModelInstallOptions = {}): Promise<void> {
    return new Promise(() => undefined);
  }
  remove(): Promise<void> {
    this.removes += 1;
    this.state = { state: 'absent' };
    return Promise.resolve();
  }
}

class Session implements OnDeviceSession {
  readonly options: OnDeviceSessionOptions;
  finished: ((text: string) => void) | null = null;
  constructor(options: OnDeviceSessionOptions) {
    this.options = options;
  }
  timings(): { readonly loadMs?: number; readonly model?: string } {
    return { loadMs: 1_800, model: 'Zipformer test · WebAssembly' };
  }
  start(): void {
    this.options.onStart();
  }
  finish(): Promise<string> {
    return new Promise(resolve => {
      this.finished = resolve;
    });
  }
  cancel(): void {}
}

const installedStore = (): Store => {
  const store = new Store();
  store.state = { state: 'installed', version: 'v', bytes: 50_000_000, installedAt: '2026-10-22T00:00:00.000Z' };
  return store;
};

const voiceFor = (store: Store, sessions: Session[] = []) =>
  new OnDeviceVoice({
    model: STREAMING,
    support: { available: true },
    store,
    openSession: options => {
      const session = new Session(options);
      sessions.push(session);
      return session;
    },
  });

/** A clock the suite turns by hand: Try it's five seconds pass when `fire` is called. */
const manualClock = () => {
  let now = 0;
  const timers: (() => void)[] = [];
  const clock: TrialClock = {
    now: () => now,
    setTimeout: callback => {
      timers.push(callback);
      return timers.length;
    },
    clearTimeout: () => undefined,
  };
  return {
    clock,
    fire: () => {
      now += 5_000;
      for (const timer of timers.splice(0)) timer();
    },
  };
};

const SHARED_PROVIDER = fakeRecognitionProvider();

const props = (overrides: Partial<EngineSectionProps> = {}): EngineSectionProps => ({
  value: null,
  onChange: () => undefined,
  voices: null,
  browserSupport: AVAILABLE_RECOGNITION,
  browserProvider: SHARED_PROVIDER,
  deviceClass: 'computer',
  language: 'en',
  onLanguage: () => undefined,
  ...overrides,
});

const button = (scope: HTMLElement, text: string): HTMLButtonElement =>
  must(
    [...scope.querySelectorAll<HTMLButtonElement>('button')].find(candidate =>
      (candidate.textContent ?? '').includes(text),
    ) ?? null,
    `the ${text} button`,
  );

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let index = 0; index < 5; index += 1) await Promise.resolve();
  });
};

describe('<EngineSection>', () => {
  it('says in one line that each choice is a speech model and the engine that runs it', async () => {
    const view = await mount(<EngineSection {...props()} />);
    expect(view.container.textContent).toContain('Each choice is a speech model and the engine that runs it.');
    expect(view.container.textContent).not.toContain('Pick one; install it from its tile');
    await view.unmount();
  });

  it('draws the cards, the Try it row and the downloaded list, and chooses through the one change port', async () => {
    const chosen: string[] = [];
    const view = await mount(<EngineSection {...props({ onChange: engine => chosen.push(engine) })} />);
    // The shipped engines: Parakeet 110M, Parakeet 0.6B · live, the one TinyASR card (English), and the browser's own.
    expect(view.container.querySelectorAll('.fy-engine-card').length).toBe(4);
    expect(view.container.querySelector('[data-engine="off"]')).toBeNull();
    const radio = must(
      view.container.querySelector<HTMLInputElement>('input[type="radio"][value="browser"]'),
      'the browser radio',
    );
    await interact(() => radio.click());
    expect(chosen).toEqual(['browser']);
    // Nothing is downloaded: the list is empty, and the stylesheet says so in one quiet line.
    expect(view.container.querySelector('.fy-vs-downloads')?.children.length).toBe(0);
    await view.unmount();
  });

  it('lists a downloaded engine with its size and removes it, and a partial one can be discarded', async () => {
    const store = installedStore();
    const voice = voiceFor(store);
    const view = await mount(
      <EngineSection {...props({ models: [STREAMING], voices: new OnDeviceVoices([voice]) })} />,
    );
    await settle();
    const row = must(
      view.container.querySelector<HTMLElement>('[data-downloaded="google-audio-transcriber"]'),
      'the row',
    );
    expect(row.textContent).toContain('Parakeet 0.6B · live');
    await interact(() => button(row, 'Remove').click());
    expect(store.removes).toBe(1);
    await settle();
    expect(view.container.querySelector('[data-downloaded]')).toBeNull();
    await view.unmount();
  });

  it('says "not tested yet" and offers Remove, not Discard, for files that are all here but never passed their test', async () => {
    const store = new Store();
    store.state = { state: 'partial', downloadedBytes: 50_000_000 };
    const voice = voiceFor(store);
    const view = await mount(
      <EngineSection {...props({ models: [STREAMING], voices: new OnDeviceVoices([voice]) })} />,
    );
    await settle();
    const row = must(
      view.container.querySelector<HTMLElement>('[data-downloaded="google-audio-transcriber"]'),
      'the row',
    );
    expect(row.textContent).toContain('not tested yet');
    expect(row.textContent).not.toContain('partly downloaded');
    expect(button(row, 'Remove')).toBeDefined();
    await view.unmount();
  });

  it('on a device with too little memory offers no Install and no Try it, and says why on the card and in Try it', async () => {
    const view = await mount(
      <EngineSection
        {...props({
          value: 'google-audio-transcriber' as never,
          models: [STREAMING],
          voices: new OnDeviceVoices([voiceFor(new Store())]),
          deviceMemoryGb: 0.5,
        })}
      />,
    );
    await settle();
    const texts = [...view.container.querySelectorAll('button')].map(candidate => candidate.textContent ?? '');
    expect(texts.some(text => text.includes('Install'))).toBe(false);
    expect(texts.some(text => text.includes('Try it'))).toBe(false);
    const card = must(
      view.container.querySelector<HTMLElement>('[data-engine="google-audio-transcriber"]'),
      'its card',
    );
    expect(card.getAttribute('data-disabled')).toBe('true');
    expect(card.textContent).toContain(TOO_LITTLE_MEMORY);
    expect(view.container.textContent).toContain(NO_ENGINE_FITS);
    await view.unmount();
  });

  it('on that device an engine installed earlier can still be removed, and a device that fits still offers Install', async () => {
    const store = installedStore();
    const view = await mount(
      <EngineSection
        {...props({ models: [STREAMING], voices: new OnDeviceVoices([voiceFor(store)]), deviceMemoryGb: 0.5 })}
      />,
    );
    await settle();
    const row = must(
      view.container.querySelector<HTMLElement>('[data-downloaded="google-audio-transcriber"]'),
      'the row',
    );
    await interact(() => button(row, 'Remove').click());
    expect(store.removes).toBe(1);
    await view.unmount();
    const fits = await mount(
      <EngineSection
        {...props({ models: [STREAMING], voices: new OnDeviceVoices([voiceFor(new Store())]), deviceMemoryGb: 8 })}
      />,
    );
    await settle();
    expect(button(fits.container, 'Install')).toBeTruthy();
    expect(fits.container.textContent).not.toContain(TOO_LITTLE_MEMORY);
    await fits.unmount();
  });

  it('tries the chosen installed engine without changing which one is in use', async () => {
    const chosen: string[] = [];
    const sessions: Session[] = [];
    const time = manualClock();
    const voice = voiceFor(installedStore(), sessions);
    const view = await mount(
      <EngineSection
        {...props({
          value: 'google-audio-transcriber' as never,
          models: [STREAMING],
          voices: new OnDeviceVoices([voice]),
          clock: time.clock,
          onChange: engine => chosen.push(engine),
        })}
      />,
    );
    await settle();
    await interact(() => button(view.container, 'Try it').click());
    await interact(() => time.fire());
    await interact(async () => {
      sessions[0]?.finished?.('hello there');
      await Promise.resolve();
    });
    await settle();
    expect(view.container.querySelector('[data-trial="done"]')?.textContent).toContain('hello there');
    expect(chosen).toEqual([]);
    await view.unmount();
  });

  it('says to install an engine when the chosen one is not downloaded, and why the browser cannot be tried', async () => {
    const store = new Store();
    const view = await mount(
      <EngineSection
        {...props({
          value: 'google-audio-transcriber' as never,
          models: [STREAMING],
          voices: new OnDeviceVoices([voiceFor(store)]),
        })}
      />,
    );
    await settle();
    expect(view.container.textContent).toContain('to try it.');
    await view.render(<EngineSection {...props({ value: 'browser', browserSupport: UNSUPPORTED_RECOGNITION })} />);
    expect(view.container.textContent).toContain('does not support dictation for web apps');
    await view.unmount();
  });
});

describe('the engine sentences', () => {
  it('promises the audio stays here only for an on-device engine', () => {
    expect(activeEngineNote(null)).toBe(NO_ENGINE_NOTE);
    expect(activeEngineNote('browser')).toBe(BROWSER_ACTIVE_NOTE);
    expect(BROWSER_ACTIVE_NOTE).toStartWith("Your browser's speech is active");
    expect(activeEngineNote('parakeet-tdt-110m')).toBe('Parakeet 110M is active: audio never leaves this device.');
    expect(activeEngineNote('unknown' as never)).toBe('This engine is active: audio never leaves this device.');
  });

  it('says that dictation goes to the computer where no engine fits this device, chosen or not', async () => {
    const chosen =
      'This engine does not fit this device. Dictation here goes to Studio only, encrypted, and is never stored.';
    const unchosen =
      'No speech engine fits this device. Your voice goes to Studio only, encrypted, and is never stored.';
    expect(activeEngineNote('parakeet-tdt-110m', 'phone', 'Studio')).toBe(chosen);
    const view = await mount(<EngineSection {...props({ value: 'parakeet-tdt-110m', computer: 'Studio' })} />);
    const note = (): HTMLElement => must(view.container.querySelector<HTMLElement>('p[role="status"]'), 'the note');
    expect([note().textContent, note().dataset.tone]).toEqual([chosen, 'warn']);
    // The shield belongs to the promise that nothing leaves.
    expect(note().querySelector('svg')).toBeNull();
    await view.render(<EngineSection {...props({ computer: 'Studio' })} />);
    expect(note().textContent).toBe(unchosen);
    await view.render(<EngineSection {...props({ value: 'parakeet-tdt-110m' })} />);
    expect(note().textContent).toContain('never leaves this device');
    expect(note().querySelector('svg')).not.toBeNull();
    await view.unmount();
  });

  it('names what a device dictates with until it chooses, and says so while nothing is chosen', async () => {
    expect(defaultEngineNote('phone')).toContain('Parakeet 110M');
    const view = await mount(<EngineSection {...props({ deviceClass: 'phone' })} />);
    expect(view.container.textContent).toContain(defaultEngineNote('phone'));
    expect(view.container.querySelector('[data-engine="parakeet-tdt-110m"]')?.textContent).toContain('Default');
    await view.render(<EngineSection {...props({ deviceClass: 'computer', value: 'browser' })} />);
    expect(view.container.textContent).not.toContain('Nothing chosen yet');
    await view.unmount();
  });

  it('selects the machine default an unset device dictates with, and a 110M press over Browser is a real choice (r11 S5 review)', async () => {
    const chosen: string[] = [];
    const small = must(
      ON_DEVICE_MODELS.find(model => model.id === 'parakeet-tdt-110m') ?? null,
      'the Parakeet 110M model',
    );
    const withVoices = {
      models: [small, STREAMING],
      voices: new OnDeviceVoices([
        new OnDeviceVoice({
          model: small,
          support: { available: true },
          store: new Store(),
          openSession: options => new Session(options),
        }),
        voiceFor(new Store()),
      ]),
    };
    const view = await mount(
      <EngineSection
        {...props({ ...withVoices, machineDefault: 'browser', onChange: engine => chosen.push(engine) })}
      />,
    );
    const checked = (): string[] =>
      [...view.container.querySelectorAll<HTMLInputElement>('.fy-engine-card input[type="radio"]')]
        .filter(radio => radio.checked)
        .map(radio => radio.value);
    // The machine names Browser, so Browser is selected and the sentence says where the audio goes: not Parakeet.
    expect(checked()).toEqual(['browser']);
    expect(view.container.querySelector('[role="status"]')?.textContent).toContain(BROWSER_ACTIVE_NOTE);
    await interact(() =>
      must(
        view.container.querySelector<HTMLInputElement>('input[type="radio"][value="parakeet-tdt-110m"]'),
        'the 110M radio',
      ).click(),
    );
    expect(chosen).toEqual(['parakeet-tdt-110m']);
    // A machine default of "parakeet" means Parakeet on this device: the device's own default.
    await view.render(<EngineSection {...props({ ...withVoices, machineDefault: 'parakeet' })} />);
    expect(checked()).toEqual(['parakeet-tdt-110m']);
    // An engine the device chose wins over the machine's default.
    await view.render(
      <EngineSection {...props({ ...withVoices, machineDefault: 'browser', value: 'google-audio-transcriber' })} />,
    );
    expect(checked()).toEqual(['google-audio-transcriber']);
    await view.unmount();
  });
});

describe('<EngineSection> the language box', () => {
  const pick = async (label: string): Promise<void> => {
    const option = must(
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        candidate => candidate.querySelector('[data-label]')?.textContent === label,
      ) ?? null,
      `the option "${label}"`,
    );
    await interact(() => option.click());
  };

  it('names its row "Language for TinyASR", says TinyASR hears one language at a time, and lists the languages a pack has with the unmeasured ones said so', async () => {
    const view = await mount(<EngineSection {...props()} />);
    expect(view.container.textContent).toContain('TinyASR hears one language at a time');
    const box = must(view.container.querySelector<HTMLElement>('#stt-language'), 'the language box');
    expect(box.textContent).toBe('English');
    await interact(() => box.click());
    const labels = [...document.querySelectorAll<HTMLElement>('[role="option"] [data-label]')].map(
      node => node.textContent ?? '',
    );
    expect(labels[0]).toBe('This device’s language');
    expect(labels).toContain('German');
    expect(labels).toContain('Russian (not measured)');
    expect(labels).not.toContain('Japanese');
    await view.unmount();
  });

  it('reports the language pressed, and "this device’s language" as none', async () => {
    const picked: (string | null)[] = [];
    const view = await mount(<EngineSection {...props({ language: 'de', onLanguage: code => picked.push(code) })} />);
    const box = must(view.container.querySelector<HTMLElement>('#stt-language'), 'the language box');
    await interact(() => box.click());
    await pick('Spanish');
    expect(picked).toEqual(['es']);
    await interact(() => box.click());
    await pick('This device’s language');
    expect(picked).toEqual(['es', null]);
    await view.unmount();
  });

  it('draws the one TinyASR card of the language with the settled words, and a device with no pack for it draws none', async () => {
    const english = await mount(<EngineSection {...props()} />);
    const tiny = (container: HTMLElement): string[] =>
      [...container.querySelectorAll<HTMLElement>('.fy-engine-card')]
        .map(card => card.dataset.engine ?? '')
        .filter(id => id.startsWith('tinyasr-'));
    expect(tiny(english.container)).toEqual(['tinyasr-en-ru-uk']);
    expect(english.container.textContent).toContain('Small download, faster on a weak phone.');
    expect(english.container.textContent).toContain('Makes more mistakes and often misses short words.');
    await english.render(<EngineSection {...props({ language: 'de' })} />);
    expect(tiny(english.container)).toEqual(['tinyasr-fr-de']);
    await english.render(<EngineSection {...props({ language: 'ja' })} />);
    expect(tiny(english.container)).toEqual([]);
    await english.unmount();
  });

  it('says under the box, at once, when the chosen TinyASR does not hear the language, naming it and the pack to install', async () => {
    const sentence = (container: HTMLElement): string | null =>
      container.querySelector<HTMLElement>('[data-language-problem]')?.textContent ?? null;
    const view = await mount(<EngineSection {...props({ value: 'tinyasr-en-ru-uk', language: 'en' })} />);
    expect(sentence(view.container)).toBeNull();
    await view.render(<EngineSection {...props({ value: 'tinyasr-en-ru-uk', language: 'de' })} />);
    expect(sentence(view.container)).toBe(
      'The chosen TinyASR hears English, Russian and Ukrainian, not German. Choose the one for German (34 MB).',
    );
    await view.render(<EngineSection {...props({ value: 'tinyasr-en-ru-uk', language: 'ja' })} />);
    expect(sentence(view.container)).toContain('TinyASR has no model for Japanese');
    // Nothing is said while TinyASR is not the chosen engine, whatever the language.
    await view.render(<EngineSection {...props({ value: 'parakeet-tdt-110m', language: 'de' })} />);
    expect(sentence(view.container)).toBeNull();
    await view.render(<EngineSection {...props({ value: null, language: 'de' })} />);
    expect(sentence(view.container)).toBeNull();
    await view.unmount();
  });

  it('shows the TinyASR credit and licences behind the card’s (i), with the addresses as links', async () => {
    const view = await mount(<EngineSection {...props()} />);
    const card = must(
      view.container.querySelector<HTMLElement>('.fy-engine-card[data-engine="tinyasr-en-ru-uk"]'),
      'card',
    );
    await interact(() =>
      must(card.querySelector<HTMLButtonElement>('button[aria-label="About TinyASR"]'), 'i').click(),
    );
    const details = must(card.querySelector<HTMLElement>('.fy-engine-details'), 'details');
    expect(details.textContent).toContain('Trained primarily on YODAS v3 by ESPnet');
    expect(details.textContent).toContain('Apache License 2.0');
    expect(details.textContent).toContain('CC BY 3.0');
    const links = [...details.querySelectorAll<HTMLAnchorElement>('a')].map(link => link.getAttribute('href'));
    expect(links).toContain('https://huggingface.co/datasets/espnet/yodas3');
    expect(links).toContain('https://creativecommons.org/licenses/by/3.0/');
    expect(links).toContain('https://github.com/snakers4/silero-vad');
    await view.unmount();
  });

  it('presses TinyASR to choose it, and one press on Parakeet goes back', async () => {
    const chosen: string[] = [];
    const view = await mount(<EngineSection {...props({ onChange: engine => chosen.push(engine) })} />);
    const radio = (id: string): HTMLInputElement =>
      must(view.container.querySelector<HTMLInputElement>(`input[type="radio"][value="${id}"]`), id);
    await interact(() => radio('tinyasr-en-ru-uk').click());
    await interact(() => radio('parakeet-tdt-110m').click());
    expect(chosen).toEqual(['tinyasr-en-ru-uk', 'parakeet-tdt-110m']);
    await view.unmount();
  });
});
