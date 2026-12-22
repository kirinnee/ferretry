import { useEffect, useRef } from 'react';
import type { VoiceEngineView } from '../../../contract/index.ts';
import { readVoiceEngine, type VoiceEngineClient } from './voice-engine-api.ts';

/**
 * voice.yaml moved (a confirm or a discard made elsewhere): the engine is read again, so the pick shown is what the machine RUNS and a
 * held line goes. A read that fails leaves what is shown (the next frame or the next act reads again).
 */
export function useEngineFileWatch(
  client: VoiceEngineClient | null,
  apply: (view: VoiceEngineView) => void,
  clearError: () => void,
): void {
  // The newest callbacks are read when a frame arrives, so a new function each render does not resubscribe.
  const latest = useRef({ apply, clearError });
  latest.current = { apply, clearError };
  useEffect(() => {
    if (client === null) return undefined;
    let current = true;
    const stop = client.onFileChanged?.('voice.yaml', () => {
      void readVoiceEngine(client).then(
        read => {
          if (!current) return;
          latest.current.apply(read);
          latest.current.clearError();
        },
        () => undefined,
      );
    });
    return () => {
      current = false;
      stop?.();
    };
  }, [client]);
}
