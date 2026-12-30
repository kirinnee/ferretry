/**
 * EVERY ON-DEVICE SPEECH MODEL THIS DEVICE CAN RUN — one {@link OnDeviceVoice} per catalog entry
 * (`model-catalog.ts`), built once per document by the app store, like the dictation settings.
 *
 * The dictation hook asks it for the voice behind the chosen engine id; Settings lists every one with
 * its install. Each voice is built by its runtime's factory, so adding a runtime is adding a factory,
 * never a branch in the hook or the screen.
 */

import { browserGoogleVoice, type GoogleAssets } from './google-voice.ts';
import { ON_DEVICE_MODELS, type OnDeviceModel, type SpeechRuntimeId } from './model-catalog.ts';
import type { OnDeviceVoice } from './on-device-voice.ts';
import { browserSherpaVoice, type SherpaAssets, type SherpaGlobalLike } from './sherpa-voice.ts';
import { browserTinyVoice, type TinyAssets, type TinyGlobalLike } from './tiny-voice.ts';

export class OnDeviceVoices {
  readonly #voices: readonly OnDeviceVoice[];

  constructor(voices: readonly OnDeviceVoice[]) {
    this.#voices = voices;
  }

  /** Every voice, in catalog order. */
  list(): readonly OnDeviceVoice[] {
    return this.#voices;
  }

  /** The voice behind an engine id, or `null` for `browser`, an unknown id, or a model not built here. */
  get(id: string | null): OnDeviceVoice | null {
    return this.#voices.find(voice => voice.model.id === id) ?? null;
  }

  /** Whether a model other than `except` is installed on `runtime`, so its shared binary must stay. */
  runtimeInUse(runtime: SpeechRuntimeId, except: string): boolean {
    return this.#voices.some(
      voice =>
        voice.model.id !== except && voice.model.runtime === runtime && voice.getSnapshot().phase === 'installed',
    );
  }

  /** Re-read every install. Never downloads. */
  async refresh(): Promise<void> {
    await Promise.all(this.#voices.map(voice => voice.refresh()));
  }
}

/** Where the build put every runtime's worker and binary (bound in `src/main.tsx`). */
export interface SpeechAssets {
  readonly sherpa?: SherpaAssets;
  /** The Google transcriber's worker and MediaPipe WebAssembly runtime; absent from a build without them. */
  readonly google?: GoogleAssets;
  /** The TinyASR worker and its WebAssembly program; absent from a build without them. */
  readonly tiny?: TinyAssets;
}

/** Every global the on-device runtimes read. */
export type SpeechGlobalLike = SherpaGlobalLike & TinyGlobalLike;

/**
 * The production registry, bound to this page. `language` answers, at each take, the two-letter language dictation is heard
 * in (the person's own pick, else the device's); only TinyASR reads it, and without one it is told no language.
 */
export function browserOnDeviceVoices(
  global: SpeechGlobalLike,
  assets: SpeechAssets | null,
  language: () => string | null = () => null,
): OnDeviceVoices {
  // A shared runtime asks the registry at Remove time, once every voice exists.
  let registry: OnDeviceVoices | null = null;
  const runtimeInUse = (model: OnDeviceModel) => (): boolean =>
    registry?.runtimeInUse(model.runtime, model.id) ?? false;
  const voiceFor = (model: OnDeviceModel): OnDeviceVoice => {
    if (model.runtime === 'mediapipe-audio')
      return browserGoogleVoice(global, assets?.google ?? null, runtimeInUse(model));
    if (model.runtime === 'tinyasr-wasm')
      return browserTinyVoice(model, global, assets?.tiny ?? null, language, runtimeInUse(model));
    return browserSherpaVoice(model, global, assets?.sherpa ?? null, runtimeInUse(model));
  };
  registry = new OnDeviceVoices(ON_DEVICE_MODELS.map(voiceFor));
  return registry;
}
