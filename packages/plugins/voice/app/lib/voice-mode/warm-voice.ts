import type { VoicePluginClient } from '../../shell-voice.ts';

/**
 * A call opens: the machine loads its models now, while the browser may still be asking about the microphone. Nobody waits for it and
 * nothing is said if it fails (a machine from before this route refuses it): the stream loads them then, as it always did.
 */
export const warmVoice = (client: Pick<VoicePluginClient, 'call'>): void => {
  void (async () => await client.call('POST /v1/voice/warm', { body: {} }))().catch(() => undefined);
};
