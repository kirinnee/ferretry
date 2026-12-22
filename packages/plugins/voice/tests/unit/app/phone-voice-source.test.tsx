import { afterEach, describe, expect, test } from 'bun:test';
import { HELD_SAVE_WORDS } from '@ferretry/kernel/contract';
import { PhoneVoiceHearIt, PHONE_SAMPLE_LINE } from '../../../app/features/settings/phone-voice.tsx';
import {
  ReplyVoiceSourceRow,
  type ReplySaveOutcome,
  type ReplyVoiceSourceState,
} from '../../../app/features/settings/elevenlabs-voice.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import type { FreshRead } from '../../../app/features/settings/elevenlabs-voice.tsx';
import { DEFAULT_REPLY_VOICE_CHOICE } from '../../../app/lib/reply-voice-config.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import type { SpeakerEvent, SpeakerPort, SpeakRequest } from '../../../app/lib/voice-chat/ports.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import type { ReplyProvider } from '../../../contract/index.ts';
import { daemonConnection } from '../../../app/shell-voice.ts';

/** B5-12: the phone's own voice is a choice beside "On this machine" and ElevenLabs, kept on this device. */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const fakeSpeaker = (supported = true) => {
  const spoken: SpeakRequest[] = [];
  let finish: ((event: SpeakerEvent) => void) | undefined;
  let unlocks = 0;
  const speaker: SpeakerPort = {
    supported,
    voices: () => [],
    unlock: () => {
      unlocks += 1;
    },
    speak: (request, onEvent) => {
      spoken.push(request);
      finish = onEvent;
    },
    stop: () => undefined,
  };
  return { speaker, spoken, unlocks: () => unlocks, finish: (event: SpeakerEvent) => finish?.(event) };
};

const source = (
  provider: ReplyProvider = 'kokoro',
  outcome: ReplySaveOutcome = 'applied',
  over: Partial<ReplyVoiceSourceState> = {},
  /** What a read made NOW says; by default what the page itself believes (a page that is up to date). */
  fresh?: FreshRead,
) => {
  const saved: unknown[] = [];
  const reads: number[] = [];
  const state: ReplyVoiceSourceState = {
    choice: { ...DEFAULT_REPLY_VOICE_CHOICE, provider },
    filePending: false,
    fileKnown: true,
    status: null,
    // The machine's status says which voice is in effect: by default the file's own (a page that is up to date).
    inEffect: over.fileKnown === false ? null : provider,
    lastInEffect: over.fileKnown === false ? null : provider,
    reading: false,
    voices: null,
    busy: null,
    error: null,
    pending: null,
    readProblem: null,
    statusProblem: null,
    refresh: async () => {
      reads.push(reads.length);
      return (
        fresh ??
        (state.fileKnown
          ? { known: true, provider: state.choice.provider, pending: state.filePending }
          : { known: false })
      );
    },
    save: async patch => {
      saved.push(patch);
      return outcome;
    },
    loadVoices: async () => undefined,
    ...over,
  };
  return { state, saved, reads };
};

const mountRow = async (store: LiveVoiceSettingsStore, state: ReplyVoiceSourceState) => {
  mounted = await mount(
    <LiveVoiceSettingsProvider store={store}>
      <ReplyVoiceSourceRow
        state={state}
        machine="desk"
        connection={daemonConnection({ daemonId: 'd', baseUrl: 'https://d.invalid', deviceId: 'x' })}
        speechReady={false}
      />
    </LiveVoiceSettingsProvider>,
  );
};
const radio = (label: string): HTMLInputElement =>
  Array.from(mounted?.container.querySelectorAll('input[type="radio"]') ?? []).find(input =>
    input.closest('label')?.textContent?.includes(label),
  ) as HTMLInputElement;
const q = (selector: string): Element | null => mounted?.container.querySelector(selector) ?? null;

