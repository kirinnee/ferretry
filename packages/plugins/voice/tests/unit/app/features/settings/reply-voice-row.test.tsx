/**
 * The reply voice row names the model and where it runs, in one line ("Kokoro 82M, on <machine>"), and keeps the
 * sentences under it.
 */
import { describe, expect, it } from 'bun:test';
import { ELEVENLABS_PATH, type ReplyVoiceView } from '../../../../../contract/index.ts';
import { ReplyVoiceRow, type ReplyVoiceState } from '../../../../../app/features/settings/reply-voice.tsx';
import { VoiceModeSettings } from '../../../../../app/features/settings/voice-mode-settings.tsx';
import { LiveVoiceSettingsProvider } from '../../../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../../../app/lib/voice-chat/live-settings.ts';
import { noteClientDaemon } from '@ferretry/app/testing';
import { daemonConnection, VoiceClientProvider } from '../../../../../app/shell-voice.ts';
import { interact, mount, must } from '../../../../support/app/dom.ts';

const view = (overrides: Partial<ReplyVoiceView> = {}): ReplyVoiceView => ({
  state: 'not_installed',
  machine: 'workbox',
  label: 'Kokoro 82M, a natural English reply voice',
  sizeBytes: 164_022_376,
  doneBytes: 0,
  loaded: false,
  ...overrides,
});

const stateOf = (reply: ReplyVoiceView | null): ReplyVoiceState => ({
  view: reply,
  busy: false,
  error: null,
  install: () => undefined,
  remove: () => undefined,
  cancel: () => undefined,
  lost: false,
  recheck: () => undefined,
});

/** The route of a request: the path before its query (every call asks for the newer fields with ?detail=1). */
const routeOf = (path: string): string => path.split('?')[0] ?? '';

describe('<ReplyVoiceRow>', () => {
  it('says the model and where it runs: "Kokoro 82M · runs on <machine>"', async () => {
    const mounted = await mount(<ReplyVoiceRow state={stateOf(view())} speechReady={false} />);
    const title = mounted.container.querySelector('.fy-vs-body > p');
    expect(title?.textContent).toBe('Kokoro 82M, on workbox');
    expect(mounted.container.textContent).not.toContain('a natural English reply voice');
    await mounted.unmount();
  });

  it('keeps the existing sentences under the name', async () => {
    const mounted = await mount(<ReplyVoiceRow state={stateOf(view({ state: 'ready' }))} speechReady={false} />);
    expect(mounted.container.textContent).toContain('Installed on workbox.');
    expect(mounted.container.textContent).toContain('Install speech on workbox above to hear it.');
    await mounted.unmount();
  });

  it('Remove says what goes and what reads instead, and only the second press removes, once', async () => {
    let removed = 0;
    const remove = (): void => {
      removed += 1;
    };
    const state = { ...stateOf(view({ state: 'ready' })), remove };
    const mounted = await mount(<ReplyVoiceRow state={state} speechReady={false} />);
    const find = (mark: string) => mounted.container.querySelector<HTMLButtonElement>(`[${mark}="reply"]`);
    expect(find('data-voice-remove')?.textContent).toContain('Remove the reply voice from workbox');
    await interact(() => find('data-voice-remove')?.click());
    expect(removed).toBe(0);
    expect(find('data-voice-remove-ask')?.textContent).toContain(
      'This device’s own voice reads the replies until you install it again (164 MB).',
    );
    await interact(() => find('data-voice-remove-yes')?.click());
    expect(removed).toBe(1);
    expect(find('data-voice-remove-ask')).toBeNull();
    await mounted.unmount();
  });

  it('with ElevenLabs reading the replies, Remove does not say the device takes over', async () => {
    const mounted = await mount(
      <ReplyVoiceRow state={stateOf(view({ state: 'ready' }))} speechReady={false} provider="elevenlabs" />,
    );
    await interact(() => mounted.container.querySelector<HTMLButtonElement>('[data-voice-remove="reply"]')?.click());
    const words = mounted.container.querySelector('[data-voice-remove-ask="reply"]')?.textContent;
    expect(words).toContain('You can install it again (164 MB).');
    expect(words).not.toContain('own voice');
    await mounted.unmount();
  });

  it('a machine too slow to speak: says who reads the calls, and the person can take its voice anyway and give it back', async () => {
    const client = { call: async () => undefined, socket: () => undefined };
    noteClientDaemon(client, 'machine-1');
    const store = new LiveVoiceSettingsStore(null);
    const row = (provider?: 'elevenlabs') => (
      <LiveVoiceSettingsProvider store={store}>
        <VoiceClientProvider client={client as never}>
          <ReplyVoiceRow
            provider={provider}
            speechReady={false}
            state={stateOf(
              view({ state: 'ready', tooSlow: true, runtime: { kind: 'native', threads: 1, sentence: 'Fast voice.' } }),
            )}
          />
        </VoiceClientProvider>
      </LiveVoiceSettingsProvider>
    );
    const mounted = await mount(row());
    const words = () => mounted.container.querySelector('[data-voice-reply-too-slow]')?.textContent;
    const button = () =>
      must(mounted.container.querySelector<HTMLButtonElement>('[data-voice-reply-anyway]'), 'the choice');
    expect(words()).toContain("so this device's own voice reads your calls");
    // Never "too slow" and "Fast voice." under each other.
    expect(mounted.container.textContent).not.toContain('Fast voice');
    expect(button().textContent).toBe("Use workbox's voice anyway");
    await interact(() => button().click());
    expect(store.get().anywayOn).toEqual(['machine-1']);
    expect(words()).toContain('You chose its voice anyway.');
    await interact(() => button().click());
    expect(store.get().anywayOn).toEqual([]);
    await mounted.unmount();
    // ElevenLabs is not made on this machine: how fast the machine speaks says nothing about it.
    const other = await mount(row('elevenlabs'));
    expect(other.container.querySelector('[data-voice-reply-too-slow]')).toBeNull();
    await other.unmount();
  });

  it('draws nothing before the machine has answered', async () => {
    const mounted = await mount(<ReplyVoiceRow state={stateOf(null)} speechReady={false} />);
    expect(mounted.container.textContent).toBe('');
    await mounted.unmount();
  });
});

