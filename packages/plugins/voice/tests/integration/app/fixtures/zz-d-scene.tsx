/** Throwaway scene for the d-* renders of PR 4201 (never committed to the PR). Made-up names only. */
import { createRoot } from 'react-dom/client';
import { LiveVoiceSettingsProvider } from '../../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../../app/lib/voice-chat/live-settings.ts';
import { ReplyVoiceSourceRow, type ReplyVoiceSourceState } from '../../../../app/features/settings/elevenlabs-voice.tsx';
import { DEFAULT_REPLY_VOICE_CHOICE } from '../../../../app/lib/reply-voice-config.ts';
import { daemonConnection, SettingGroup } from '../../../../app/shell-voice.ts';
import { voiceLoosens, VoiceConfigSchema } from '../../../../contract/index.ts';
import { SettingsPicker } from '../../../../../runtimes/app/features/fleet/setup/copy-review-parts.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'ask';

const ON = VoiceConfigSchema.parse({
  replyVoice: { provider: 'elevenlabs', elevenlabs: { voiceId: 'JBFqnCBsd6RMkjVDRZzb', dailyChars: 50_000 } },
});
const sentences = voiceLoosens(undefined, ON);

const state = (pending: string | null): ReplyVoiceSourceState => ({
  choice: { ...DEFAULT_REPLY_VOICE_CHOICE, provider: 'kokoro' },
  status: null,
  voices: null,
  busy: null,
  error: null,
  pending,
  save: async () => undefined,
  loadVoices: async () => undefined,
});
const connection = daemonConnection({ daemonId: 'd', baseUrl: 'https://d.invalid', deviceId: 'x' });

function Settings() {
  const pending =
    scene === 'held' ? `Saved, but not in effect until you confirm it: ${sentences.join('; ').replace(/\.$/u, '')}.` : null;
  return (
    <div className="mx-auto max-w-3xl p-4">
      <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(null)}>
        <SettingGroup label="Voice mode">
          <ReplyVoiceSourceRow state={state(pending)} machine="studio-mac" connection={connection} speechReady={false} />
        </SettingGroup>
      </LiveVoiceSettingsProvider>
    </div>
  );
}

function Copy() {
  return (
    <div className="mx-auto max-w-3xl p-4">
      <SettingsPicker
        source="studio-mac"
        pick={{ docs: new Set(['voice.yaml']), keys: {} }}
        onPick={() => undefined}
        review={
          {
            mode: 'update',
            source: { name: 'studio-mac', verified: 'browser' },
            items: [],
            logins: [],
            keys: [],
            same: { count: 0, probable: 0 },
            fingerprint: 'fp',
            settings: [
              {
                path: 'voice.yaml',
                keys: [
                  {
                    key: 'replyVoice.provider',
                    outcome: 'theirs',
                    choice: 'take',
                    mine: 'kokoro',
                    theirs: 'elevenlabs',
                    loosens: true,
                    loosenings: sentences,
                  },
                ],
              },
            ],
          } as never
        }
      />
    </div>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(scene === 'copy' ? <Copy /> : <Settings />);
