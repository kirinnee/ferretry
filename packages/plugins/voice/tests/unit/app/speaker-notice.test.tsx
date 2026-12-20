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

const render = async (speaker: boolean) => {
  const client = {
    request: async (_path: string, schema: { parse: (value: unknown) => unknown }) => schema.parse(viewWith(speaker)),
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
    const notice = panel.querySelector('[data-voice-model-notice="speaker"]');
    expect(notice?.textContent).toBe(SPEAKER_NOTICE);
    const hrefs = [...(notice?.querySelectorAll('a') ?? [])].map(link => link.getAttribute('href'));
    expect(hrefs).toContain('https://creativecommons.org/licenses/by/4.0/');
    expect(hrefs).toContain('https://catalog.ngc.nvidia.com/orgs/nvidia/teams/nemo/models/titanet_small');
    for (const link of notice?.querySelectorAll('a') ?? []) {
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toContain('noopener');
    }
    // The long explanation sits behind the row's (i).
    await interact(() =>
      (panel.querySelector('[data-setting-row="Speech on this machine"] [data-setting-info]') as HTMLElement).click(),
    );
    expect(panel.querySelector('[data-voice-engine-speaker-size]')?.textContent).toContain('40 MB');
    expect(panel.textContent).toContain('Install on Studio Mac (739 MB)');
  });

  test('a machine with no speaker model says nothing about one', async () => {
    const panel = await render(false);
    expect(panel.querySelector('[data-voice-model-notice]')).toBeNull();
    expect(panel.querySelector('[data-voice-engine-speaker-size]')).toBeNull();
  });
});
