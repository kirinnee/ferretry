/** SCRATCH (not committed): the Reply voice source row over a made-up machine, for the e-* pictures. ?scene=ask|waiting|saved&theme=studio-light|dark */
import { createRoot } from 'react-dom/client';
import { ReplyVoiceSourceRow, useReplyVoiceSource } from '../../../../app/features/settings/elevenlabs-voice.tsx';
import { LiveVoiceSettingsProvider } from '../../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../../app/lib/voice-chat/live-settings.ts';
import { daemonConnection, SettingGroup } from '../../../../app/shell-voice.ts';
import { ELEVENLABS_HELD_CHANGE, ELEVENLABS_PATH } from '../../../../contract/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'ask';

const file = {
  text: scene !== 'ask' ? 'replyVoice:\n  provider: elevenlabs\n' : 'replyVoice:\n  provider: kokoro\n',
  held: scene !== 'ask' ? [ELEVENLABS_HELD_CHANGE] : (undefined as string[] | undefined),
};
const client = {
  request: async (
    path: string,
    schema: { parse: (value: unknown) => unknown },
    init?: { method?: string; body?: string },
  ) => {
    if (path.startsWith('/v1/config/file') && init?.method === 'PUT') {
      const text = (JSON.parse(String(init.body)) as { text: string }).text;
      file.text = text;
      file.held = text.includes('elevenlabs') ? [ELEVENLABS_HELD_CHANGE] : undefined;
      return schema.parse({
        outcome: file.held === undefined ? 'applied' : 'pending',
        pending: { changes: file.held ?? [] },
      });
    }
    if (path === '/v1/config/status')
      return schema.parse({
        pending: file.held === undefined ? [] : [{ path: 'voice.yaml', etag: 'e', changes: file.held }],
      });
    if (path.startsWith('/v1/config/file')) return schema.parse({ text: file.text, etag: 'e' });
    if (path === ELEVENLABS_PATH)
      return schema.parse({
        usage: { day: '2026-12-22', usedChars: 0, dailyChars: 20_000 },
        keySet: false,
        model: 'm',
      });
    throw new Error(`not in this scene: ${path}`);
  },
};

function Row() {
  const state = useReplyVoiceSource(client as never);
  return (
    <div style={{ padding: 16 }}>
      <SettingGroup title="Voice">
        <ReplyVoiceSourceRow
          state={state}
          machine="studio-mac"
          connection={daemonConnection({ daemonId: 'd', baseUrl: 'https://d.invalid', deviceId: 'x' })}
          speechReady={false}
        />
      </SettingGroup>
    </div>
  );
}

createRoot(document.getElementById('root') ?? document.body.appendChild(document.createElement('div'))).render(
  <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(null)}>
    <Row />
  </LiveVoiceSettingsProvider>,
);
