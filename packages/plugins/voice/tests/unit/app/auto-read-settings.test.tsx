import { afterEach, describe, expect, test } from 'bun:test';
import { AutoReadSettings } from '../../../app/features/settings/auto-read-settings.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { ReadAloudProvider } from '../../../app/hooks/use-read-aloud.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { createReadAloud, type ReadAloudController } from '../../../app/lib/voice-chat/read-aloud.ts';
import { createSpeechSynthesisSpeaker } from '../../../app/lib/voice-chat/speech-synthesis.ts';
import { interact, type Mounted, mount, must } from '../../support/app/dom.ts';
import { FakeSynth, FakeUtterance, voice } from '../../support/app/fake-speech.ts';

/** Settings › This device › Voice › Read replies aloud: every control, in words, over a fake voice. */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const memory = (fail = false) => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (fail) throw new Error('quota');
      data.set(key, value);
    },
  };
};

const rig = (
  voices = [voice('Samantha', 'en-US', { isDefault: true }), voice('Google US English', 'en-US', { local: false })],
) => {
  const synth = new FakeSynth(voices);
  const speaker = createSpeechSynthesisSpeaker({ synth, createUtterance: text => new FakeUtterance(text) });
  const controller: ReadAloudController = createReadAloud({ speaker, language: () => 'en-US' });
  const storage = memory();
  const store = new LiveVoiceSettingsStore(storage);
  return { synth, controller, store, storage };
};

const show = async (
  r: { controller: ReadAloudController; store: LiveVoiceSettingsStore },
  props: { olderMachine?: boolean; startOpen?: boolean } = {},
) => {
  mounted = await mount(
    <LiveVoiceSettingsProvider store={r.store}>
      <ReadAloudProvider controller={r.controller}>
        <AutoReadSettings {...props} />
      </ReadAloudProvider>
    </LiveVoiceSettingsProvider>,
  );
  return mounted.container;
};

