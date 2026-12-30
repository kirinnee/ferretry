/**
 * The page half of `tiny-dictation.realworld.test.ts`: the SHIPPED registry of on-device voices (`browserOnDeviceVoices`, the same
 * object Settings and the dictation hook hold) and the SHIPPED settings store over the page's real `localStorage`, driven the way
 * the cards drive them (choose, language, Install, dictate), inside the built app's real policy. Bundled by the test; never part of
 * the app.
 */
import { ON_DEVICE_MODELS } from '../../../../app/lib/stt/model-catalog.ts';
import { browserOnDeviceVoices, type SpeechGlobalLike } from '../../../../app/lib/stt/on-device-voices.ts';
import { type DictationEngineId, SttSettingsStore } from '../../../../app/lib/stt/stt-settings.ts';
import { dictationLanguage, visibleModels } from '../../../../app/lib/stt/tiny-packs.ts';

interface Window {
  __api?: Api;
  __violations?: string[];
}
const page = globalThis as unknown as Window & typeof globalThis;
const violations: string[] = [];
page.__violations = violations;
document.addEventListener('securitypolicyviolation', event =>
  violations.push(`${event.violatedDirective} ${event.blockedURI} ${event.sourceFile}`),
);

const assets = JSON.parse(document.getElementById('assets')?.textContent ?? 'null') as {
  readonly workerUrl: string;
  readonly runtimeUrl: string;
};
// How many times the page asked for the microphone: a refused take must not have asked at all.
let microphoneAsks = 0;
const realGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
navigator.mediaDevices.getUserMedia = (constraints?: MediaStreamConstraints) => {
  microphoneAsks += 1;
  return realGetUserMedia(constraints);
};
const settings = new SttSettingsStore(localStorage);
const language = (): string | null => dictationLanguage(settings.get().language, navigator.language);
const voices = browserOnDeviceVoices(page as unknown as SpeechGlobalLike, { tiny: assets }, language);

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

interface Snapshot {
  readonly phase: string;
  readonly totalBytes: number;
  readonly downloadedBytes: number;
  readonly error: string;
}
const snapshotOf = (id: string): Snapshot => {
  const snap = voices.get(id)?.getSnapshot() as
    | { phase: string; totalBytes: number; downloadedBytes: number; error?: { code: string; message: string } }
    | undefined;
  return {
    phase: snap?.phase ?? 'none',
    totalBytes: snap?.totalBytes ?? 0,
    downloadedBytes: snap?.downloadedBytes ?? 0,
    error: snap?.error === undefined ? '' : `${snap.error.code}: ${snap.error.message}`,
  };
};

interface Api {
  state(): Promise<{
    engine: string | null;
    language: string | null;
    heardIn: string | null;
    cards: string[];
    snapshots: Record<string, Snapshot>;
  }>;
  choose(id: string): void;
  setLanguage(code: string | null): void;
  install(id: string): Promise<Snapshot>;
  dictate(id: string, speakMs: number): Promise<{ text: string; failure: string; afterStopMs: number }>;
  /** Press the microphone: the sentence the page refuses with before recording, or `''` when a take opened. */
  pressMicrophone(id: string): Promise<{ refused: string; microphoneAsks: number }>;
}

const api: Api = {
  state: async () => {
    await voices.refresh();
    const stored = settings.get();
    const shown = visibleModels(
      ON_DEVICE_MODELS,
      dictationLanguage(stored.language, navigator.language),
      stored.engine,
    );
    return {
      engine: stored.engine,
      language: stored.language,
      heardIn: language(),
      cards: shown.map(model => model.id),
      snapshots: Object.fromEntries(ON_DEVICE_MODELS.map(model => [model.id, snapshotOf(model.id)])),
    };
  },
  choose: id => void settings.update({ engine: id as DictationEngineId }),
  setLanguage: code => void settings.update({ language: code }),
  install: async id => {
    const voice = voices.get(id);
    if (voice === undefined) throw new Error(`no voice ${id}`);
    await voice.refresh();
    await voice.install();
    return snapshotOf(id);
  },
  dictate: async (id, speakMs) => {
    const voice = voices.get(id);
    if (voice === undefined) throw new Error(`no voice ${id}`);
    await voice.refresh();
    const take = async (ms: number) => {
      let failure = '';
      const session = voice.createSession({
        onStart: () => undefined,
        onTranscript: () => undefined,
        onFailure: error => (failure = `${error.code}: ${error.message}`),
        onAbort: () => undefined,
        onLimit: () => undefined,
        onLive: () => undefined,
      });
      session.start();
      await sleep(ms);
      const stopped = performance.now();
      const text = await session.finish();
      return { text, failure, afterStopMs: Math.round(performance.now() - stopped) };
    };
    // The first take loads the model; the second is the warm dictation a person has from then on.
    await take(300);
    return await take(speakMs);
  },
  pressMicrophone: async id => {
    const voice = voices.get(id);
    if (voice === undefined) throw new Error(`no voice ${id}`);
    await voice.refresh();
    const before = microphoneAsks;
    try {
      const session = voice.createSession({
        onStart: () => undefined,
        onTranscript: () => undefined,
        onFailure: () => undefined,
        onAbort: () => undefined,
        onLimit: () => undefined,
        onLive: () => undefined,
      });
      session.start();
      await sleep(300);
      session.cancel();
      return { refused: '', microphoneAsks: microphoneAsks - before };
    } catch (error) {
      const refused = error instanceof Error ? error.message : String(error);
      return { refused, microphoneAsks: microphoneAsks - before };
    }
  },
};
page.__api = api;