describe("the reply voice source offers the phone's own voice", () => {
  test("it is a third choice, named plainly, and the machine's two are still there", async () => {
    const { state } = source();
    await mountRow(new LiveVoiceSettingsStore(null), state);
    const labels = Array.from(mounted?.container.querySelectorAll('[role="radiogroup"] label') ?? []).map(label =>
      label.textContent?.trim(),
    );
    expect(labels).toEqual(['On this machine', "Phone's own voice", 'ElevenLabs']);
  });

  test("RED→GREEN B5-12: choosing it is this device's choice only: nothing is written to the machine's voice.yaml", async () => {
    const { state, saved } = source();
    const store = new LiveVoiceSettingsStore(null);
    await mountRow(store, state);
    await interact(() => radio("Phone's own voice").click());
    expect(store.get().replyOnPhone).toBe(true);
    expect(saved).toEqual([]);
    expect(q('[data-voice-reply-source]')?.getAttribute('data-voice-reply-source')).toBe('phone');
  });

  test('it says nothing is downloaded and the text stays on this device, and offers Hear it', async () => {
    const { state } = source();
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: true });
    await mountRow(store, state);
    expect(q('[data-voice-phone-note]')?.textContent).toContain('Nothing is downloaded');
    expect(q('[data-voice-phone-hear-it]')).not.toBeNull();
    // The ElevenLabs key and voice rows stay out of the way.
    expect(q('[data-voice-eleven-picker]')).toBeNull();
  });

  test("going back to the machine's voice turns the phone's off and writes the provider only when it changes", async () => {
    const { state, saved } = source('kokoro');
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: true });
    await mountRow(store, state);
    await interact(() => radio('On this machine').click());
    expect(store.get().replyOnPhone).toBe(false);
    expect(saved).toEqual([]);
    await interact(() => radio('ElevenLabs').click());
    // ElevenLabs asks first: nothing is saved until the person says yes to the cost.
    expect(saved).toEqual([]);
    await interact(() => (q('[data-voice-eleven-yes]') as HTMLButtonElement).click());
    expect(saved).toEqual([{ provider: 'elevenlabs' }]);
  });
});

/** The cost sentence, word for word: shown before the first paid use. */
const COST =
  'ElevenLabs is optional and uses your own account: the text of each spoken line goes to ElevenLabs to be turned into sound, and ElevenLabs bills you for it by the character. It never receives your voice or the rest of the chat.';

