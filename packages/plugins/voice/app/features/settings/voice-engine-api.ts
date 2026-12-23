/**
 * The browser's half of Voice mode's machine engine: three calls, no audio and no secret. The machine downloads the
 * speech files itself (Install answers at once; the panel reads the state again until it is no longer installing).
 */
import {
  type ReplyVoiceView,
  ReplyVoiceViewSchema,
  type VoiceEngineView,
  VOICE_DETAIL_QUERY,
  VoiceEngineViewSchema,
} from '../../../contract/index.ts';
import type { IFyApiClient, VoicePluginClient } from '../../shell-voice.ts';

export type VoiceEngineClient = Pick<IFyApiClient, 'request' | 'onFileChanged'>;

/**
 * Every call here says it understands the newer fields (`detail`, `measured`): a machine that does not know the flag answers
 * without them (they are optional), and one that does would otherwise answer a page opened before the update in the old shape.
 */
const ASK = `?${VOICE_DETAIL_QUERY}=1`;
const ENGINE_PATH = '/v1/voice/engine';

export const readVoiceEngine = async (client: VoiceEngineClient): Promise<VoiceEngineView> =>
  await client.request(`${ENGINE_PATH}${ASK}`, VoiceEngineViewSchema, { quiet: true });

export const installVoiceEngine = async (client: VoiceEngineClient): Promise<VoiceEngineView> =>
  await client.request(`${ENGINE_PATH}/install${ASK}`, VoiceEngineViewSchema, { method: 'POST' });

export const cancelVoiceEngine = async (client: VoiceEngineClient): Promise<VoiceEngineView> =>
  await client.request(`${ENGINE_PATH}/cancel${ASK}`, VoiceEngineViewSchema, { method: 'POST' });

export const removeVoiceEngine = async (client: VoiceEngineClient): Promise<VoiceEngineView> =>
  await client.request(`${ENGINE_PATH}${ASK}`, VoiceEngineViewSchema, { method: 'DELETE' });

/**
 * A call opens: the machine loads its models now, while the browser may still be asking about the microphone. Nobody waits for it and
 * nothing is said if it fails (a machine from before this route refuses it): the stream loads them then, as it always did.
 */
export const warmVoice = (client: Pick<VoicePluginClient, 'call'>): void => {
  void (async () => await client.call('POST /v1/voice/warm', { body: {} }))().catch(() => undefined);
};

const REPLY_PATH = '/v1/voice/reply-voice';

/** The reply voice (Kokoro) on the machine: the same three calls as the engine, on its own route. */
export const readReplyVoice = async (client: VoiceEngineClient): Promise<ReplyVoiceView> =>
  await client.request(`${REPLY_PATH}${ASK}`, ReplyVoiceViewSchema, { quiet: true });

export const installReplyVoice = async (client: VoiceEngineClient): Promise<ReplyVoiceView> =>
  await client.request(`${REPLY_PATH}/install${ASK}`, ReplyVoiceViewSchema, { method: 'POST' });

export const cancelReplyVoice = async (client: VoiceEngineClient): Promise<ReplyVoiceView> =>
  await client.request(`${REPLY_PATH}/cancel${ASK}`, ReplyVoiceViewSchema, { method: 'POST' });

export const removeReplyVoice = async (client: VoiceEngineClient): Promise<ReplyVoiceView> =>
  await client.request(`${REPLY_PATH}${ASK}`, ReplyVoiceViewSchema, { method: 'DELETE' });
