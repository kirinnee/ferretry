/**
 * NEW MACHINE SETUP › "Install speech now?": ONE question. Two choices, a link to Settings › Voice, the privacy, size and
 * memory sentences word for word, nothing downloaded until Next is pressed on "Install speech now", and a drawing for every
 * answer the machine can give (loading, could not answer, not installed, download running, already installed).
 */
import { afterEach, describe, expect, it } from 'bun:test';
import type { StepHost, StepWords } from '@ferretry/kernel/contract';
import {
  MACHINE_VOICE_LINE,
  MACHINE_VOICE_TITLE,
  MachineVoiceStep,
} from '../../../../../app/features/onboarding/machine-voice-step.tsx';
import { LiveVoiceSettingsProvider } from '../../../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../../../app/lib/voice-chat/live-settings.ts';
import {
  speechPrivacySentence,
  speechSizeSentence,
} from '../../../../../app/features/onboarding/machine-voice-words.ts';
import { VoiceModeSettings } from '../../../../../app/features/settings/voice-mode-settings.tsx';
import { ELEVENLABS_PATH } from '../../../../../contract/index.ts';
import manifest from '../../../../../manifest.ts';
import { daemonConnection } from '../../../../../app/shell-voice.ts';
import { interact, type Mounted, mount } from '../../../../support/app/dom.ts';

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const daemon = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });
const settle = (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 30)));

type Engine = 'not_installed' | 'installing' | 'ready' | 'failed';

/** A made-up machine, and every request the page made to it. */
const machine = (engine: Engine, extra: Record<string, unknown> = {}) => {
  const requests: string[] = [];
  const answer = {
    state: engine,
    machine: 'Studio Mac',
    label: 'Parakeet TDT 0.6B v3',
    sizeBytes: 698_905_830,
    doneBytes: engine === 'ready' ? 698_905_830 : engine === 'installing' ? 349_452_915 : 0,
    loaded: false,
    ...(engine === 'failed'
      ? { failure: { code: 'download_failed', sentence: 'The download stopped: the disk is full.' } }
      : {}),
    ...extra,
  };
  return {
    requests,
    installs: () => requests.filter(line => line.includes('/install')),
    createClient: async () =>
      ({
        request: async (
          path: string,
          schema: { parse: (value: unknown) => unknown },
          options?: { method?: string },
        ) => {
          requests.push(`${options?.method ?? 'GET'} ${path}`);
          return schema.parse(answer);
        },
      }) as never,
  };
};

const host = () => {
  const calls: string[] = [];
  let committed: (() => Promise<void>) | null = null;
  let said: StepWords | null = null;
  const step: StepHost = {
    phase: 'daemon',
    appliesTo: [],
    segment: {},
    remember: () => undefined,
    ready: () => void calls.push('ready'),
    skip: why => void calls.push(`skip:${why}`),
    notNeeded: () => undefined,
    commit: save => {
      committed = save;
    },
    done: () => void calls.push('done'),
    busy: () => undefined,
    next: () => void calls.push('next'),
    back: () => undefined,
    say: words => {
      said = words;
    },
  };
  return { step, calls, committed: () => committed, said: () => said };
};

const show = async (engine: Engine, extra: Record<string, unknown> = {}) => {
  const h = host();
  const fake = machine(engine, extra);
  mounted = await mount(
    <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(null)}>
      <MachineVoiceStep connection={daemon} step={h.step} createClient={fake.createClient} />
    </LiveVoiceSettingsProvider>,
  );
  await settle();
  return { h, fake };
};
const text = (): string => mounted?.container.textContent ?? '';
const q = (selector: string): Element | null => mounted?.container.querySelector(selector) ?? null;
const choose = async (title: string): Promise<void> => {
  const radio = Array.from(mounted?.container.querySelectorAll('input[type="radio"]') ?? []).find(input =>
    input.closest('label, [role="radio"], li')?.textContent?.includes(title),
  ) as HTMLElement | undefined;
  if (radio === undefined) throw new Error(`no choice named ${title}`);
  await interact(() => radio.click());
};