describe('choosing ElevenLabs shows what it costs and waits for one yes', () => {
  test('the sentence is on screen, in the open, and nothing is saved while it waits', async () => {
    const { state, saved } = source('kokoro');
    await mountRow(new LiveVoiceSettingsStore(null), state);
    expect(q('[data-voice-eleven-ask]')).toBeNull();
    await interact(() => radio('ElevenLabs').click());
    expect(q('[data-voice-eleven-ask]')?.textContent).toContain(COST);
    expect(saved).toEqual([]);
  });

  test('"Not now" saves nothing and puts the question away; the machine voice stays chosen', async () => {
    const { state, saved } = source('kokoro');
    const store = new LiveVoiceSettingsStore(null);
    await mountRow(store, state);
    await interact(() => radio('ElevenLabs').click());
    await interact(() => (q('[data-voice-eleven-no]') as HTMLButtonElement).click());
    expect(q('[data-voice-eleven-ask]')).toBeNull();
    expect(saved).toEqual([]);
    expect(q('[data-voice-reply-source]')?.getAttribute('data-voice-reply-source')).toBe('kokoro');
  });

  test('a yes saves the provider once and turns the phone voice off', async () => {
    const { state, saved } = source('kokoro');
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: true });
    await mountRow(store, state);
    await interact(() => radio('ElevenLabs').click());
    expect(store.get().replyOnPhone).toBe(true);
    await interact(() => (q('[data-voice-eleven-yes]') as HTMLButtonElement).click());
    await interact(() => Promise.resolve());
    expect(saved).toEqual([{ provider: 'elevenlabs' }]);
    expect(store.get().replyOnPhone).toBe(false);
    expect(q('[data-voice-eleven-ask]')).toBeNull();
  });

  test('the question takes the focus when it opens, on "Not now", which reads the cost out as its description', async () => {
    const { state } = source('kokoro');
    await mountRow(new LiveVoiceSettingsStore(null), state);
    await interact(() => radio('ElevenLabs').click());
    const no = q('[data-voice-eleven-no]');
    expect(document.activeElement).toBe(no);
    const described = document.getElementById(no?.getAttribute('aria-describedby') ?? 'none');
    expect(described?.textContent).toBe(COST);
  });

  test('the focus goes back to the source group when the question closes, whether the answer is no or yes (the choices are disabled while saving)', async () => {
    const { state } = source('kokoro');
    await mountRow(new LiveVoiceSettingsStore(null), state);
    await interact(() => radio('ElevenLabs').click());
    await interact(() => (q('[data-voice-eleven-no]') as HTMLButtonElement).click());
    expect(document.activeElement).toBe(q('[data-voice-reply-source-group]'));
    await interact(() => radio('ElevenLabs').click());
    await interact(() => (q('[data-voice-eleven-yes]') as HTMLButtonElement).click());
    expect(document.activeElement).toBe(q('[data-voice-reply-source-group]'));
  });

  test('a yes while the machine is already on ElevenLabs writes nothing: only this device leaves its own voice', async () => {
    const { state, saved } = source('elevenlabs');
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: true });
    await mountRow(store, state);
    await interact(() => radio('ElevenLabs').click());
    await interact(() => (q('[data-voice-eleven-yes]') as HTMLButtonElement).click());
    expect(saved).toEqual([]);
    expect(store.get().replyOnPhone).toBe(false);
  });

  test('a save the machine refuses keeps the phone voice the person had', async () => {
    const { state, saved } = source('kokoro', false);
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: true });
    await mountRow(store, state);
    await interact(() => radio('ElevenLabs').click());
    await interact(() => (q('[data-voice-eleven-yes]') as HTMLButtonElement).click());
    await interact(() => Promise.resolve());
    expect(saved).toEqual([{ provider: 'elevenlabs' }]);
    expect(store.get().replyOnPhone).toBe(true);
  });

  test('a yes the machine HOLDS keeps the phone voice: the change is not in effect, so nothing is left for it', async () => {
    const { state, saved } = source('kokoro', 'pending');
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: true });
    await mountRow(store, state);
    await interact(() => radio('ElevenLabs').click());
    await interact(() => (q('[data-voice-eleven-yes]') as HTMLButtonElement).click());
    await interact(() => Promise.resolve());
    expect(saved).toEqual([{ provider: 'elevenlabs' }]);
    expect(store.get().replyOnPhone).toBe(true);
  });

  test('while the file waits (read so, also after a reload) no choice is called on: the shared held words stand, the row says Waiting for you, nothing to hear', async () => {
    const { state } = source('elevenlabs', 'applied', { filePending: true, pending: HELD_SAVE_WORDS });
    await mountRow(new LiveVoiceSettingsStore(null), state);
    expect(q('[data-voice-reply-pending]')?.textContent).toBe(HELD_SAVE_WORDS);
    expect(q('[data-setting-hint]')?.textContent ?? document.body.textContent).toContain('Waiting for you');
    expect(q('[data-voice-eleven-ask]')).toBeNull();
  });

  test('a yes while the file already names ElevenLabs and waits writes nothing and keeps the phone voice', async () => {
    const { state, saved } = source('elevenlabs', 'applied', { filePending: true, pending: HELD_SAVE_WORDS });
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: true });
    await mountRow(store, state);
    await interact(() => radio('ElevenLabs').click());
    await interact(() => (q('[data-voice-eleven-yes]') as HTMLButtonElement).click());
    expect(saved).toEqual([]);
    expect(store.get().replyOnPhone).toBe(true);
  });

  test('a read that failed after a save says so on its own line', async () => {
    const { state } = source('kokoro', 'applied', {
      readProblem: 'Saved, but voice.yaml could not be read again: network',
    });
    await mountRow(new LiveVoiceSettingsStore(null), state);
    expect(q('[data-voice-reply-read-problem]')?.textContent).toContain('could not be read again');
  });

  describe('choosing the FREE machine voice from the phone voice (ElevenLabs may be what the machine uses)', () => {
    const fromPhone = async (state: ReplyVoiceSourceState) => {
      const store = new LiveVoiceSettingsStore(null);
      store.update({ replyOnPhone: true });
      await mountRow(store, state);
      await interact(() => radio('On this machine').click());
      await interact(() => Promise.resolve());
      return store;
    };

    test('applied: the machine took it, so the phone voice is left', async () => {
      const { state, saved } = source('elevenlabs', 'applied');
      const store = await fromPhone(state);
      expect(saved).toEqual([{ provider: 'kokoro' }]);
      expect(store.get().replyOnPhone).toBe(false);
    });

    test('a) HELD (something else waits): the phone voice stays, so the device never speaks through paid ElevenLabs', async () => {
      const { state, saved } = source('elevenlabs', 'pending');
      const store = await fromPhone(state);
      expect(saved).toEqual([{ provider: 'kokoro' }]);
      expect(store.get().replyOnPhone).toBe(true);
    });

    test('b) REFUSED: the phone voice stays', async () => {
      const { state, saved } = source('elevenlabs', false);
      const store = await fromPhone(state);
      expect(saved).toEqual([{ provider: 'kokoro' }]);
      expect(store.get().replyOnPhone).toBe(true);
    });

    test('c) the file already says the free voice but WAITS: nothing is written and the phone voice stays', async () => {
      const { state, saved } = source('kokoro', 'applied', { filePending: true, pending: HELD_SAVE_WORDS });
      const store = await fromPhone(state);
      expect(saved).toEqual([]);
      expect(store.get().replyOnPhone).toBe(true);
    });

    test('d) voice.yaml could not be read: nothing is written, the phone voice stays, no machine source is shown chosen', async () => {
      const { state, saved } = source('kokoro', 'applied', {
        fileKnown: false,
        readProblem: 'Could not read what is in use (voice.yaml): network',
      });
      const store = await fromPhone(state);
      expect(saved).toEqual([]);
      expect(store.get().replyOnPhone).toBe(true);
    });

    test('the file read and nothing waits, already free: only this device leaves its own voice', async () => {
      const { state, saved } = source('kokoro', 'applied');
      const store = await fromPhone(state);
      expect(saved).toEqual([]);
      expect(store.get().replyOnPhone).toBe(false);
    });
  });

  describe('ONE rule: the phone voice is left only on an answer made fresh for THIS press', () => {
    const press = async (state: ReplyVoiceSourceState) => {
      const store = new LiveVoiceSettingsStore(null);
      store.update({ replyOnPhone: true });
      await mountRow(store, state);
      await interact(() => radio('On this machine').click());
      await interact(() => Promise.resolve());
      return store;
    };

    test('the page is OUT OF DATE (it still reads the free voice; ElevenLabs was confirmed elsewhere and the frame never came): the press reads first, sees ElevenLabs and saves, the phone voice is left only when that applied', async () => {
      const held = source('kokoro', 'pending', {}, { known: true, provider: 'elevenlabs', pending: false });
      const store = await press(held.state);
      expect(held.reads.length).toBe(1);
      expect(held.saved).toEqual([{ provider: 'kokoro' }]);
      expect(store.get().replyOnPhone).toBe(true);
      const applied = source('kokoro', 'applied', {}, { known: true, provider: 'elevenlabs', pending: false });
      expect((await press(applied.state)).get().replyOnPhone).toBe(false);
    });

    test('the read made by the press FAILS (the page said "free" a minute ago): nothing is written and the phone voice stays', async () => {
      const { state, saved } = source('kokoro', 'applied', {}, { known: false });
      const store = await press(state);
      expect(saved).toEqual([]);
      expect(store.get().replyOnPhone).toBe(true);
    });

    test('the file is INVALID while ElevenLabs stays in effect: the read is not known, nothing is written, the phone voice stays', async () => {
      const { state, saved } = source('kokoro', 'applied', { fileKnown: false }, { known: false });
      const store = await press(state);
      expect(saved).toEqual([]);
      expect(store.get().replyOnPhone).toBe(true);
    });

    test('the fresh read says the free voice and nothing waits: only this device leaves its voice, nothing is written', async () => {
      const { state, saved } = source('elevenlabs', 'applied', {}, { known: true, provider: 'kokoro', pending: false });
      const store = await press(state);
      expect(saved).toEqual([]);
      expect(store.get().replyOnPhone).toBe(false);
    });

    test('"Try again" reads again when the source is not known', async () => {
      const { state, reads } = source('kokoro', 'applied', {
        fileKnown: false,
        readProblem: 'voice.yaml has a problem; fix it in the Files panel first.',
      });
      await mountRow(new LiveVoiceSettingsStore(null), state);
      await interact(() => (q('[data-voice-reply-retry]') as HTMLButtonElement).click());
      expect(reads.length).toBe(1);
    });
  });

  describe('THE LAST PRESS WINS: an older press that reads slowly never acts after a newer press', () => {
    /** A read made by a press that ends only when the test lets it. */
    const slowRead = (fresh: FreshRead) => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>(resolve => {
        release = resolve;
      });
      return { refresh: async (): Promise<FreshRead> => (await gate, fresh), release };
    };
    const tick = () => interact(() => new Promise(resolve => setTimeout(resolve, 0)));
    const idle = async () => {
      for (let step = 0; step < 4; step += 1) await tick();
    };

    test('"Use ElevenLabs", then the phone voice before the read ends: nothing is saved and the phone voice stays', async () => {
      const slow = slowRead({ known: true, provider: 'kokoro', pending: false });
      const { state, saved } = source('kokoro', 'applied', { refresh: slow.refresh });
      const store = new LiveVoiceSettingsStore(null);
      store.update({ replyOnPhone: false });
      await mountRow(store, state);
      await interact(() => radio('ElevenLabs').click());
      await interact(() => (q('[data-voice-eleven-yes]') as HTMLButtonElement).click());
      expect(q('[data-voice-reply-checking]')?.textContent).toBe('Checking…');
      await interact(() => radio("Phone's own voice").click());
      expect(q('[data-voice-reply-checking]')).toBeNull();
      slow.release();
      await idle();
      expect(saved).toEqual([]);
      expect(store.get().replyOnPhone).toBe(true);
    });

    test('"On this machine", then the phone voice before the read ends: the phone voice is what is spoken with, the older press says and saves nothing', async () => {
      const slow = slowRead({ known: true, provider: 'elevenlabs', pending: false });
      const { state, saved } = source('elevenlabs', 'applied', { refresh: slow.refresh });
      const store = new LiveVoiceSettingsStore(null);
      store.update({ replyOnPhone: false });
      await mountRow(store, state);
      await interact(() => radio('On this machine').click());
      await interact(() => radio("Phone's own voice").click());
      slow.release();
      await idle();
      expect(saved).toEqual([]);
      expect(store.get().replyOnPhone).toBe(true);
    });

    test('"Use ElevenLabs", then "Not now" before the read ends: the yes is withdrawn, nothing is saved', async () => {
      const slow = slowRead({ known: true, provider: 'kokoro', pending: false });
      const { state, saved } = source('kokoro', 'applied', { refresh: slow.refresh });
      const store = new LiveVoiceSettingsStore(null);
      store.update({ replyOnPhone: true });
      await mountRow(store, state);
      await interact(() => radio('ElevenLabs').click());
      await interact(() => (q('[data-voice-eleven-yes]') as HTMLButtonElement).click());
      // The question opens again and is answered "Not now" while the first read is still out.
      await interact(() => radio('ElevenLabs').click());
      await interact(() => (q('[data-voice-eleven-no]') as HTMLButtonElement).click());
      slow.release();
      await idle();
      expect(saved).toEqual([]);
      expect(store.get().replyOnPhone).toBe(true);
    });

    test("leaving the row while a press reads: it stops too, nothing is saved behind the person's back", async () => {
      const slow = slowRead({ known: true, provider: 'elevenlabs', pending: false });
      const { state, saved } = source('elevenlabs', 'applied', { refresh: slow.refresh });
      const store = new LiveVoiceSettingsStore(null);
      store.update({ replyOnPhone: true });
      await mountRow(store, state);
      await interact(() => radio('On this machine').click());
      await mounted?.unmount();
      mounted = null;
      slow.release();
      await idle();
      expect(saved).toEqual([]);
      expect(store.get().replyOnPhone).toBe(true);
    });

    test('"On this machine" is reading and the person presses "Phone\'s own voice" while it is ALREADY the selected one (no change event): it still overtakes the older press', async () => {
      const slow = slowRead({ known: true, provider: 'kokoro', pending: false });
      const { state, saved } = source('kokoro', 'applied', { refresh: slow.refresh });
      const store = new LiveVoiceSettingsStore(null);
      store.update({ replyOnPhone: true });
      await mountRow(store, state);
      await interact(() => radio('On this machine').click());
      expect(q('[data-voice-reply-checking]')).not.toBeNull();
      await interact(() => radio("Phone's own voice").click());
      expect(q('[data-voice-reply-checking]')).toBeNull();
      slow.release();
      await idle();
      expect(saved).toEqual([]);
      expect(store.get().replyOnPhone).toBe(true);
    });

    test('SECOND RULE: the last read said ElevenLabs, then the file is NOT KNOWN (a failed read, a broken file): picking ElevenLabs opens the cost question and writes nothing', async () => {
      const { state, saved } = source('elevenlabs', 'applied', {
        fileKnown: false,
        readProblem: 'Could not read what is in use (voice.yaml): network',
      });
      const store = new LiveVoiceSettingsStore(null);
      store.update({ replyOnPhone: false });
      await mountRow(store, state);
      await interact(() => radio('ElevenLabs').click());
      await idle();
      expect(q('[data-voice-eleven-ask]')).not.toBeNull();
      expect(saved).toEqual([]);
      // only the yes button writes: and its own fresh read must work first
      await interact(() => (q('[data-voice-eleven-yes]') as HTMLButtonElement).click());
      await idle();
      expect(saved).toEqual([]);
    });

    test('a click on the EMPTY edge of the group is no press: the press that is reading goes on,', async () => {
      const slow = slowRead({ known: true, provider: 'kokoro', pending: false });
      const { state } = source('kokoro', 'applied', { refresh: slow.refresh });
      const store = new LiveVoiceSettingsStore(null);
      store.update({ replyOnPhone: true });
      await mountRow(store, state);
      await interact(() => radio('On this machine').click());
      expect(q('[data-voice-reply-checking]')).not.toBeNull();
      await interact(() => (q('[data-voice-reply-source-group]') as HTMLElement).click());
      expect(q('[data-voice-reply-checking]')).not.toBeNull();
      expect(q('[data-voice-reply-checking]')).not.toBeNull();
      slow.release();
      await idle();
      expect(q('[data-voice-reply-checking]')).toBeNull();
      expect(store.get().replyOnPhone).toBe(false);
    });

    test('a click on a switched-off choice WHILE a save is out is still a press: the late "applied" does not leave the phone voice', async () => {
      let finish: (outcome: 'applied') => void = () => undefined;
      const saving = new Promise<'applied'>(resolve => {
        finish = resolve;
      });
      const { state } = source('elevenlabs', 'applied', {
        refresh: async () => ({ known: true, provider: 'elevenlabs', pending: false }),
        save: () => saving,
      });
      const store = new LiveVoiceSettingsStore(null);
      store.update({ replyOnPhone: true });
      await mountRow(store, state);
      await interact(() => radio('On this machine').click());
      await idle();
      // The save is out and the choices are switched off; the person still presses the phone voice's label.
      await mounted?.render(
        <LiveVoiceSettingsProvider store={store}>
          <ReplyVoiceSourceRow
            state={{ ...state, busy: 'saving' }}
            machine="desk"
            connection={daemonConnection({ daemonId: 'd', baseUrl: 'https://d.invalid', deviceId: 'x' })}
            speechReady={false}
          />
        </LiveVoiceSettingsProvider>,
      );
      await interact(() => (radio("Phone's own voice").closest('label') as HTMLElement).click());
      finish('applied');
      await idle();
      expect(store.get().replyOnPhone).toBe(true);
    });

    test('a press that is not overtaken still works after a slow read, and "Checking…" is gone', async () => {
      const slow = slowRead({ known: true, provider: 'kokoro', pending: false });
      const { state, saved } = source('kokoro', 'applied', { refresh: slow.refresh });
      const store = new LiveVoiceSettingsStore(null);
      store.update({ replyOnPhone: true });
      await mountRow(store, state);
      await interact(() => radio('On this machine').click());
      expect(q('[data-voice-reply-checking]')).not.toBeNull();
      slow.release();
      await idle();
      expect(q('[data-voice-reply-checking]')).toBeNull();
      expect(saved).toEqual([]);
      expect(store.get().replyOnPhone).toBe(false);
    });
  });

  test('the first read of voice.yaml failed: no source is shown chosen, the row says so, and the read problem is on its own line', async () => {
    const { state } = source('kokoro', 'applied', {
      fileKnown: false,
      readProblem: 'Could not read what is in use (voice.yaml): network',
    });
    await mountRow(new LiveVoiceSettingsStore(null), state);
    expect(q('[data-voice-reply-source]')?.getAttribute('data-voice-reply-source')).toBe('unknown');
    expect(document.body.textContent).toContain('Not known');
    expect(q('[data-voice-reply-read-problem]')?.textContent).toContain('Could not read what is in use');
    expect(
      Array.from(mounted?.container.querySelectorAll('input[type="radio"]') ?? []).some(
        input => (input as HTMLInputElement).checked,
      ),
    ).toBe(false);
  });

  test('"Use ElevenLabs" while something else waits on the phone voice does not stay silent: it says "Your change waits with it"', async () => {
    const { state, saved } = source('elevenlabs', 'applied', { filePending: true, pending: HELD_SAVE_WORDS });
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: true });
    await mountRow(store, state);
    await interact(() => radio('ElevenLabs').click());
    await interact(() => (q('[data-voice-eleven-yes]') as HTMLButtonElement).click());
    expect(saved).toEqual([]);
    expect(store.get().replyOnPhone).toBe(true);
    expect(q('[data-voice-reply-pending]')?.textContent).toContain('Your change waits with it');
  });

  test('the text behind the (i) reads as sentences: a space between the phone voice line and the ElevenLabs sentence', async () => {
    const { state } = source('kokoro');
    await mountRow(new LiveVoiceSettingsStore(null), state);
    await interact(() => (q('[data-setting-info]') as HTMLButtonElement).click());
    const words = q('[data-setting-explanation]')?.textContent ?? '';
    expect(words).toContain(`only this device uses it. ${COST}`);
    expect(words).not.toContain('uses it.ElevenLabs');
  });

  test('going back to the free voice, or to the phone voice, asks nothing', async () => {
    const { state, saved } = source('elevenlabs');
    await mountRow(new LiveVoiceSettingsStore(null), state);
    await interact(() => radio('On this machine').click());
    expect(q('[data-voice-eleven-ask]')).toBeNull();
    expect(saved).toEqual([{ provider: 'kokoro' }]);
    await interact(() => radio("Phone's own voice").click());
    expect(q('[data-voice-eleven-ask]')).toBeNull();
  });
});

