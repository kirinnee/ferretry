import { afterEach, describe, expect, test } from 'bun:test';
import { VoiceEngineViewSchema } from '../../../contract/index.ts';
import { VoiceModeSettings } from '../../../app/features/settings/voice-mode-settings.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import type { VoiceEngineClient } from '../../../app/features/settings/voice-engine-api.ts';
import { daemonConnection } from '../../../app/shell-voice.ts';
import { SPEAKER_MODEL, SPEAKER_NOTICE } from '../../../daemon/lib/speaker/catalog.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/**
 * Settings › Voice mode shows the speaker recognition model's credit and licence where it names the speech install, and the size on
 * the Install button counts that model. The words come from the machine's view (the daemon's `SPEAKER_NOTICE`); nothing here retypes them.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const connection = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });
const settle = (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 30)));

const viewWith = (speaker: boolean) =>
  VoiceEngineViewSchema.parse({
    state: 'not_installed',
    machine: 'Studio Mac',
    label: 'Parakeet, native',
    sizeBytes: 739_000_000,
    doneBytes: 0,
    loaded: false,
    ...(speaker
      ? { speaker: { label: SPEAKER_MODEL.label, sizeBytes: SPEAKER_MODEL.bytes, notice: SPEAKER_NOTICE } }
      : {}),
  });

const render = async (speaker: boolean, view: unknown = viewWith(speaker)) => {
  const client = {
    request: async (_path: string, schema: { parse: (value: unknown) => unknown }) => schema.parse(view),
  } as unknown as VoiceEngineClient;
  mounted = await mount(
    <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore({ getItem: () => null, setItem: () => undefined })}>
      <VoiceModeSettings connection={connection} createClient={async () => client as never} />
    </LiveVoiceSettingsProvider>,
  );
  await settle();
  return mounted.container;
};

describe('the speaker model notice in Settings › Voice mode', () => {
  test('shows the machine’s notice word for word, with its addresses as links, and says the install size includes the model', async () => {
    const panel = await render(true);
    // The licence is not in the middle of the install: it waits behind the row's (i), and is there, whole, once that is opened.
    expect(panel.querySelector('[data-voice-model-notice]')).toBeNull();
    expect(panel.textContent).not.toContain('NeMo Toolkit');
    await interact(() =>
      (panel.querySelector('[data-setting-row="Speech on this machine"] [data-setting-info]') as HTMLElement).click(),
    );
    const notice = panel.querySelector('[data-voice-model-notice="speaker"]');
    expect(notice?.textContent).toBe(SPEAKER_NOTICE);
    const hrefs = [...(notice?.querySelectorAll('a') ?? [])].map(link => link.getAttribute('href'));
    expect(hrefs).toContain('https://creativecommons.org/licenses/by/4.0/');
    expect(hrefs).toContain('https://catalog.ngc.nvidia.com/orgs/nvidia/teams/nemo/models/titanet_small');
    for (const link of notice?.querySelectorAll('a') ?? []) {
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toContain('noopener');
    }
    expect(panel.querySelector('[data-voice-engine-speaker-size]')?.textContent).toContain('40 MB');
    expect(panel.textContent).toContain('Install on Studio Mac (739 MB)');
  });

  test('a machine with no speaker model says nothing about one', async () => {
    const panel = await render(false);
    await interact(() =>
      (panel.querySelector('[data-setting-row="Speech on this machine"] [data-setting-info]') as HTMLElement).click(),
    );
    expect(panel.querySelector('[data-voice-model-notice]')).toBeNull();
    expect(panel.querySelector('[data-voice-engine-speaker-size]')).toBeNull();
  });
});

const RAW =
  'Google\'s speech engine could not start on Studio Mac (Failed to open library "/home/erng/.ferretry/state/voice/models/libmediapipe": libEGL.so.1: cannot open shared object file).';

const openInfo = (panel: HTMLElement): void =>
  (panel.querySelector('[data-setting-row="Speech on this machine"] [data-setting-info]') as HTMLElement).click();

describe('the engine line in Settings › Voice mode (owner, 2026-12-22: "Google\'s speech engine could not start ... libEGL.so.1", in green)', () => {
  const ready = (runtime: object) => ({
    ...viewWith(false),
    state: 'ready',
    doneBytes: 739_000_000,
    selfTest: { loadMs: 2500, decodeMs: 100, memoryMb: 900 },
    runtime,
  });

  test('another engine took over and works: ONE quiet line (not green, no library, no path), the raw reason behind the (i)', async () => {
    const panel = await render(
      false,
      ready({
        kind: 'native',
        threads: 4,
        sentence: 'Speech works on Studio Mac, with the fast engine.',
        detail: `${RAW} The fast native engine runs on up to 4 threads.`,
      }),
    );
    const line = panel.querySelector('[data-voice-runtime]') as HTMLElement;
    expect(line.textContent).toBe('Speech works on Studio Mac, with the fast engine.');
    expect(line.getAttribute('data-tone')).toBeNull();
    expect(line.querySelector('svg')).toBeNull();
    expect(panel.textContent).not.toMatch(/libEGL|libmediapipe|\/home\//u);
    expect(panel.querySelector('[data-voice-technical-detail]')).toBeNull();
    await interact(() => openInfo(panel));
    expect(panel.querySelector('[data-voice-technical-detail]')?.textContent).toContain('libEGL.so.1');
  });

  test('nothing works: a plain sentence with what to do, and the raw reason only behind the (i)', async () => {
    const panel = await render(false, {
      ...viewWith(false),
      state: 'failed',
      failure: {
        code: 'load_failed',
        sentence: 'Speech could not start on Studio Mac. Try again to fetch the built-in engine.',
        detail: RAW,
      },
    });
    const failure = panel.querySelector('[data-voice-engine-failure]') as HTMLElement;
    expect(failure.textContent).toContain('Try again to fetch the built-in engine.');
    expect(panel.textContent).not.toMatch(/libEGL|libmediapipe|\/home\//u);
    await interact(() => openInfo(panel));
    expect(panel.querySelector('[data-voice-technical-detail]')?.textContent).toContain('libEGL.so.1');
  });

  test('how long it took to load is small print too: behind the (i), not beside "Installed on"', async () => {
    const panel = await render(
      false,
      ready({ kind: 'wasm', threads: 1, sentence: 'Speech works on Studio Mac, with the built-in engine.' }),
    );
    expect(panel.querySelector('[data-voice-engine-ready]')?.textContent).toBe('Installed on Studio Mac.');
    expect(panel.textContent).not.toContain('2.5 s');
    await interact(() => openInfo(panel));
    expect(panel.querySelector('[data-voice-engine-selftest]')?.textContent).toContain('2.5 s');
  });

  test('the model name stays reachable behind the (i), not in the row', async () => {
    const panel = await render(false);
    expect(panel.textContent).not.toContain('Parakeet, native');
    await interact(() => openInfo(panel));
    expect(panel.querySelector('[data-voice-engine-model]')?.textContent).toContain('Parakeet, native');
  });
});
