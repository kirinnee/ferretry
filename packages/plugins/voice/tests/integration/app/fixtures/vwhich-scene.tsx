/** THROWAWAY: Voice mode settings in the real Settings shell over a fake machine. ?state=fast|notyet|gaveup|stranded|native-picked */
import { renderSettingsShell } from '@ferretry/app/testing/settings-shell';
import manifest from '../../../../manifest.ts';
import { VoiceModeSettings } from '../../../../app/features/settings/voice-mode-settings.tsx';
import { LiveVoiceSettingsProvider } from '../../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../../app/lib/voice-chat/live-settings.ts';
import { daemonConnection } from '../../../../app/shell-voice.ts';
import { ReplyVoiceViewSchema, VoiceEngineViewSchema } from '../../../../contract/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const state = params.get('state') ?? 'fast';
const connection = daemonConnection({ daemonId: 'd', baseUrl: 'http://127.0.0.1:1', deviceId: 't' });

const base = { machine: 'ubuntu', loaded: false, doneBytes: 700_000_000 };
const RAW = 'libEGL.so.1: cannot open shared object file';
const engine = (): unknown => {
  const common = { ...base, label: 'Parakeet', sizeBytes: 700_000_000 };
  if (state === 'fast')
    return {
      ...common, state: 'ready',
      runtime: { kind: 'native', threads: 4, sentence: 'Fast voice.', detail: `Google's speech engine could not start on ubuntu (${RAW}).` },
      selfTest: { loadMs: 1900, decodeMs: 300, memoryMb: 912 },
    };
  if (state === 'notyet')
    return {
      ...common, state: 'ready', sizeBytes: 640_000_000,
      runtime: { kind: 'wasm', threads: 1, sentence: 'Slow voice, because the fast voice is not installed yet.', upgradeBytes: 410_000_000 },
      selfTest: { loadMs: 3400, decodeMs: 900, memoryMb: 1800 },
    };
  if (state === 'gaveup')
    return {
      ...common, state: 'ready',
      runtime: { kind: 'wasm', threads: 1, sentence: 'Slow voice, because the fast voice would not start on this machine.', detail: `The fast native engine could not start on ubuntu (${RAW}).` },
      selfTest: { loadMs: 3400, decodeMs: 900, memoryMb: 1800 },
    };
  if (state === 'native-picked')
    return {
      ...common, state: 'ready',
      runtime: { kind: 'native', threads: 4, sentence: 'Fast voice.', upgradeBytes: 615_000_000 },
      selfTest: { loadMs: 1900, decodeMs: 300, memoryMb: 912 },
    };
  return {
    ...common, state: 'failed', doneBytes: 0,
    failure: { code: 'load_failed', sentence: 'Speech could not start on ubuntu. Try again.', detail: `The fast native engine could not start on ubuntu (it stopped 3 times in a row; the last time it crashed).` },
  };
};
const reply = (): unknown => {
  const common = { ...base, label: 'Kokoro', sizeBytes: 330_000_000 };
  if (state === 'fast' || state === 'native-picked')
    return { ...common, state: 'ready', runtime: { kind: 'native', threads: 4, sentence: 'Fast voice.' }, selfTest: { loadMs: 900, speakMs: 300, audioMs: 2100, realTimeFactor: 0.1, memoryMb: 401 } };
  if (state === 'stranded')
    return { ...common, state: 'failed', doneBytes: 0, failure: { code: 'load_failed', sentence: 'The reply voice could not start on ubuntu. Try again.', detail: `The fast native engine could not start on ubuntu (it stopped 3 times in a row).` } };
  return { ...common, state: 'ready', runtime: { kind: 'wasm', threads: 1, sentence: state === 'notyet' ? 'Slow voice, because the fast voice is not installed yet.' : 'Slow voice, because the fast voice would not start on this machine.', ...(state === 'notyet' ? { upgradeBytes: 330_000_000 } : {}) }, selfTest: { loadMs: 2400, speakMs: 900, audioMs: 2100, realTimeFactor: 0.4, memoryMb: 800 } };
};
const client = {
  request: async (path: string, schema: { parse(v: unknown): unknown }) => {
    const route = path.split('?')[0];
    if (route === '/v1/voice/engine') return schema.parse(VoiceEngineViewSchema.parse(engine()));
    if (route === '/v1/voice/reply-voice') return schema.parse(ReplyVoiceViewSchema.parse(reply()));
    if (path.startsWith('/v1/config/file?')) return schema.parse({ text: '', etag: 'e' });
    throw new Error(`not used here: ${path}`);
  },
  onFileChanged: () => () => undefined,
} as never;

const Body = () => (
  <div className="fy-vs">
    <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore({ getItem: () => null, setItem: () => undefined })}>
      <VoiceModeSettings connection={connection} createClient={async () => client} />
    </LiveVoiceSettingsProvider>
  </div>
);
renderSettingsShell({ manifest, bodies: { 'voice-mode': Body } });