describe('the machine voice step: one question', () => {
  it('is declared as a daemon step of the Voice group that IS asked (an `asked: false` step is never drawn)', () => {
    expect(manifest.onboarding).toContainEqual({
      id: 'machine',
      title: 'Voice on this machine',
      order: 70,
      side: 'daemon',
      group: 'Voice',
      stepHost: true,
    });
  });

  it('asks "Install speech now?" with the two choices and the link to Settings, and nothing else', async () => {
    const { h } = await show('not_installed');
    expect(h.said()).toEqual({ title: 'Install speech now?', line: MACHINE_VOICE_LINE });
    expect(MACHINE_VOICE_TITLE).toBe('Install speech now?');
    const titles = Array.from(mounted?.container.querySelectorAll('input[type="radio"]') ?? []).map(radio =>
      radio.closest('label, [role="radio"], li')?.textContent?.trim(),
    );
    expect(titles).toHaveLength(2);
    expect(titles[0]).toContain('Install speech now');
    expect(titles[1]).toContain('Not now');
    const link = q('[data-voice-machine-settings]');
    expect(link?.textContent).toBe('More voice settings');
    expect(link?.getAttribute('href')).toBe('/d/daemon-a/settings/voice');
    // Nothing of the old page: no reply voice, no ElevenLabs, no test, no Done / Skip pair of its own.
    expect(text()).not.toContain('ElevenLabs');
    expect(text()).not.toContain('Phone');
    expect(text()).not.toContain('Talk to test');
    expect(h.calls).toContain('ready');
  });

  it('says where the voice goes, what the download is and what the memory is, word for word', async () => {
    await show('not_installed');
    expect(q('[data-voice-machine-privacy]')?.textContent).toBe(
      'Your voice goes only to Studio Mac, encrypted end to end, and is turned into words there.',
    );
    expect(q('[data-voice-machine-size]')?.textContent).toBe(
      'Installing downloads 699 MB once, and uses up to about 1.8 GB of memory only while you are talking: it lets go of it after 10 idle minutes.',
    );
  });

  it('says the small engine’s own memory words when the small engine is the pick', async () => {
    await show('not_installed', {
      choice: {
        selected: 'google-small',
        options: [
          { id: 'google', label: 'Larger', description: 'More accurate.', credit: 'Credit.', sizeBytes: 700_000_000 },
          {
            id: 'google-small',
            label: 'Smaller',
            description: 'Smaller download.',
            credit: 'Credit.',
            sizeBytes: 300_000_000,
          },
        ],
      },
    });
    expect(q('[data-voice-machine-size]')?.textContent).toBe(
      'Installing downloads 699 MB once, and its transcriber measured about 440 MiB of memory (voice detection runs beside it and is not in that figure) only while you are talking: it lets go of it after 10 idle minutes.',
    );
  });

  it('downloads NOTHING by itself: "Not now" is the default, no commit is registered, and picking only registers one', async () => {
    const { h, fake } = await show('not_installed');
    expect(h.committed()).toBeNull();
    await choose('Install speech now');
    expect(h.committed()).not.toBeNull();
    expect(fake.installs(), 'a pick is not a download').toEqual([]);
    await choose('Not now');
    expect(h.committed()).toBeNull();
    expect(fake.installs()).toEqual([]);
  });

  it('Next on "Install speech now" runs ONE install call on the machine', async () => {
    const { h, fake } = await show('not_installed');
    await choose('Install speech now');
    await interact(async () => await h.committed()?.());
    expect(fake.installs()).toEqual(['POST /v1/voice/engine/install']);
  });

  it('a failed earlier install says why and still asks the question', async () => {
    await show('failed');
    expect(q('[data-voice-machine-failure]')?.textContent).toBe('The download stopped: the disk is full.');
    expect(text()).toContain('Install speech now');
  });
});

describe('the step and Settings say the same words', () => {
  it('Settings › Voice › Speech on this machine says exactly the privacy and size sentences this page says', async () => {
    const engine = {
      state: 'not_installed',
      machine: 'Studio Mac',
      label: 'Parakeet',
      sizeBytes: 698_905_830,
      doneBytes: 0,
      loaded: false,
    };
    const answers: Record<string, unknown> = {
      '/v1/voice/engine': engine,
      '/v1/voice/reply-voice': { ...engine, label: 'Kokoro', sizeBytes: 164_022_376 },
      [ELEVENLABS_PATH]: { usage: { day: '2026-12-21', usedChars: 0, dailyChars: 20_000 }, keySet: false, model: 'm' },
    };
    const client = {
      request: async (path: string, schema: { parse: (value: unknown) => unknown }) => {
        if (path.startsWith('/v1/config/file?')) return schema.parse({ text: '', etag: 'one' });
        if (path in answers) return schema.parse(answers[path]);
        throw new Error('not in this fake');
      },
    };
    mounted = await mount(
      <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(null)}>
        <VoiceModeSettings connection={daemon} createClient={async () => client as never} />
      </LiveVoiceSettingsProvider>,
    );
    await settle();
    await interact(() => (q('#settings-voice-mode-speech [data-setting-info]') as HTMLButtonElement).click());
    const words = q('#settings-voice-mode-speech [data-setting-explanation]')?.textContent ?? '';
    expect(words).toContain(speechPrivacySentence('Studio Mac'));
    expect(words).toContain(speechSizeSentence({ sizeBytes: 698_905_830 }));
  });
});

