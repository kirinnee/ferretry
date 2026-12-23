import { createRoot } from 'react-dom/client';
import { PauseRow } from '../../../../app/features/settings/pause-row.tsx';
import { ShortWordsRow } from '../../../../app/features/settings/short-words-row.tsx';
import type { VoiceEngineClient } from '../../../../app/features/settings/voice-engine-api.ts';
import { LiveVoiceSettingsProvider } from '../../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../../app/lib/voice-chat/live-settings.ts';
import { SettingGroup } from '../../../../app/shell-voice.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
let file = params.get('state') === 'on' ? 'sendShortWords: true\n' : '';
const client = {
  request: async (path: string, schema: { parse: (v: unknown) => unknown }, init?: { body?: string }) => {
    if (path.startsWith('/v1/config/file?')) return schema.parse({ text: file, etag: 'e' });
    if (params.get('state') === 'refused') throw new Error('The machine refused the change.');
    file = JSON.parse(init?.body ?? '{}').text;
    return schema.parse({ outcome: 'applied' });
  },
} as unknown as VoiceEngineClient;
const store = new LiveVoiceSettingsStore({ getItem: () => null, setItem: () => undefined } as never);
createRoot(document.getElementById('root') as HTMLElement).render(
  <LiveVoiceSettingsProvider store={store}>
    <main className="p-3">
      <SettingGroup label="Voice mode">
        <PauseRow />
        <ShortWordsRow client={client} />
      </SettingGroup>
    </main>
  </LiveVoiceSettingsProvider>,
);
