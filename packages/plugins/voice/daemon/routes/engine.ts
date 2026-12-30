import { ApiError, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import { type VoiceEngineApi, VoiceEngineError } from '../../contract/index.ts';
import { engineAnswer, languageOf } from '../lib/engine/old-page.ts';

/** The speech engine's install state, its install and its removal. Every answer is the view, in the shape the caller asked for (`engineAnswer`). `pressed`: Install is a person's press, so voice that was kept off for lack of memory may load for its proof (`room-keeper.ts`). */
export function engineRoutes(
  engine: Pick<VoiceEngineApi, 'view' | 'install' | 'cancelInstall' | 'fetchStopWords' | 'remove'>,
  pressed?: () => void,
): {
  readonly 'GET /v1/voice/engine': RouteHandler;
  readonly 'POST /v1/voice/engine/install': RouteHandler;
  readonly 'POST /v1/voice/engine/cancel': RouteHandler;
  readonly 'POST /v1/voice/engine/stop-words': RouteHandler;
  readonly 'DELETE /v1/voice/engine': RouteHandler;
} {
  return {
    'GET /v1/voice/engine': async call => jsonResponse(engineAnswer(await engine.view(languageOf(call)), call)),
    // Starts the download and answers at once (202): the screen polls the GET for progress.
    'POST /v1/voice/engine/install': async call => {
      pressed?.();
      return jsonResponse(engineAnswer(await engine.install(languageOf(call)), call), 202);
    },
    // The person's Cancel: answers once the install has really stopped and what it saved is gone (a working engine is kept).
    'POST /v1/voice/engine/cancel': async call =>
      jsonResponse(engineAnswer(await engine.cancelInstall(languageOf(call)), call)),
    // Try again for the stop words' model: answers at once (202), like Install.
    'POST /v1/voice/engine/stop-words': async call =>
      jsonResponse(engineAnswer(await engine.fetchStopWords(languageOf(call)), call), 202),
    'DELETE /v1/voice/engine': async call => {
      try {
        return jsonResponse(engineAnswer(await engine.remove(languageOf(call)), call));
      } catch (error) {
        if (error instanceof VoiceEngineError) throw new ApiError(409, error.message, error.code);
        throw error;
      }
    },
  };
}
