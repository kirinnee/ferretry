/**
 * What the default engine reads beyond the person's pick (`lib/stt/engine-defaults.ts`): the language
 * dictation is heard in (the person's own, else the device's) and what the device already holds. Read
 * by the microphone, by Settings and by the first-run page, so the three can never name different engines.
 */

import { useMemo } from 'react';
import type { DefaultContext } from '../lib/stt/engine-defaults.ts';
import type { OnDeviceVoices } from '../lib/stt/on-device-voices.ts';
import type { SttSettings } from '../lib/stt/stt-settings.ts';
import { dictationLanguage } from '../lib/stt/tiny-packs.ts';
import { useHeldEngines } from './use-held-engines.ts';

/** The page's own language tag, or `null` outside a browser. */
export const pageLanguageTag = (): string | null =>
  typeof navigator === 'undefined' ? null : (navigator.language ?? null);

export function useDefaultContext(
  voices: OnDeviceVoices | null,
  settings: Pick<SttSettings, 'language'>,
): DefaultContext {
  const language = dictationLanguage(settings.language, pageLanguageTag());
  const held = useHeldEngines(voices, language);
  return useMemo(() => ({ held, language }), [held, language]);
}