describe('the machine voice step: every answer the machine can give is drawn', () => {
  it('LOADING: placeholder rows and "Asking this machine…" while the first answer is awaited, and the frame is not held', async () => {
    const h = host();
    mounted = await mount(
      <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(null)}>
        <MachineVoiceStep
          connection={daemon}
          step={h.step}
          createClient={async () => ({ request: () => new Promise(() => undefined) }) as never}
        />
      </LiveVoiceSettingsProvider>,
    );
    await settle();
    expect(q('[data-voice-machine-state]')?.getAttribute('data-voice-machine-state')).toBe('loading');
    expect(q('[data-voice-machine-loading]')?.textContent).toBe('Asking this machine…');
    expect(text()).not.toBe('');
    expect(h.calls).toContain('ready');
    expect(h.committed()).toBeNull();
  });

  it('COULD NOT ANSWER: one line with Try again (never an empty page), nothing to install, and Try again asks again', async () => {
    const h = host();
    let asked = 0;
    let working = false;
    const answer = machine('not_installed');
    mounted = await mount(
      <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(null)}>
        <MachineVoiceStep
          connection={daemon}
          step={h.step}
          createClient={async () =>
            ({
              request: async (path: string, schema: { parse: (value: unknown) => unknown }) => {
                asked += 1;
                if (!working) throw new Error('unreachable');
                const made = (await answer.createClient()) as unknown as {
                  request: (path: string, schema: { parse: (value: unknown) => unknown }) => Promise<unknown>;
                };
                return await made.request(path, schema);
              },
            }) as never
          }
        />
      </LiveVoiceSettingsProvider>,
    );
    await settle();
    expect(q('[data-voice-machine-state]')?.getAttribute('data-voice-machine-state')).toBe('failed');
    expect(text()).toContain('This machine did not answer, so speech cannot be installed from here yet.');
    expect(text()).toContain('Try again');
    expect(h.committed()).toBeNull();
    expect(q('[data-voice-machine-settings]')).not.toBeNull();
    const before = asked;
    working = true;
    await interact(() =>
      (
        Array.from(mounted?.container.querySelectorAll('button') ?? []).find(
          b => b.textContent === 'Try again',
        ) as HTMLElement
      ).click(),
    );
    await settle();
    expect(asked).toBeGreaterThan(before);
    expect(q('[data-voice-machine-state]')?.getAttribute('data-voice-machine-state')).toBe('not_installed');
  });

  it('DOWNLOAD RUNNING: the machine’s own progress, and nothing to ask', async () => {
    const { h } = await show('installing');
    expect(q('[data-voice-machine-installing]')?.textContent).toBe('Downloading to Studio Mac: 349 MB of 699 MB.');
    expect(q('progress')?.getAttribute('value')).toBe('349452915');
    expect(q('input[type="radio"]')).toBeNull();
    expect(h.committed()).toBeNull();
    expect(q('[data-voice-machine-settings]')).not.toBeNull();
  });

  it('ALREADY INSTALLED: says so and where the voice goes, and asks nothing', async () => {
    const { h, fake } = await show('ready');
    expect(q('[data-voice-machine-installed]')?.textContent).toBe('Speech is installed on Studio Mac.');
    expect(q('[data-voice-machine-privacy]')?.textContent).toContain('Your voice goes only to Studio Mac');
    expect(q('input[type="radio"]')).toBeNull();
    expect(h.committed()).toBeNull();
    expect(fake.installs()).toEqual([]);
  });

  it('a host with no frame (no say, no commit effect) still draws the page', async () => {
    const h = host();
    const bare: StepHost = { ...h.step, say: undefined as never };
    const fake = machine('not_installed');
    mounted = await mount(
      <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(null)}>
        <MachineVoiceStep connection={daemon} step={bare} createClient={fake.createClient} />
      </LiveVoiceSettingsProvider>,
    );
    await settle();
    expect(q('[data-voice-machine-step]')).not.toBeNull();
  });
});
