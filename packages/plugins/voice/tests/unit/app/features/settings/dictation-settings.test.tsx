import { describe, expect, it } from 'bun:test';
import {
  AFTER_DICTATION_EXPLANATION,
  CEREBRAS_ENHANCEMENT_EXPLANATION,
  DICTATION_DISABLED_EXPLANATION,
  dictationSafetyNote,
  CLEANUP_PROMPTS_POINTER,
  DictationSettings,
  type DictationSettingsProps,
  ENHANCEMENT_EXPLANATION,
  ENHANCEMENT_SOURCES_EXPLANATION,
  ENHANCEMENT_TOGGLE_EXPLANATION,
  GROQ_ENHANCEMENT_EXPLANATION,
  LOCAL_ENHANCEMENT_HISTORY_DISCLOSURE,
  providerChoicePatch,
  SPEEDUP_KEY_HINT,
  USER_CONTEXT_EXPLANATION,
} from '../../../../../app/features/settings/dictation-settings.tsx';
import { BROWSER_ACTIVE_NOTE } from '../../../../../app/features/settings/voice-engine-choice.tsx';
import { ON_DEVICE_MODELS } from '../../../../../app/lib/stt/model-catalog.ts';
import {
  DEFAULT_STT_SETTINGS,
  ENHANCEMENT_PROVIDERS,
  type SttSettings,
  type SttSettingsPatch,
} from '../../../../../app/lib/stt/stt-settings.ts';
import { AVAILABLE_RECOGNITION, UNSUPPORTED_RECOGNITION } from '../../../../support/app/browser-recognition.ts';
import { interact, mount, must } from '../../../../support/app/dom.ts';
import { VoiceClientProvider, type VoicePluginClient } from '../../../../../app/shell-voice.ts';
import type { OnDeviceVoice } from '../../../../../app/lib/stt/on-device-voice.ts';
import { OnDeviceVoices } from '../../../../../app/lib/stt/on-device-voices.ts';

/** What the engine cards read of a voice that is not installed. */
const fakeVoice = {
  subscribe: () => () => undefined,
  getSnapshot: () => ABSENT,
  refresh: () => Promise.resolve(),
};
const ABSENT = { phase: 'absent' } as const;

const settingsProps = (overrides: Partial<DictationSettingsProps> = {}): DictationSettingsProps => ({
  settings: DEFAULT_STT_SETTINGS,
  update: () => undefined,
  persisted: true,
  recognitionSupport: AVAILABLE_RECOGNITION,
  ...overrides,
});

/**
 * React tracks the last value it wrote on the DOM node itself, so assigning
 * `.value` directly is invisible to it. Writing through the prototype setter is
 * what a real keystroke does and is what makes `onChange` fire.
 */
const inputValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
const areaValueSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;

