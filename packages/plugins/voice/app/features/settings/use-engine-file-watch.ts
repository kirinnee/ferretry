import { useEffect, useRef } from 'react';
import type { VoiceEngineView } from '../../../contract/index.ts';
import { fileIsPending, readConfigFile } from '../../shell-voice.ts';
import { readVoiceEngine, type VoiceEngineClient } from './voice-engine-api.ts';

/**
 * voice.yaml moved (a confirm or a discard made elsewhere, or this page's own held save, whose frame may come BEFORE its answer): the
 * engine is read again, so the pick shown is what the machine RUNS. `notWaiting` is called only when the file was READ and no longer
 * waits for the owner: that is the one thing that clears the page's held line. A read that fails leaves everything shown.
 */
export function useEngineFileWatch(
  client: VoiceEngineClient | null,
  apply: (view: VoiceEngineView) => void,
  notWaiting: () => void,
): void {
  // The newest callbacks are read when a frame arrives, so a new function each render does not resubscribe.
  const latest = useRef({ apply, notWaiting });
  latest.current = { apply, notWaiting };
  useEffect(() => {
    if (client === null) return undefined;
    let current = true;
    const stop = client.onFileChanged?.('voice.yaml', () => {
      void Promise.allSettled([readVoiceEngine(client), readConfigFile(client, 'voice.yaml')]).then(
        ([engine, file]) => {
          if (!current) return;
          if (engine.status === 'fulfilled') latest.current.apply(engine.value);
          if (file.status === 'fulfilled' && !fileIsPending(file.value)) latest.current.notWaiting();
        },
      );
    });
    return () => {
      current = false;
      stop?.();
    };
  }, [client]);
}