const byId = <T extends HTMLElement>(root: HTMLElement, id: string): T => must(root.querySelector<T>(`#${id}`), id);
const change = async (element: HTMLElement, value: string): Promise<void> => {
  await interact(() => {
    // React tracks an input's value through the prototype's setter, so a plain assignment would be ignored.
    const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
};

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

const NEEDS_UPDATE =
  'Auto-read needs a newer Ferretry on your computer. Until you update the Ferretry app on your computer, nothing is read on its own. To have a reply read aloud now, turn on “Show Read aloud on each reply” below, then tap Read aloud on a message.';

const trigger = (root: HTMLElement) => byId<HTMLButtonElement>(root, 'auto-read-voice');
const radios = (root: HTMLElement) => [...root.querySelectorAll<HTMLInputElement>('.fy-ar-list input[type="radio"]')];
/** Opens every (i): a setting's long text is behind it (r10 S5). */
const reveal = async (root: HTMLElement) => {
  for (const info of root.querySelectorAll<HTMLButtonElement>('[data-setting-info]'))
    if (info.getAttribute('aria-expanded') !== 'true') await interact(() => info.click());
};
const openList = async (root: HTMLElement) => interact(() => trigger(root).click());

describe('<AutoReadSettings>', () => {
  test('the section starts OFF, saying so in words, with its long text behind the (i)', async () => {
    const root = await show(rig());
    expect(root.querySelector('[data-setting-group="Read replies aloud"] h3')?.textContent).toBe('Read replies aloud');
    await reveal(root);
    const toggle = must(root.querySelector<HTMLElement>('[role="switch"]'), 'the switch');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById(toggle.getAttribute('aria-labelledby') ?? '')?.textContent).toBe(
      'Auto-read replies',
    );
    expect(root.textContent).toContain('Off by default.');
    expect(root.textContent).toContain('Replies are spoken with the voices built into this device.');
    // A computer that is not known to be old gets no note, and no mention of a daemon anywhere on screen.
    expect(root.querySelector('[data-auto-read-needs-update]')).toBeNull();
    expect(root.textContent?.toLowerCase()).not.toContain('daemon');
  });

  test('a computer known to run an older Ferretry gets the plain-words note, whether the switch is on or off', async () => {
    const r = rig();
    const root = await show(r, { olderMachine: true });
    expect(root.querySelector('[data-auto-read-needs-update]')?.textContent).toBe(NEEDS_UPDATE);
    // The note names the very switch the row below carries, so the two cannot drift apart.
    const switches = [...root.querySelectorAll<HTMLElement>('[role="switch"]')];
    const labels = switches.map(
      item => document.getElementById(item.getAttribute('aria-labelledby') ?? '')?.textContent,
    );
    expect(labels).toContain('Show Read aloud on each reply');
    expect(NEEDS_UPDATE).toContain(`“${'Show Read aloud on each reply'}”`);
    expect(root.textContent?.toLowerCase()).not.toContain('daemon');
    await interact(() => must(root.querySelector<HTMLElement>('[role="switch"]'), 'switch').click());
    expect(root.querySelector('[data-auto-read-needs-update]')?.textContent).toBe(NEEDS_UPDATE);
  });

  test('turning it on saves to this device, says On, and explains what is read and how to stop', async () => {
    const r = rig();
    const root = await show(r);
    await interact(() => must(root.querySelector<HTMLElement>('[role="switch"]'), 'switch').click());
    expect(r.store.get().autoRead).toBe(true);
    expect(JSON.parse(r.storage.data.get('fy:voice:live-settings') ?? '{}')).toMatchObject({
      format: 1,
      autoRead: true,
    });
    const toggle = must(root.querySelector<HTMLElement>('[role="switch"]'), 'switch');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await reveal(root);
    expect(root.textContent).toContain('Tap anywhere or press a key to stop.');
    expect(root.textContent).toContain('The microphone is never used.');
    expect(root.textContent).not.toContain('3 seconds');
  });

  test('the voice picker shows the voice in use, and opens a list grouped by where each voice speaks', async () => {
    const root = await show(rig());
    expect(trigger(root).getAttribute('aria-expanded')).toBe('false');
    expect(trigger(root).textContent).toContain('Best voice for this device');
    expect(root.querySelector('.fy-ar-list')).toBeNull();
    await openList(root);
    expect(trigger(root).getAttribute('aria-expanded')).toBe('true');
    const groups = [...root.querySelectorAll('fieldset legend')].map(legend => legend.textContent);
    expect(groups).toEqual(['On this device', 'Sends text away']);
    expect(radios(root).map(radio => radio.getAttribute('aria-label'))).toEqual([
      'Best voice for this device',
      'Samantha — en-US',
      'Google US English (sends text to Google) — en-US',
    ]);
    expect(radios(root).map(radio => radio.checked)).toEqual([true, false, false]);
    // The vendor is its own line under the name, never glued onto the end of a name that can be cut.
    const rows = [...root.querySelectorAll('.fy-ar-row')];
    const google = rows[2];
    expect(google?.querySelector('.fy-ar-voice-name')?.textContent).toContain('Google US English');
    expect(google?.querySelector('.fy-ar-voice-name')?.textContent).not.toContain('sends text');
    expect(google?.querySelector('.fy-ar-voice-where')?.textContent).toBe('Sends text to Google');
    expect(google?.querySelector('.fy-ar-voice-where')?.hasAttribute('data-remote')).toBe(true);
    expect(rows[1]?.querySelector('.fy-ar-voice-where')?.textContent).toBe('Speaks on this device');
    await interact(() => trigger(root).click());
    expect(root.querySelector('.fy-ar-list')).toBeNull();
  });

  test('a list can arrive open', async () => {
    const root = await show(rig(), { startOpen: true });
    expect(root.querySelector('.fy-ar-list')).not.toBeNull();
  });

  test('choosing a voice is saved and marked Selected; a remote one warns in words; "best" clears it', async () => {
    const r = rig();
    const root = await show(r);
    await openList(root);
    await interact(() => radios(root)[2]?.click());
    expect(r.store.get().voiceId).toBe('uri:Google US English');
    expect(trigger(root).textContent).toContain('Google US English');
    expect(trigger(root).textContent).toContain('Sends text to Google');
    expect(root.textContent).toContain('Google US English sends text to Google to be spoken.');
    expect(root.querySelector('.fy-ar-row[data-selected]')?.textContent).toContain('Selected');
    await interact(() => radios(root)[1]?.click());
    expect(r.store.get().voiceId).toBe('uri:Samantha');
    expect(trigger(root).textContent).toContain('Speaks on this device');
    expect(root.textContent).not.toContain('sends text to Google to be spoken');
    await interact(() => radios(root)[0]?.click());
    expect(r.store.get().voiceId).toBeNull();
  });

  test('a remote voice that is listed but not chosen shows its vendor and no warning', async () => {
    const r = rig();
    r.store.update({ voiceId: 'uri:Samantha' });
    const root = await show(r, { startOpen: true });
    expect(root.textContent).toContain('Sends text to Google');
    expect(root.textContent).not.toContain('to be spoken.');
    expect(radios(root)[2]?.checked).toBe(false);
  });

  test('a stored voice this device no longer has falls back, and says so', async () => {
    const r = rig();
    r.store.update({ voiceId: 'uri:Gone' });
    const root = await show(r);
    expect(trigger(root).textContent).toContain('Best voice for this device');
    expect(root.textContent).toContain('The voice you chose is not on this device any more');
  });

  test('Preview speaks one sentence with the chosen voice and speed, and flips to "Stop preview"', async () => {
    const r = rig();
    r.store.update({ voiceId: 'uri:Samantha', rate: 1.7 });
    const root = await show(r);
    const preview = must(root.querySelector<HTMLButtonElement>('[data-preview]'), 'Preview');
    expect(preview.textContent).toBe('Preview voice');
    await interact(() => preview.click());
    expect(r.synth.spoken[0]?.text).toBe('This is how a reply will sound.');
    expect(r.synth.spoken[0]?.rate).toBe(1.7);
    expect(preview.textContent).toBe('Stop preview');
    await interact(() => preview.click());
    expect(r.controller.getState().status).toBe('stopped');
    expect(preview.textContent).toBe('Preview voice');
  });

  test('a preview that ends by itself puts the button back; leaving the screen silences a preview still going', async () => {
    const r = rig();
    const root = await show(r);
    const preview = must(root.querySelector<HTMLButtonElement>('[data-preview]'), 'Preview');
    await interact(() => preview.click());
    await interact(() => r.synth.play());
    expect(preview.textContent).toBe('Preview voice');
    await interact(() => preview.click());
    expect(r.controller.getState().status).toBe('reading');
    await mounted?.unmount();
    mounted = null;
    expect(r.controller.getState().status).toBe('stopped');
  });

  test('speed: a labelled slider from 0.8 to 4.0 that saves and reads out its value', async () => {
    const r = rig();
    const root = await show(r);
    const slider = byId<HTMLInputElement>(root, 'auto-read-rate');
    expect([slider.min, slider.max, slider.step]).toEqual(['0.8', '4', '0.1']);
    expect(root.querySelector('output')?.textContent).toBe('1.1×');
    await change(slider, '1.8');
    expect(r.store.get().rate).toBe(1.8);
    expect(root.querySelector('output')?.textContent).toBe('1.8×');
    expect(slider.getAttribute('aria-valuetext')).toBe('1.8× normal speed');
  });

  test('speed: above 2 it says that not every voice can follow', async () => {
    const r = rig();
    const root = await show(r);
    const slider = byId<HTMLInputElement>(root, 'auto-read-rate');
    await change(slider, '2');
    expect(root.querySelector('[data-voice-rate-depends]')).toBeNull();
    await change(slider, '3.5');
    expect(r.store.get().rate).toBe(3.5);
    expect(root.querySelector('[data-voice-rate-depends]')?.textContent).toContain('Not every voice can go this fast');
  });

  test('longest reading: 30 seconds up to no limit', async () => {
    const r = rig();
    const root = await show(r);
    const select = byId<HTMLElement>(root, 'auto-read-length');
    expect(root.querySelector('select')).toBeNull();
    expect(select.getAttribute('role')).toBe('combobox');
    await interact(() => select.click());
    expect(
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(
        option => option.querySelector('[data-label]')?.textContent,
      ),
    ).toEqual(['30 seconds', '1 minute', '2 minutes', '5 minutes', 'No limit']);
    await interact(() => select.click());
    expect(select.textContent).toBe('1 minute');
    await pick(select, 'No limit');
    expect(r.store.get().maxSeconds).toBeNull();
    await pick(select, '30 seconds');
    expect(r.store.get().maxSeconds).toBe(30);
    expect(r.store.get().maxSeconds).toBe(30);
  });

  test('what to read: last message by default, every message by choice', async () => {
    const r = rig();
    const root = await show(r);
    const choices = [
      ...root.querySelectorAll<HTMLInputElement>('[role="radiogroup"][aria-label="What to read"] input[type="radio"]'),
    ];
    expect(choices.map(radio => radio.checked)).toEqual([true, false]);
    expect(root.textContent).toContain('Last message of the turn');
    await interact(() => choices[1]?.click());
    expect(r.store.get().whatToRead).toBe('every');
  });

  test('before the device lists any voice it says so, and the speed and switch still work', async () => {
    const r = rig([]);
    const root = await show(r);
    expect(root.textContent).toContain('This device has not listed its voices yet.');
    await openList(root);
    expect(radios(root)).toHaveLength(1);
    expect(root.querySelector('fieldset')).toBeNull();
  });

  test('a browser with no speech says so and offers no controls', async () => {
    const synth = new FakeSynth([]);
    const none = createReadAloud({
      speaker: {
        ...createSpeechSynthesisSpeaker({ synth, createUtterance: t => new FakeUtterance(t) }),
        supported: false,
      },
    });
    const root = await show({ controller: none, store: new LiveVoiceSettingsStore(memory()) });
    expect(root.textContent).toContain('This browser has no built-in voice');
    expect(root.querySelector('[role="switch"]')).toBeNull();
  });

  test('refused storage is said in words', async () => {
    const synth = new FakeSynth([voice('Samantha', 'en-US', { isDefault: true })]);
    const controller = createReadAloud({
      speaker: createSpeechSynthesisSpeaker({ synth, createUtterance: t => new FakeUtterance(t) }),
    });
    const store = new LiveVoiceSettingsStore(memory(true));
    const root = await show({ controller, store });
    expect(root.textContent).not.toContain('could not be saved');
    await interact(() => must(root.querySelector<HTMLElement>('[role="switch"]'), 'switch').click());
    expect(root.textContent).toContain('These choices could not be saved');
  });

  test('without any store the screen still renders on the defaults', async () => {
    mounted = await mount(<AutoReadSettings store={null} />);
    expect(mounted.container.querySelector('h4, p')).not.toBeNull();
  });
});
