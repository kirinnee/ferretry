import { useEffect, useRef } from 'react';
import type { VoicePluginClient } from '../../shell-voice.ts';

/**
 * A call opens: the machine loads its models now, while the browser may still be asking about the microphone. Nobody waits for it and
 * nothing is said if it fails (a machine from before this route refuses it): the stream loads them then, as it always did.
 *
 * Once per call (`session`), never per stream, and only for as long as the call lives: a machine that wants an unlock first must not
 * be asked again for a call that is over.
 */
export function useWarmVoice({ call }: Partial<Pick<VoicePluginClient, 'call'>>, session: string): void {
  const ask = useRef(call);
  ask.current = call;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `session` is the call; a new client object is not a new one.
  useEffect(() => {
    const over = new AbortController();
    const send = async (): Promise<unknown> =>
      await ask.current?.('POST /v1/voice/warm', { body: {}, signal: over.signal });
    void send().catch(() => undefined);
    return () => over.abort();
  }, [session]);
}
