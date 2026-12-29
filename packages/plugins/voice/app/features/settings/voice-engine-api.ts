/**
 * The browser's half of Voice mode's machine engine: three calls, no audio and no secret. The machine downloads the
 * speech files itself (Install answers at once; the panel reads the state again until it is no longer installing).
 */
import {
  type ReplyVoiceView,
  ReplyVoiceViewSchema,
  type VoiceEngineView,
  VOICE_DETAIL_QUERY,
  VOICE_STOP_WORDS_QUERY,
  VOICE_WAITING_QUERY,
  VoiceEngineViewSchema,
} from '../../../contract/index.ts';
import type { IFyApiClient } from '../../shell-voice.ts';

export type VoiceEngineClient = Pick<IFyApiClient, 'request' | 'onFileChanged'>;

/** What an Install says while its test waits for memory: a bar that stands still would say nothing. */
export const WAITS_FOR_MEMORY = 'Downloaded. The test waits for memory another part of voice is using.';

/**
 * Every call here says it understands the newer fields (`detail`, `measured`, `waiting`): a machine that does not know the flag answers
 * without them (they are optional), and one that does would otherwise answer a page opened before the update in the old shape.
 */
const ASK = `?${VOICE_DETAIL_QUERY}=1&${VOICE_WAITING_QUERY}=1`;
/** The engine's answers also name the stop words' model when the machine lacks it. */
const ASK_ENGINE = `${ASK}&${VOICE_STOP_WORDS_QUERY}=1`;
const ENGINE_PATH = '/v1/voice/engine';

export const readVoiceEngine = async (client: VoiceEngineClient): Promise<VoiceEngineView> =>
  await client.request(`${ENGINE_PATH}${ASK_ENGINE}`, VoiceEngineViewSchema, { quiet: true });

export const installVoiceEngine = async (client: VoiceEngineClient): Promise<VoiceEngineView> =>
  await client.request(`${ENGINE_PATH}/install${ASK_ENGINE}`, VoiceEngineViewSchema, { method: 'POST' });

export const cancelVoiceEngine = async (client: VoiceEngineClient): Promise<VoiceEngineView> =>
  await client.request(`${ENGINE_PATH}/cancel${ASK_ENGINE}`, VoiceEngineViewSchema, { method: 'POST' });

export const removeVoiceEngine = async (client: VoiceEngineClient): Promise<VoiceEngineView> =>
  await client.request(`${ENGINE_PATH}${ASK_ENGINE}`, VoiceEngineViewSchema, { method: 'DELETE' });

/** Try again for the stop words' model: the machine downloads it, and the panel reads the state until it is there. */
export const fetchStopWords = async (client: VoiceEngineClient): Promise<VoiceEngineView> =>
  await client.request(`${ENGINE_PATH}/stop-words${ASK_ENGINE}`, VoiceEngineViewSchema, { method: 'POST' });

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
