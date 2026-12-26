/**
 * Voice's side of `fy setting` (`ui.settables` in `manifest/actions/01-ui.actions.ts`): how each of this device's voice
 * settings is read, written and heard. Every one lives in `LiveVoiceSettingsStore`, the store Settings writes too.
 */
import type { SettingBinding, SettingPreviewer } from '@ferretry/app';
import type { PauseStyle } from '../../../contract/index.ts';
import { browserReadAloud } from '../../hooks/use-read-aloud.ts';
import {
  LIVE_VOICE_SETTINGS_KEY,
  type LiveVoiceSettings,
  type LiveVoiceSettingsPatch,
  type LiveVoiceSettingsStore,
  readOptionsOf,
} from '../../lib/voice-chat/live-settings.ts';
import type { ReadAloudController } from '../../lib/voice-chat/read-aloud.ts';
import { voiceNote } from '../../lib/voice-chat/voice-choice.ts';

/** The value of "no voice picked": the device's best one. */
const BEST_VOICE = 'best';
const PREVIEW_KEY = 'preview:setting-card';
const PREVIEW_SENTENCE = 'This is how a reply will sound.';
/** A browser lists its voices only after it has loaded them: how often it is asked again (as Settings does), and when. */
const VOICE_LOOKS = 10;
const VOICE_LOOK_MS = 300;

/** Asks a reader for its voices until it has some or has had time enough, and tells who waits for them. */
function voiceWatch(reader: () => ReadAloudController) {
  const waiting = new Set<() => void>();
  let looks = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ready = (): boolean => looks >= VOICE_LOOKS || !reader().supported || reader().voices().length > 0;
  const look = (): void => {
    timer = undefined;
    looks += 1;
    if (ready()) for (const tell of [...waiting]) tell();
    else if (waiting.size > 0) timer = setTimeout(look, VOICE_LOOK_MS);
  };
  return {
    ready,
    subscribe: (tell: () => void): (() => void) => {
      waiting.add(tell);
      if (!ready()) timer ??= setTimeout(look, VOICE_LOOK_MS);
      return () => {
        waiting.delete(tell);
        if (waiting.size > 0) return;
        clearTimeout(timer);
        timer = undefined;
      };
    },
  };
}

export interface VoiceSettingPorts {
  readonly store: LiveVoiceSettingsStore;
  /** A voice call is on: a preview would cut into it, and be spoken by the computer's voice, at a speed that is not this one. */
  readonly inCall: () => boolean;
  /** The page's one reader; a suite passes its own. */
  readonly reader?: () => ReadAloudController;
}

export function voiceSettingBindings({
  store,
  inCall,
  reader = browserReadAloud,
}: VoiceSettingPorts): Readonly<Record<string, SettingBinding>> {
  const subscribe = (changed: () => void): (() => void) => {
    const stop = store.subscribe(changed);
    const target = typeof window === 'undefined' ? undefined : window;
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key === LIVE_VOICE_SETTINGS_KEY) store.reload();
    };
    target?.addEventListener('storage', onStorage);
    // Another tab may have written while nobody listened here. After a refused write this page holds the only copy.
    if (store.persisted) store.reload();
    return () => {
      stop();
      target?.removeEventListener('storage', onStorage);
    };
  };
  const bound = (
    read: (settings: LiveVoiceSettings) => string,
    patch: (value: string) => LiveVoiceSettingsPatch,
  ): SettingBinding => ({
    read: () => read(store.get()),
    write: value => void store.update(patch(value)),
    subscribe,
    kept: () => store.persisted,
  });
  const voices = voiceWatch(reader);
  const voiceOf = (id: string) =>
    reader()
      .voices()
      .find(voice => voice.id === id) ?? null;
  /** Speaks the sentence with the value in place of the setting's own, and changes nothing. */
  const heard = (patch: (value: string) => LiveVoiceSettingsPatch) => (): SettingPreviewer | undefined => {
    const controller = reader();
    if (!controller.supported || inCall()) return undefined;
    return {
      label: 'Hear it',
      play: (value, ended) => {
        const settings = { ...store.get(), ...patch(value) };
        controller.read(PREVIEW_KEY, PREVIEW_SENTENCE, { ...readOptionsOf(settings), maxSeconds: 30 });
        const mine = (): boolean => {
          const state = controller.getState();
          return state.key === PREVIEW_KEY && state.status === 'reading';
        };
        const stop = controller.subscribe(() => {
          if (!mine()) ended();
        });
        // A device that could not begin is over before it was listened to.
        if (!mine()) ended();
        return () => {
          stop();
          if (mine()) controller.stop();
        };
      },
    };
  };

  const speed = (value: string): LiveVoiceSettingsPatch => ({ rate: Number(value) });
  const voice = (value: string): LiveVoiceSettingsPatch => ({ voiceId: value === BEST_VOICE ? null : value });
  return {
    'voice.speed': { ...bound(settings => settings.rate.toFixed(1), speed), preview: heard(speed) },
    'voice.voice': {
      ...bound(settings => settings.voiceId ?? BEST_VOICE, voice),
      subscribe: changed => {
        const stops = [subscribe(changed), voices.subscribe(changed)];
        return () => {
          for (const stop of stops) stop();
        };
      },
      ready: voices.ready,
      resolve: name => {
        const wanted = name.trim().toLowerCase();
        if (wanted === BEST_VOICE) return BEST_VOICE;
        return reader()
          .voices()
          .find(each => each.id === name || each.name.toLowerCase() === wanted)?.id;
      },
      label: value => {
        if (value === BEST_VOICE) return 'Best voice for this device';
        return voiceOf(value)?.name ?? (voices.ready() ? value : 'a voice still being looked up');
      },
      warning: value => voiceNote(voiceOf(value)) ?? undefined,
      preview: heard(voice),
    },
    'voice.read-aloud': bound(
      settings => (settings.autoRead ? 'on' : 'off'),
      value => ({ autoRead: value === 'on' }),
    ),
    'voice.read-button': bound(
      settings => (settings.readAloudButton ? 'on' : 'off'),
      value => ({ readAloudButton: value === 'on' }),
    ),
    'voice.pause': bound(
      settings => settings.pauseStyle,
      value => ({ pauseStyle: value as PauseStyle }),
    ),
  };
}