describe('Voice mode settings with a stored ElevenLabs key', () => {
  it('uses the key for the voice list only when the person presses Load my voices: none before, one after', async () => {
    const asked: string[] = [];
    const answers: Record<string, unknown> = {
      '/v1/voice/engine': {
        state: 'ready',
        machine: 'desk',
        label: 'Parakeet',
        sizeBytes: 1,
        doneBytes: 1,
        loaded: false,
      },
      '/v1/voice/reply-voice': view(),
      [ELEVENLABS_PATH]: {
        usage: { day: '2026-12-21', usedChars: 0, dailyChars: 20_000 },
        keySet: true,
        model: 'eleven_flash_v2_5',
        provider: 'elevenlabs',
      },
      [`${ELEVENLABS_PATH}/voices`]: { voices: [{ id: 'EXAVITQu4vr4xnSDxMaL', name: 'Sarah' }] },
    };
    const client = {
      request: async (path: string, schema: { parse: (value: unknown) => unknown }) => {
        asked.push(path);
        if (path.startsWith('/v1/config/file?'))
          return schema.parse({ text: 'replyVoice:\n  provider: elevenlabs\n', etag: 'one' });
        if (routeOf(path) in answers) return schema.parse(answers[routeOf(path)]);
        throw new Error('not in this fake');
      },
    };
    const lists = () => asked.filter(path => path === `${ELEVENLABS_PATH}/voices`).length;
    const settle = () => interact(() => new Promise<void>(resolve => setTimeout(resolve, 20)));
    const mounted = await mount(
      <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(null)}>
        <VoiceModeSettings
          connection={daemonConnection({ daemonId: 'a', baseUrl: 'https://a.example.test', deviceId: 'token-a' })}
          createClient={async () => client as never}
        />
      </LiveVoiceSettingsProvider>,
    );
    try {
      await settle();
      expect(asked, 'the page read what ElevenLabs says of the key').toContain(ELEVENLABS_PATH);
      const load = must(mounted.container.querySelector<HTMLButtonElement>('[data-voice-eleven-load]'), 'the button');
      expect(lists(), 'opening the page uses the key for nothing').toBe(0);
      await interact(() => load.click());
      await settle();
      expect(lists(), 'one press is one use').toBe(1);
    } finally {
      await mounted.unmount();
    }
  });
});

describe('Voice mode settings: what the reply voice row says is in use', () => {
  const settingsOver = (fileText: string, statusProvider: string | undefined) => {
    const answers: Record<string, unknown> = {
      '/v1/voice/engine': {
        state: 'ready',
        machine: 'desk',
        label: 'Parakeet',
        sizeBytes: 1,
        doneBytes: 1,
        loaded: false,
      },
      '/v1/voice/reply-voice': view({ state: 'ready' }),
      [ELEVENLABS_PATH]: {
        usage: { day: '2026-12-21', usedChars: 0, dailyChars: 20_000 },
        keySet: true,
        model: 'eleven_flash_v2_5',
        ...(statusProvider === undefined ? {} : { provider: statusProvider }),
      },
    };
    const client = {
      request: async (path: string, schema: { parse: (value: unknown) => unknown }) => {
        if (path.startsWith('/v1/config/file?')) return schema.parse({ text: fileText, etag: 'one' });
        if (routeOf(path) in answers) return schema.parse(answers[routeOf(path)]);
        throw new Error('not in this fake');
      },
    };
    return mount(
      <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(null)}>
        <VoiceModeSettings
          connection={daemonConnection({ daemonId: 'a', baseUrl: 'https://a.example.test', deviceId: 'token-a' })}
          createClient={async () => client as never}
        />
      </LiveVoiceSettingsProvider>,
    );
  };
  const settle = () => interact(() => new Promise<void>(resolve => setTimeout(resolve, 20)));

  it('"ElevenLabs reads the replies now" follows the voice IN EFFECT the machine says, never the file: ElevenLabs only waits, so Hear it stays', async () => {
    const mounted = await settingsOver('replyVoice:\n  provider: elevenlabs\n', 'kokoro');
    try {
      await settle();
      expect(mounted.container.querySelector('[data-voice-hear-elsewhere]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('and it is said once the machine says ElevenLabs is in effect, whatever the file says', async () => {
    const mounted = await settingsOver('replyVoice:\n  provider: kokoro\n', 'elevenlabs');
    try {
      await settle();
      expect(mounted.container.querySelector('[data-voice-hear-elsewhere]')?.textContent).toContain(
        'ElevenLabs reads the replies now',
      );
    } finally {
      await mounted.unmount();
    }
  });
});