describe('Hear it for the phone voice', () => {
  test('it speaks the sample inside the tap, through the device speaker, and says Speaking until it ends', async () => {
    const fake = fakeSpeaker();
    mounted = await mount(<PhoneVoiceHearIt speaker={fake.speaker} />);
    const button = q('[data-voice-phone-hear-it]') as HTMLButtonElement;
    await interact(() => button.click());
    expect(fake.unlocks()).toBe(1);
    expect(fake.spoken).toEqual([{ segments: [PHONE_SAMPLE_LINE], rate: 1 }]);
    expect(button.textContent).toContain('Speaking');
    expect(button.disabled).toBe(true);
    await interact(() => fake.finish({ type: 'end' }));
    expect(button.textContent).toContain('Hear it');
    expect(button.disabled).toBe(false);
  });

  test('a device with no voice says so, plainly, and does not pretend', async () => {
    const fake = fakeSpeaker(false);
    mounted = await mount(<PhoneVoiceHearIt speaker={fake.speaker} />);
    await interact(() => (q('[data-voice-phone-hear-it]') as HTMLButtonElement).click());
    expect(fake.spoken).toEqual([]);
    expect(q('[data-voice-phone-failed]')?.textContent).toContain('This device has no voice to read with');
  });

  test('an error from the speaker is said too', async () => {
    const fake = fakeSpeaker();
    mounted = await mount(<PhoneVoiceHearIt speaker={fake.speaker} />);
    await interact(() => (q('[data-voice-phone-hear-it]') as HTMLButtonElement).click());
    await interact(() => fake.finish({ type: 'error', reason: 'failed' }));
    expect(q('[data-voice-phone-failed]')).not.toBeNull();
  });
});

