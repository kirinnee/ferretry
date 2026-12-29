import { ApiError, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import {
  type ElevenLabsStatus,
  type ElevenLabsVoices,
  type ReplyVoiceApi,
  VoiceEngineError,
} from '../../contract/index.ts';
import { replyAnswer } from '../lib/engine/old-page.ts';

/** The reply voice (Kokoro): its install state, install and removal; and ElevenLabs as the optional reply voice. `pressed`: Install is a person's press, so voice that was kept off for lack of memory may load for its proof (`room-keeper.ts`). */
export function replyVoiceRoutes(
  reply: Pick<ReplyVoiceApi, 'view' | 'install' | 'cancelInstall' | 'remove'>,
  elevenlabs: { status(): Promise<ElevenLabsStatus>; voices(): Promise<ElevenLabsVoices> },
  pressed?: () => void,
): {
  readonly 'GET /v1/voice/reply-voice': RouteHandler;
  readonly 'POST /v1/voice/reply-voice/install': RouteHandler;
  readonly 'POST /v1/voice/reply-voice/cancel': RouteHandler;
  readonly 'DELETE /v1/voice/reply-voice': RouteHandler;
  readonly 'GET /v1/voice/reply-voice/elevenlabs': RouteHandler;
  readonly 'GET /v1/voice/reply-voice/elevenlabs/voices': RouteHandler;
} {
  return {
    'GET /v1/voice/reply-voice': async call => jsonResponse(replyAnswer(await reply.view(), call)),
    'POST /v1/voice/reply-voice/install': async call => {
      pressed?.();
      return jsonResponse(replyAnswer(await reply.install(), call), 202);
    },
    // The person's Cancel: answers once the install has really stopped and what it saved is gone (a working voice is kept).
    'POST /v1/voice/reply-voice/cancel': async call => jsonResponse(replyAnswer(await reply.cancelInstall(), call)),
    'DELETE /v1/voice/reply-voice': async call => {
      try {
        return jsonResponse(replyAnswer(await reply.remove(), call));
      } catch (error) {
        if (error instanceof VoiceEngineError) throw new ApiError(409, error.message, error.code);
        throw error;
      }
    },
    // ElevenLabs as the reply voice: what is set and spent today (free), and the account's voices (one use of the key).
    'GET /v1/voice/reply-voice/elevenlabs': async () => jsonResponse(await elevenlabs.status()),
    'GET /v1/voice/reply-voice/elevenlabs/voices': async () => jsonResponse(await elevenlabs.voices()),
  };
}
