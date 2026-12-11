import { afterEach, describe, expect, test } from 'bun:test';
import { VoiceModeSettings } from '../../../app/features/settings/voice-mode-settings.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { daemonConnection } from '../../../app/shell-voice.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/** Settings › Voice › Voice mode starts with one line that says where voice mode starts: the Talk button. */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const daemon = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });
const memory = () => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
};
const LINE = "Start voice mode with the Talk button under any chat's message box.";

describe('the Talk pointer in Settings › Voice › Voice mode', () => {
  test('it is there when the machine is unreachable, before every other row', async () => {
    mounted = await mount(
      <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(memory())}>
        <VoiceModeSettings
          connection={daemon}
          createClient={async () => {
            throw new Error('offline');
          }}
        />
      </LiveVoiceSettingsProvider>,
    );
    await interact(() => new Promise(resolve => setTimeout(resolve, 20)));
    const line = mounted.container.querySelector('[data-voice-talk-pointer]');
    expect(line?.textContent).toBe(LINE);
    const group = line?.closest('li')?.parentElement;
    expect(group?.querySelector('li')?.contains(line ?? null)).toBe(true);
  });
});