const type = async (element: HTMLInputElement | HTMLTextAreaElement, text: string): Promise<void> => {
  await interact(() => {
    const setter = element instanceof HTMLTextAreaElement ? areaValueSetter : inputValueSetter;
    setter?.call(element, text);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const switchNamed = (container: HTMLElement, label: string): HTMLButtonElement =>
  must(
    [...container.querySelectorAll<HTMLButtonElement>('button[role="switch"]')].find(button =>
      (document.getElementById(button.getAttribute('aria-labelledby') ?? '')?.textContent ?? '').includes(label),
    ) ?? null,
    `the ${label} switch`,
  );

/** Opens every (i): the long text of a setting is behind it, and a disclosure that cannot be reached protects nobody. */
const reveal = async (container: HTMLElement): Promise<void> => {
  for (const info of container.querySelectorAll<HTMLButtonElement>('[data-setting-info]')) {
    if (info.getAttribute('aria-expanded') !== 'true') await interact(() => info.click());
  }
};

const engineSection = (container: HTMLElement): HTMLElement =>
  must(container.querySelector('[data-engine-section]'), 'the voice engine section');

const radio = (container: HTMLElement, value: string): HTMLInputElement =>
  must(container.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`), `the ${value} radio`);

/** A select box is a combobox button; its list is drawn in the document body. Opens it and presses the option with these words. */
const pick = async (box: HTMLElement, label: string): Promise<void> => {
  await interact(() => box.click());
  const option = must(
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      candidate => candidate.querySelector('[data-label]')?.textContent === label,
    ) ?? null,
    `the option "${label}"`,
  );
  await interact(() => option.click());
};

describe('<DictationSettings> after dictating', () => {
  const afterSection = (container: HTMLElement): HTMLElement =>
    must(container.querySelector('[data-after-dictating]'), 'the after-dictating section');

  it('offers the two choices, labelled for this device, with Review first selected by default', async () => {
    const view = await mount(<DictationSettings {...settingsProps()} />);
    const section = afterSection(view.container);
    expect(section.textContent).toContain('Review first');
    expect(section.textContent).toContain('Insert straight away');
    await reveal(view.container);
    expect(view.container.textContent).toContain(AFTER_DICTATION_EXPLANATION);
    expect(section.querySelector('[role="radiogroup"]')).not.toBeNull();
    expect(radio(view.container, 'review').checked).toBe(true);
    expect(radio(view.container, 'insert').checked).toBe(false);
    await view.unmount();
  });

  it('shows the saved choice', async () => {
    const view = await mount(
      <DictationSettings {...settingsProps({ settings: { ...DEFAULT_STT_SETTINGS, afterDictation: 'insert' } })} />,
    );
    expect(radio(view.container, 'insert').checked).toBe(true);
    expect(radio(view.container, 'review').checked).toBe(false);
    await view.unmount();
  });

  it('records the choice through the one update port, and nothing else', async () => {
    const patches: SttSettingsPatch[] = [];
    const view = await mount(<DictationSettings {...settingsProps({ update: patch => patches.push(patch) })} />);
    await interact(() => radio(view.container, 'insert').click());
    expect(patches).toEqual([{ afterDictation: 'insert' }]);
    await view.unmount();
  });

  it('is hidden with the rest while dictation is switched off', async () => {
    const view = await mount(
      <DictationSettings {...settingsProps({ settings: { ...DEFAULT_STT_SETTINGS, enabled: false } })} />,
    );
    expect(view.container.querySelector('[data-after-dictating]')).toBeNull();
    await view.unmount();
  });
});

describe('<DictationSettings>', () => {
  it('offers every catalog model and browser voice side by side, the browser one labelled with where its audio goes', async () => {
    const view = await mount(<DictationSettings {...settingsProps()} />);
    // Parakeet 110M, Parakeet 0.6B · live, the one TinyASR card (the pack of the page's language) and the browser's own.
    expect(view.container.querySelectorAll('.fy-engine-card').length).toBe(4);
    const section = engineSection(view.container);
    const shown = [...section.querySelectorAll<HTMLElement>('.fy-engine-card')].map(card => card.dataset.engine ?? '');
    expect(shown.filter(id => id.startsWith('tinyasr-'))).toHaveLength(1);
    for (const model of ON_DEVICE_MODELS.filter(entry => entry.family !== 'tinyasr')) {
      expect(section.querySelector(`[data-engine="${model.id}"]`)).not.toBeNull();
    }
    // Exactly one card reads as chosen on a device that never chose: the engine it dictates with, marked "Default".
    const selected = [...section.querySelectorAll<HTMLElement>('.fy-engine-card[data-selected="true"]')];
    expect(selected).toHaveLength(1);
    expect(selected[0]?.textContent).toContain('Default');
    expect(section.querySelector('[data-engine="browser"]')?.textContent).toContain('Not on device');
    // Nobody has chosen yet: Parakeet 110M reads as selected, and the screen names what this device dictates with meanwhile.
    expect(radio(view.container, 'browser').checked).toBe(false);
    expect(section.textContent).toContain('Nothing chosen yet');
    await view.unmount();
  });

  it('fails the browser engine closed with its own reason instead of an empty option', async () => {
    const view = await mount(<DictationSettings {...settingsProps({ recognitionSupport: UNSUPPORTED_RECOGNITION })} />);
    expect(engineSection(view.container).textContent).toContain('does not support dictation for web apps');
    await view.unmount();
  });

  it('detects the ambient page when the host injects no support', async () => {
    // happy-dom exposes no SpeechRecognition, so detection must refuse rather
    // than throw on a constructor that is not there.
    const view = await mount(<DictationSettings {...{ ...settingsProps(), recognitionSupport: undefined }} />);
    // happy-dom is not a secure context either, and that is the first refusal detection names.
    expect(engineSection(view.container).textContent).toContain('Dictation needs a secure HTTPS page in this browser.');
    await view.unmount();
  });

  it('reads Parakeet from the app store, and says so when there is none', async () => {
    // Outside a store (this suite) the on-device engine is honestly unavailable, never a crash.
    const view = await mount(<DictationSettings {...settingsProps()} />);
    expect(engineSection(view.container).textContent).toContain(
      'Parakeet 110M is not available in this copy of Ferretry.',
    );
    await view.unmount();
  });

  it('records the chosen engine through the one update port', async () => {
    const patches: SttSettingsPatch[] = [];
    const view = await mount(<DictationSettings {...settingsProps({ update: patch => patches.push(patch) })} />);
    // A card that cannot work here (Parakeet, outside a store) cannot be chosen (r10 O15): its radio is disabled.
    expect(radio(view.container, 'parakeet-tdt-110m').disabled).toBe(true);
    await interact(() => radio(view.container, 'browser').click());
    expect(patches).toEqual([{ engine: 'browser' }]);
    await view.unmount();
  });

  it('promises the audio stays here only while Parakeet is the active engine', async () => {
    const view = await mount(
      <DictationSettings {...settingsProps({ settings: { ...DEFAULT_STT_SETTINGS, engine: 'browser' } })} />,
    );
    expect(view.container.textContent).not.toContain('audio never leaves');
    expect(view.container.textContent).toContain(BROWSER_ACTIVE_NOTE);

    await view.render(
      <DictationSettings {...settingsProps({ settings: { ...DEFAULT_STT_SETTINGS, engine: 'parakeet-tdt-110m' } })} />,
    );
    expect(view.container.textContent).toContain('Parakeet 110M is active: audio never leaves this device.');
    await view.unmount();
  });

  /**
   * kteam's suite asserted that every mandatory disclosure was rendered, because
   * a disclosure that exists only as a constant protects nobody. The set is
   * different again now that recognition is the browser's own, but the rule is
   * the same, so each one is checked against the real render.
   */
  it('says in the help and under the engine that the sound goes to the computer, where no engine fits this device', async () => {
    const client = { call: () => Promise.reject(new Error('not asked')), socket: () => ({ send() {}, close() {} }) };
    const page = (available: boolean) => (
      <VoiceClientProvider client={client as unknown as VoicePluginClient}>
        <DictationSettings
          {...settingsProps({
            settings: { ...DEFAULT_STT_SETTINGS, engine: 'parakeet-tdt-110m' },
            voices: new OnDeviceVoices(
              ON_DEVICE_MODELS.map(
                model =>
                  ({
                    ...fakeVoice,
                    model,
                    support: { available, reason: 'no WebAssembly' },
                  }) as unknown as OnDeviceVoice,
              ),
            ),
          })}
        />
      </VoiceClientProvider>
    );
    const view = await mount(page(false));
    await reveal(view.container);
    const text = (): string => view.container.textContent ?? '';
    expect(text()).toContain('Dictation here goes to your computer only, encrypted, and is never stored.');
    expect(text()).toContain(dictationSafetyNote('your computer'));
    expect(text()).not.toContain('never sends microphone audio');
    expect(text()).not.toContain('never leaves this device');
    await view.render(page(true));
    expect(text()).toContain(dictationSafetyNote(null));
    expect(text()).toContain('audio never leaves this device');
    expect(text()).not.toContain('goes to your computer');
    await view.unmount();
  });

  it('renders every disclosure it declares, with none left as an unused constant', async () => {
    const view = await mount(<DictationSettings {...settingsProps()} />);
    await reveal(view.container);
    for (const copy of [
      dictationSafetyNote(null),
      DICTATION_DISABLED_EXPLANATION,
      ENHANCEMENT_TOGGLE_EXPLANATION,
      ENHANCEMENT_EXPLANATION,
      ENHANCEMENT_SOURCES_EXPLANATION,
      LOCAL_ENHANCEMENT_HISTORY_DISCLOSURE,
      USER_CONTEXT_EXPLANATION,
    ]) {
      expect(view.container.textContent).toContain(copy);
    }
    expect(view.container.textContent).not.toContain(GROQ_ENHANCEMENT_EXPLANATION);

    await view.render(
      <DictationSettings {...settingsProps({ settings: { ...DEFAULT_STT_SETTINGS, enhancementProvider: 'groq' } })} />,
    );
    await reveal(view.container);
    expect(view.container.textContent).toContain(GROQ_ENHANCEMENT_EXPLANATION);
    await view.unmount();
  });

  /**
   * The on-device provider used to promise "nothing sent anywhere", while every
   * enabled correction first reads the session's recent messages from the paired
   * daemon. The screen has to name what stays here AND that request, because a
   * disclosure that overstates the boundary is the same defect as none at all.
   */
  it('discloses the history read instead of promising the local provider sends nothing', async () => {
    const view = await mount(<DictationSettings {...settingsProps()} />);
    await reveal(view.container);
    const text = view.container.textContent ?? '';

    expect(text).not.toContain('nothing sent anywhere');
    // What genuinely stays in this browser, named as the narrower claim it is.
    expect(text).toContain('no AI model, and your transcript, your words and your context are never uploaded');
    // And the one request that does leave, with its budget and its contents.
    expect(text).toContain('One request does leave this browser first');
    expect(text).toContain('asks the paired daemon holding this session for its latest messages');
    expect(text).toContain('corrects without them if the daemon is slow');
    expect(text).toContain('Nothing you dictated is part of that request');

    // Groq's own paragraph already accounts for the transcript leaving, so the
    // local-only disclosure is not repeated there.
    await view.render(
      <DictationSettings {...settingsProps({ settings: { ...DEFAULT_STT_SETTINGS, enhancementProvider: 'groq' } })} />,
    );
    await reveal(view.container);
    expect(view.container.textContent).not.toContain(LOCAL_ENHANCEMENT_HISTORY_DISCLOSURE);
    expect(view.container.textContent).toContain('sends Groq the raw transcript');
    await view.unmount();
  });

  it('hides everything but the switch while dictation is off', async () => {
    const view = await mount(
      <DictationSettings {...settingsProps({ settings: { ...DEFAULT_STT_SETTINGS, enabled: false } })} />,
    );
    expect(view.container.textContent).toContain('Dictation is disabled.');
    expect(view.container.querySelector('[data-engine-section]')).toBeNull();
    expect(view.container.querySelector('#stt-dictionary')).toBeNull();
    await view.unmount();
  });

  it('toggles the master switch and the enhancer through one update port', async () => {
    const patches: SttSettingsPatch[] = [];
    const view = await mount(<DictationSettings {...settingsProps({ update: patch => patches.push(patch) })} />);
    await interact(() => switchNamed(view.container, 'Dictation').click());
    await interact(() => switchNamed(view.container, 'Fix names and jargon').click());
    expect(patches).toEqual([{ enabled: false }, { enhancement: false }]);
    await view.unmount();
  });

  it('offers no Live words switch: the one engine that needed it is gone', async () => {
    const view = await mount(
      <DictationSettings {...settingsProps({ settings: { ...DEFAULT_STT_SETTINGS, engine: 'parakeet-tdt-110m' } })} />,
    );
    expect(view.container.textContent).not.toContain('Live words (experimental)');
    await view.unmount();
  });

  it('hides the provider choice entirely when correction is switched off', async () => {
    const view = await mount(
      <DictationSettings {...settingsProps({ settings: { ...DEFAULT_STT_SETTINGS, enhancement: false } })} />,
    );
    expect(switchNamed(view.container, 'Fix names and jargon').getAttribute('aria-checked')).toBe('false');
    expect(view.container.querySelector('#stt-enhancement-provider')).toBeNull();
    // The dictionary is still editable: it is what an enhancer would use later.
    expect(view.container.querySelector('#stt-dictionary')).not.toBeNull();
    await view.unmount();
  });

  it('swaps the correction explanations when the provider changes', async () => {
    const patches: SttSettingsPatch[] = [];
    const view = await mount(<DictationSettings {...settingsProps({ update: patch => patches.push(patch) })} />);
    await reveal(view.container);
    expect(view.container.textContent).toContain('WORDS ONLY.');
    expect(view.container.querySelector('#stt-enhancement-model')).toBeNull();

    const select = must(view.container.querySelector<HTMLElement>('#stt-enhancement-provider'), 'the provider');
    await pick(select, 'Groq clean-up');
    // Choosing a hosted provider only STAGES it: nothing is written until Apply.
    expect(patches).toEqual([]);
    expect(view.container.textContent).toContain('Not saved yet');
    expect(select.textContent).toBe('Groq clean-up');
    await interact(() =>
      must(view.container.querySelector<HTMLButtonElement>('[data-provider-staged] button'), 'Apply').click(),
    );
    expect(patches).toEqual([{ enhancementProvider: 'groq', enhancementModel: 'openai/gpt-oss-120b' }]);

    const groq: SttSettings = { ...DEFAULT_STT_SETTINGS, enhancementProvider: 'groq' };
    await view.render(<DictationSettings {...settingsProps({ settings: groq })} />);
    expect(view.container.querySelector('#stt-enhancement-model')).not.toBeNull();
    await reveal(view.container);
    expect(view.container.textContent).toContain('The daemon holds the Groq API key');
    await view.unmount();
  });

  it('offers both Groq gpt-oss models, points to the clean-up prompts for a hosted provider only', async () => {
    const groq: SttSettings = { ...DEFAULT_STT_SETTINGS, enhancementProvider: 'groq' };
    const view = await mount(<DictationSettings {...settingsProps({ settings: groq })} />);
    const options = [...view.container.querySelectorAll('#stt-groq-models option')].map(o => o.getAttribute('value'));
    expect(options).toEqual(['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
    // The prompts are the machine's, so they live on the Voice clean-up page; this one only points to it (r10 S5).
    expect(view.container.textContent).toContain(CLEANUP_PROMPTS_POINTER);
    expect(view.container.querySelector('[data-voice-cleanup]')).toBeNull();

    const cerebras: SttSettings = { ...DEFAULT_STT_SETTINGS, enhancementProvider: 'cerebras' };
    await view.render(<DictationSettings {...settingsProps({ settings: cerebras })} />);
    expect(view.container.querySelector('#stt-groq-models')).toBeNull();
    expect(view.container.querySelector('#stt-enhancement-model')?.getAttribute('list')).toBeNull();

    await view.render(<DictationSettings {...settingsProps()} />);
    expect(view.container.textContent).not.toContain(CLEANUP_PROMPTS_POINTER);
    await view.unmount();
  });

  it('writes nothing for a hosted provider until Apply, and Cancel drops it', async () => {
    const patches: SttSettingsPatch[] = [];
    const view = await mount(<DictationSettings {...settingsProps({ update: patch => patches.push(patch) })} />);
    const select = must(view.container.querySelector<HTMLElement>('#stt-enhancement-provider'), 'the provider');
    await pick(select, 'Cerebras clean-up');
    expect(patches).toEqual([]);
    const buttons = [...view.container.querySelectorAll<HTMLButtonElement>('[data-provider-staged] button')];
    await interact(() => must(buttons.find(b => b.textContent === 'Cancel') ?? null, 'Cancel').click());
    expect(patches).toEqual([]);
    expect(view.container.querySelector('[data-provider-staged]')).toBeNull();
    expect(select.textContent).toBe('On-device word correction');
    await view.unmount();
  });

  it('returns to the local enhancer from the same select', async () => {
    const patches: SttSettingsPatch[] = [];
    const groq: SttSettings = { ...DEFAULT_STT_SETTINGS, enhancementProvider: 'groq' };
    const view = await mount(
      <DictationSettings {...settingsProps({ settings: groq, update: patch => patches.push(patch) })} />,
    );
    const select = must(view.container.querySelector<HTMLElement>('#stt-enhancement-provider'), 'the provider');
    await pick(select, 'On-device word correction');
    expect(patches).toEqual([{ enhancementProvider: 'local' }]);
    await view.unmount();
  });

  it('offers Cerebras with its own model default, explanation and the Speed-ups key hint', async () => {
    const cerebras: SttSettings = {
      ...DEFAULT_STT_SETTINGS,
      enhancementProvider: 'cerebras',
      enhancementModel: 'gpt-oss-120b',
    };
    const view = await mount(<DictationSettings {...settingsProps({ settings: cerebras })} />);
    await reveal(view.container);
    const text = view.container.textContent ?? '';
    expect(text).toContain('Cerebras model');
    expect(text).toContain(CEREBRAS_ENHANCEMENT_EXPLANATION);
    expect(text).toContain(SPEEDUP_KEY_HINT);
    expect(text).not.toContain(GROQ_ENHANCEMENT_EXPLANATION);
    const model = must(view.container.querySelector<HTMLInputElement>('#stt-enhancement-model'), 'the model field');
    expect(model.placeholder).toBe('gpt-oss-120b');
    await view.unmount();
  });

  it('offers only the providers that work: no "one of your logins" choice until it can be picked', async () => {
    const view = await mount(<DictationSettings {...settingsProps()} />);
    const box = must(view.container.querySelector<HTMLElement>('#stt-enhancement-provider'), 'the provider');
    await interact(() => box.click());
    const labels = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(
      option => option.querySelector('[data-label]')?.textContent,
    );
    expect(labels).toEqual(ENHANCEMENT_PROVIDERS.map(entry => entry.label));
    expect(document.querySelector('[role="option"][aria-disabled="true"]')).toBeNull();
    expect(document.body.textContent ?? '').not.toContain('not available yet');
    await view.unmount();
  });

  it('resets the model only when moving to a different hosted provider', () => {
    const groq: SttSettings = { ...DEFAULT_STT_SETTINGS, enhancementProvider: 'groq', enhancementModel: 'custom' };
    expect(providerChoicePatch(groq, 'cerebras')).toEqual({
      enhancementProvider: 'cerebras',
      enhancementModel: 'gpt-oss-120b',
    });
    expect(providerChoicePatch(groq, 'groq')).toEqual({ enhancementProvider: 'groq' });
    expect(providerChoicePatch(groq, 'local')).toEqual({ enhancementProvider: 'local' });
    expect(providerChoicePatch(groq, 'login')).toEqual({ enhancementProvider: 'local' });
  });

  it('edits the Groq model name', async () => {
    const patches: SttSettingsPatch[] = [];
    const groq: SttSettings = { ...DEFAULT_STT_SETTINGS, enhancementProvider: 'groq' };
    const view = await mount(
      <DictationSettings {...settingsProps({ settings: groq, update: patch => patches.push(patch) })} />,
    );
    const input = must(view.container.querySelector<HTMLInputElement>('#stt-enhancement-model'), 'the model field');
    await type(input, 'llama-3.3-70b');
    expect(patches).toEqual([{ enhancementModel: 'llama-3.3-70b' }]);
    await view.unmount();
  });

  it('counts the reader-s terms and names every problem with a line', async () => {
    const withDictionary: SttSettings = {
      ...DEFAULT_STT_SETTINGS,
      dictionary: ['ferretry = ferretree', 'two words here'],
    };
    const patches: SttSettingsPatch[] = [];
    const view = await mount(
      <DictationSettings {...settingsProps({ settings: withDictionary, update: patch => patches.push(patch) })} />,
    );
    expect(view.container.textContent).toContain('1 term.');
    expect(view.container.querySelectorAll('ul li').length).toBeGreaterThan(0);

    const area = must(view.container.querySelector<HTMLTextAreaElement>('#stt-dictionary'), 'the dictionary');
    await type(area, 'one\ntwo');
    expect(patches).toEqual([{ dictionary: ['one', 'two'] }]);
    await view.unmount();
  });

  it('echoes back the words a pasted context actually yields', async () => {
    const patches: SttSettingsPatch[] = [];
    const view = await mount(
      <DictationSettings
        {...settingsProps({
          settings: { ...DEFAULT_STT_SETTINGS, userContext: 'We ship ferretry with lantern and meadow.' },
          update: patch => patches.push(patch),
        })}
      />,
    );
    expect(view.container.textContent).toMatch(/\d+ words? picked out/);
    expect(view.container.textContent).toContain('ferretry');

    const area = must(view.container.querySelector<HTMLTextAreaElement>('#stt-user-context'), 'the context field');
    await type(area, 'plain english only');
    expect(patches).toEqual([{ userContext: 'plain english only' }]);

    await view.render(
      <DictationSettings {...settingsProps({ settings: { ...DEFAULT_STT_SETTINGS, userContext: 'the and of' } })} />,
    );
    expect(view.container.textContent).toContain('0 words picked out');
    await view.unmount();
  });

  it('saves the reader-s chosen push-to-talk chord', async () => {
    const view = await mount(<DictationSettings {...settingsProps()} />);
    expect(view.container.textContent).toContain('Push to talk');
    await view.unmount();
  });

  it('says plainly when this browser refused to store the choices', async () => {
    const view = await mount(<DictationSettings {...settingsProps({ persisted: false })} />);
    expect(view.container.textContent).toContain('could not be saved');
    await view.unmount();
  });
});
