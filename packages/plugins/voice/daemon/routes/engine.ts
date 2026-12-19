import { ApiError, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import { type VoiceEngineApi, VoiceEngineError } from '../../contract/index.ts';

/** The speech engine's install state, its install and its removal. */
export function engineRoutes(engine: Pick<VoiceEngineApi, 'view' | 'install' | 'cancelInstall' | 'remove'>): {
  readonly 'GET /v1/voice/engine': RouteHandler;
  readonly 'POST /v1/voice/engine/install': RouteHandler;
  readonly 'POST /v1/voice/engine/cancel': RouteHandler;
  readonly 'DELETE /v1/voice/engine': RouteHandler;
} {
  return {
    'GET /v1/voice/engine': async () => jsonResponse(await engine.view()),
    // Starts the download and answers at once (202): the screen polls the GET for progress.
    'POST /v1/voice/engine/install': async () => jsonResponse(await engine.install(), 202),
    // The person's Cancel: answers once the install has really stopped and what it saved is gone (a working engine is kept).
    'POST /v1/voice/engine/cancel': async () => jsonResponse(await engine.cancelInstall()),
    'DELETE /v1/voice/engine': async () => {
      try {
        return jsonResponse(await engine.remove());
      } catch (error) {
        if (error instanceof VoiceEngineError) throw new ApiError(409, error.message, error.code);
        throw error;
      }
    },
  };
}