describe('the row names the voice IN EFFECT, not the file (what the machine really uses)', () => {
  const shown = () => q('[data-voice-reply-source]')?.getAttribute('data-voice-reply-source');
  const idle = async () => {
    for (let step = 0; step < 6; step += 1) await interact(() => Promise.resolve());
  };

  test('ElevenLabs waits and the free voice is in effect: "On this machine" is the one highlighted, the waiting one is named, and "Keep this machine\'s voice" takes it back with ONE write', async () => {
    const { state, saved } = source('elevenlabs', 'applied', {
      filePending: true,
      pending: HELD_SAVE_WORDS,
      inEffect: 'kokoro',
      lastInEffect: 'kokoro',
    });
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: false });
    await mountRow(store, state);
    expect(shown()).toBe('kokoro');
    expect(q('[data-setting-hint]')?.textContent).toContain('Waiting for you: ElevenLabs');
    // Nothing of ElevenLabs is drawn as in use (no key row, no voice list, nothing to hear).
    expect(q('[data-voice-eleven-picker]')).toBeNull();
    const keep = q('[data-voice-reply-keep]') as HTMLButtonElement;
    expect(keep.textContent).toBe("Keep this machine's voice");
    await interact(() => keep.click());
    await idle();
    expect(saved).toEqual([{ provider: 'kokoro' }]);
  });

  test('ElevenLabs is in effect and "On this machine" waits: ElevenLabs is highlighted, there is NO Keep ElevenLabs button, and a press on ElevenLabs opens the cost question (0 writes)', async () => {
    const { state, saved } = source('kokoro', 'applied', {
      filePending: true,
      pending: HELD_SAVE_WORDS,
      inEffect: 'elevenlabs',
      lastInEffect: 'elevenlabs',
    });
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: false });
    await mountRow(store, state);
    expect(shown()).toBe('elevenlabs');
    expect(q('[data-setting-hint]')?.textContent).toContain('Waiting for you: On this machine');
    expect(q('[data-voice-reply-keep]')).toBeNull();
    expect(Array.from(mounted?.container.querySelectorAll('button') ?? []).map(b => b.textContent)).not.toContain(
      'Keep ElevenLabs',
    );
    // ElevenLabs is the choice already selected: the press raises no change event, and still asks.
    await interact(() => radio('ElevenLabs').click());
    await idle();
    expect(q('[data-voice-eleven-ask]')).not.toBeNull();
    expect(saved).toEqual([]);
  });

  test('ElevenLabs in effect and nothing waits: a press on it changes nothing and asks nothing (as before)', async () => {
    const { state, saved } = source('elevenlabs', 'applied', { inEffect: 'elevenlabs', lastInEffect: 'elevenlabs' });
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: false });
    await mountRow(store, state);
    await interact(() => radio('ElevenLabs').click());
    await idle();
    expect(q('[data-voice-eleven-ask]')).toBeNull();
    expect(saved).toEqual([]);
  });

  test('no voice is highlighted while the status is read (or was not read): "Checking…" and the words of before; the ElevenLabs rows stay where they are', async () => {
    const { state } = source('elevenlabs', 'applied', { inEffect: null, lastInEffect: 'elevenlabs', reading: true });
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: false });
    await mountRow(store, state);
    expect(shown()).toBe('unknown');
    expect(q('[data-voice-reply-checking]')?.textContent).toBe('Checking…');
    expect(q('[data-voice-eleven-picker]')).not.toBeNull();
    await mounted?.unmount();
    const unread = source('kokoro', 'applied', { inEffect: null, lastInEffect: null, reading: false });
    await mountRow(store, unread.state);
    expect(shown()).toBe('unknown');
    expect(q('[data-voice-reply-checking]')).toBeNull();
  });

  test("a broken voice.yaml: the voice in use is still named, with the file's words beside it; a press on ElevenLabs asks, and nothing is written", async () => {
    const { state, saved } = source('kokoro', 'applied', {
      fileKnown: false,
      inEffect: 'kokoro',
      lastInEffect: 'kokoro',
      readProblem: 'voice.yaml has a problem; fix it in the Files panel first.',
    });
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: false });
    await mountRow(store, state);
    expect(shown()).toBe('kokoro');
    expect(q('[data-voice-reply-read-problem]')?.textContent).toContain('voice.yaml has a problem');
    await interact(() => radio('ElevenLabs').click());
    await idle();
    expect(q('[data-voice-eleven-ask]')).not.toBeNull();
    expect(saved).toEqual([]);
  });

  test('a device on the phone voice is offered no Keep button (it would switch the phone voice off): the press on On this machine is still there', async () => {
    const { state } = source('elevenlabs', 'applied', {
      filePending: true,
      pending: HELD_SAVE_WORDS,
      inEffect: 'kokoro',
      lastInEffect: 'kokoro',
    });
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: true });
    await mountRow(store, state);
    expect(q('[data-voice-reply-keep]')).toBeNull();
    expect(radio('On this machine')).toBeDefined();
  });

  test('a click on ElevenLabs while a save is out (the choices are switched off) opens no cost question and writes nothing', async () => {
    const { state, saved } = source('kokoro', 'applied', {
      filePending: true,
      pending: HELD_SAVE_WORDS,
      inEffect: 'elevenlabs',
      lastInEffect: 'elevenlabs',
      busy: 'saving',
    });
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: false });
    await mountRow(store, state);
    await interact(() => (radio('ElevenLabs').closest('label') as HTMLElement).click());
    await idle();
    expect(q('[data-voice-eleven-ask]')).toBeNull();
    expect(saved).toEqual([]);
  });

  test("the phone's own voice stays the one highlighted, whatever is in effect on the machine", async () => {
    const { state } = source('elevenlabs', 'applied', { inEffect: 'kokoro', lastInEffect: 'kokoro' });
    const store = new LiveVoiceSettingsStore(null);
    store.update({ replyOnPhone: true });
    await mountRow(store, state);
    expect(shown()).toBe('phone');
  });
});
