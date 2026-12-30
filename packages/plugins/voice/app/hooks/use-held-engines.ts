/**
 * React binding for what this device already holds of the two engines the default chooses between
 * (`lib/stt/engine-defaults.ts`): today's Parakeet 110M and the TinyASR pack of the language in use. It
 * subscribes to both installs and asks each to re-read what is stored; it never downloads. Until storage has
 * answered, the answer is "not read yet", which the default reads as "holds today's model".
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  CLASSIC_ENGINE,
  type HeldEngines,
  type HeldPhase,
  heldFromPhases,
  lightEngineFor,
} from '../lib/stt/engine-defaults.ts';
import type { OnDeviceVoices } from '../lib/stt/on-device-voices.ts';

export function useHeldEngines(voices: OnDeviceVoices | null, language: string | null): HeldEngines {
  const classic = voices?.get(CLASSIC_ENGINE) ?? null;
  const lightId = lightEngineFor(language);
  const light = lightId === null ? null : (voices?.get(lightId) ?? null);
  const subscribe = useCallback(
    (listener: () => void): (() => void) => {
      const stops = [classic?.subscribe(listener), light?.subscribe(listener)];
      return () => {
        for (const stop of stops) stop?.();
      };
    },
    [classic, light],
  );
  const read = (): string =>
    `${classic?.getSnapshot().phase ?? 'none'}|${lightId === null ? 'absent' : (light?.getSnapshot().phase ?? 'none')}`;
  const phases = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    void classic?.refresh();
    void light?.refresh();
  }, [classic, light]);
  return useMemo(() => {
    const [first, second] = phases.split('|') as [HeldPhase, HeldPhase];
    return heldFromPhases(first, second);
  }, [phases]);
}
